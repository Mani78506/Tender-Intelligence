import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';

let liveGzipCache: { key: string; body: Buffer } | null = null;
import { IREPS_DIVISIONS, ManualTenderError, addManualIrepsTender, autoRefreshMinutes, fetchLiveOrCachedTenders, getFeedMeta, getFreshness, getPortalSyncs, ingestMirroredPortal, ingestRelayedIreps, ingestRelayedPortal, removeManualTender, replacePortalTenders, startAutoRefresh, triggerRefresh } from './server/scraper.ts';

// Portal dates without an explicit offset (e.g. CPPP "17-Dec-2026 03:00 PM") are IST.
// Render/containers default to UTC, which would shift closing times by 5.5 hours.
process.env.TZ ||= 'Asia/Kolkata';
import { analyzeTenderWithGemini } from './server/gemini.ts';
import { EMPANELED_VENDORS } from './server/data/vendors.ts';
import type { RfqDispatchRecord, Tender, TenderAIAnalysis } from './src/types/tender.ts';
import { extractDocument, ExtractionError } from './server/docExtract.ts';
import { cancelAssistedSync, getAssistedStatus, startAssistedSync } from './server/irepsAssisted.ts';
import { getNitDetails, ingestNitEntries, nitSummariesFor } from './server/nitFetch.ts';
import { getNitPrefetchStatus, runNitPrefetch, startNitPrefetch } from './server/nitPrefetch.ts';
import { diagnosePortals } from './server/netDiag.ts';
import { isAdmin, registerAdminRoutes, requireAdmin } from './server/admin.ts';
import { getQueueStatus, skipCurrent, startQueue, stopQueue } from './server/syncQueue.ts';
import { getMirrorStatus, pushToLive, startMirror } from './server/relayMirror.ts';
import { getGemStatus, runGemNow, startGemScheduler } from './server/gem.ts';
import { cancelIrepsSession, getIrepsSession, irepsLogin, irepsOtp, irepsRefreshCaptcha, startIrepsSession } from './server/irepsSession.ts';
import { cancelPortalSync, getPortalSyncStatus, listGepnicPortals, refreshPortalCaptcha, startPortalSync, submitPortalCaptcha } from './server/gepnicAssisted.ts';
import { gepnicPortal } from './server/gepnicPortals.ts';
import { mapGepnicRow } from './server/gepnicMap.ts';
import type { ExtractRequestBody } from './src/types/documents.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

/** REFRESH_TOKEN via ?token=… or "Authorization: Bearer …" (constant-time compare). */
function tokenOk(req: express.Request): boolean {
  const expected = process.env.REFRESH_TOKEN?.trim();
  if (!expected) return false;
  const given = String(req.query.token ?? '') || String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
const isProduction = process.env.NODE_ENV === 'production';

// In-memory caches for session efficiency
const analysisCache = new Map<string, TenderAIAnalysis>();
const rfqDispatchHistory: RfqDispatchRecord[] = [];

async function startServer() {
  const app = express();
  app.set('trust proxy', 1); // Render / reverse proxies: real client address for sign-in rate limiting

  app.disable('x-powered-by');
  // Default 1 MB JSON limit; document upload route below parses its own larger body.
  const smallJson = express.json({ limit: '1mb' });
  // Uploads with their own (larger) limits parse their bodies on the route itself
  app.use((req, res, next) => (req.path === '/api/documents/extract' || req.path === '/api/portals/ingest' || req.path === '/api/tenders/relay' || req.path === '/api/ireps/relay' || req.path === '/api/nit/ingest' ? next() : smallJson(req, res, next)));
  registerAdminRoutes(app);

  // Basic security headers compatible with iframe preview
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // 1. Real-time Government Tender Listings (TS eProc, AP eProc, CPPP)
  // Lightweight feed status for client polling (no tender payload)
  app.get('/api/tenders/status', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getFeedMeta());
  });

  // External refresh trigger for Render Cron Jobs / uptime pingers (also keeps free instances awake).
  // Requires REFRESH_TOKEN; pass it as ?token=… or "Authorization: Bearer …".
  app.all('/api/tenders/refresh', async (req, res) => {
    if (!process.env.REFRESH_TOKEN?.trim()) {
      res.status(404).json({ error: 'External refresh is not enabled (set REFRESH_TOKEN).' });
      return;
    }
    if (!tokenOk(req)) {
      res.status(401).json({ error: 'Invalid refresh token.' });
      return;
    }
    // Ignore triggers that arrive while a recent sync is still fresh (pingers may call every few minutes)
    const minAgeMinutes = Math.max(5, Math.min(autoRefreshMinutes() || 15, 15) - 1);
    const result = await triggerRefresh(minAgeMinutes * 60_000);
    res.json(result);
  });

  // Network diagnostics: can this host reach the portals at all? (DNS → TCP → TLS → HTTP, no browser)
  app.get('/api/diagnostics/portals', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await diagnosePortals());
  });

  // IREPS: search is CAPTCHA + OTP gated, so estimators add the railway tenders they pursue
  app.get('/api/ireps/divisions', (_req, res) => {
    res.json(Object.entries(IREPS_DIVISIONS).map(([code, d]) => ({ code, label: `${d.zone} · ${d.division}`, state: d.state })));
  });

  app.post('/api/tenders/manual', requireAdmin, async (req, res) => {
    try {
      const tender = await addManualIrepsTender(req.body ?? {});
      res.status(201).json({ tender });
    } catch (error) {
      if (error instanceof ManualTenderError) {
        res.status(400).json({ error: error.message });
        return;
      }
      console.error('Error in POST /api/tenders/manual:', error);
      res.status(500).json({ error: 'Could not save the tender.' });
    }
  });

  app.delete('/api/tenders/manual/:id', requireAdmin, async (req, res) => {
    const id = String(req.params.id ?? '');
    if (!/^ireps-[a-z0-9]{1,80}$/.test(id)) {
      res.status(400).json({ error: 'Invalid tender id.' });
      return;
    }
    res.status((await removeManualTender(id)) ? 204 : 404).end();
  });

  // Assisted IREPS sync: user logs in (CAPTCHA + OTP) in a visible browser; we import the result tables they open
  app.post('/api/ireps/assisted-sync', requireAdmin, (req, res) => {
    const st = startAssistedSync(Number(req.body?.timeoutSec) || 120);
    res.status(st.errorCode === 'NO_DISPLAY' ? 409 : st.errorCode === 'BUSY' ? 409 : 202).json(st);
  });
  app.get('/api/ireps/assisted-sync', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getAssistedStatus());
  });
  app.post('/api/ireps/assisted-sync/cancel', requireAdmin, async (_req, res) => {
    res.json(await cancelAssistedSync());
  });

  // CAPTCHA-protected NIC portals (CPPP, etenders.gov.in, most states): assisted sync — a person types the
  // portal's CAPTCHA once in a visible browser, then the app pages through the full active list.
  app.get('/api/portals', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const admin = isAdmin(req);
    res.json({ portals: listGepnicPortals(), syncs: await getPortalSyncs(), canSyncHere: admin, status: admin ? getPortalSyncStatus() : null });
  });
  // Sync Center: run several CAPTCHA portals one after another (admin)
  app.get('/api/sync/queue', requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getQueueStatus());
  });
  app.post('/api/sync/queue', requireAdmin, (req, res) => {
    const o = req.body?.options ?? {};
    res.json(startQueue(Array.isArray(req.body?.codes) ? req.body.codes.map(String) : [], { batchSize: Number(o.batchSize) || undefined, mode: o.mode === 'continue' ? 'continue' : 'new', details: o.details !== false }));
  });
  app.post('/api/sync/queue/skip', requireAdmin, (_req, res) => res.json(skipCurrent()));
  app.post('/api/sync/queue/stop', requireAdmin, async (_req, res) => res.json(await stopQueue()));
  // Mirror to the live site (office PC → Render): status and "send now"
  app.get('/api/relay/status', requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getMirrorStatus());
  });
  app.post('/api/relay/push', requireAdmin, async (_req, res) => res.json(await pushToLive()));
  // GeM (no CAPTCHA): status and "collect now" (admin)
  app.get('/api/gem/status', requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getGemStatus());
  });
  app.post('/api/gem/run', requireAdmin, (_req, res) => {
    void runGemNow();
    res.status(202).json(getGemStatus());
  });
  // When each source was last updated (shown to everyone)
  app.get('/api/freshness', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ items: await getFreshness(listGepnicPortals()) });
  });
  app.post('/api/portals/:code/sync', requireAdmin, (req, res) => {
    const st = startPortalSync(String(req.params.code ?? ''));
    res.status(st.errorCode === 'BUSY' ? 409 : st.errorCode === 'UNKNOWN_PORTAL' ? 404 : 202).json(st);
  });
  // The person's answer to the portal CAPTCHA shown in the app (or a request for a new picture)
  app.post('/api/portals/sync/captcha', requireAdmin, (req, res) => {
    res.json(req.body?.refresh ? refreshPortalCaptcha() : submitPortalCaptcha(String(req.body?.answer ?? '')));
  });
  app.get('/api/portals/sync/status', requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getPortalSyncStatus());
  });
  app.post('/api/portals/sync/cancel', requireAdmin, async (_req, res) => {
    res.json(await cancelPortalSync());
  });
  // IREPS relay: tenders captured in an IREPS login session on the office PC
  app.post('/api/ireps/relay', express.json({ limit: '40mb' }), async (req, res) => {
    if (!tokenOk(req)) {
      res.status(401).json({ error: 'Invalid or missing token (RELAY_TOKEN on the PC must equal REFRESH_TOKEN here).' });
      return;
    }
    if (!Array.isArray(req.body?.tenders)) {
      res.status(400).json({ error: 'Expected { tenders[] }.' });
      return;
    }
    const result = await ingestRelayedIreps(req.body.tenders, typeof req.body?.syncedAt === 'string' ? req.body.syncedAt : undefined);
    console.log(`[relay] received IREPS: +${result.added} new, ${result.updated} updated`);
    res.json({ added: result.added, updated: result.updated });
  });

  // Live-portal relay: the office PC scrapes a portal that blocks this server (AP) and sends the result here
  app.post('/api/tenders/relay', express.json({ limit: '40mb' }), async (req, res) => {
    if (!tokenOk(req)) {
      res.status(401).json({ error: 'Invalid or missing token (RELAY_TOKEN on the PC must equal REFRESH_TOKEN here).' });
      return;
    }
    const { jurisdiction, note, complete, tenders } = req.body ?? {};
    if (typeof jurisdiction !== 'string' || !Array.isArray(tenders)) {
      res.status(400).json({ error: 'Expected { jurisdiction, note, complete, tenders[] }.' });
      return;
    }
    try {
      const result = await ingestRelayedPortal(jurisdiction.toUpperCase(), typeof note === 'string' ? note : '', complete !== false, tenders);
      console.log(`[relay] received ${jurisdiction}: ${result.stored} tenders (+${result.added} new)`);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Relay rejected.' });
    }
  });

  // Relay: an office PC that ran a portal sync sends the raw portal rows here (Bearer REFRESH_TOKEN; gzip OK)
  app.post('/api/portals/ingest', express.json({ limit: '80mb' }), async (req, res) => {
    if (!tokenOk(req)) {
      res.status(401).json({ error: 'Invalid or missing token (set REFRESH_TOKEN here and the same value as RELAY_TOKEN on the PC).' });
      return;
    }
    // GeM mirrored from the office PC (only needed if this server cannot reach GeM itself)
    if (String(req.body?.portalCode ?? '').toUpperCase() === 'GEM' && Array.isArray(req.body?.tenders)) {
      const result = await ingestMirroredPortal('GEM', 'GEM', 'India', req.body.tenders, false, typeof req.body?.syncedAt === 'string' ? req.body.syncedAt : undefined);
      console.log(`[mirror] received GEM: ${result.total} bids (+${result.added})`);
      res.json(result);
      return;
    }
    const portal = gepnicPortal(String(req.body?.portalCode ?? ''));
    // Mirror from the office PC: the portal's full stored list (already built tenders)
    if (portal && Array.isArray(req.body?.tenders)) {
      const result = await ingestMirroredPortal(portal.code, portal.jurisdiction, portal.state, req.body.tenders, req.body?.complete !== false, typeof req.body?.syncedAt === 'string' ? req.body.syncedAt : undefined);
      console.log(`[mirror] received ${portal.code}: ${result.total} tenders (+${result.added} ~${result.updated} -${result.removed})`);
      res.json(result);
      return;
    }
    const rows = req.body?.rows;
    if (!portal || !Array.isArray(rows) || rows.length > 100_000) {
      res.status(400).json({ error: 'Expected { portalCode, complete, rows[] } for a known portal.' });
      return;
    }
    const tenders = rows.filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r)).map((r) => mapGepnicRow(portal, r)).filter((t): t is NonNullable<typeof t> => t !== null);
    const result = await replacePortalTenders(portal.code, tenders, req.body?.complete === true, 'relay');
    console.log(`[portal-sync] relay ${portal.code}: ${tenders.length} tenders (${rows.length} rows), +${result.added} ~${result.updated} -${result.removed}`);
    res.json(result);
  });

  // IREPS with the login inside the app: CAPTCHA + mobile → OTP, then every results page (all of India)
  app.post('/api/ireps/session/start', requireAdmin, (_req, res) => res.json(startIrepsSession()));
  app.get('/api/ireps/session', requireAdmin, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getIrepsSession());
  });
  app.post('/api/ireps/session/login', requireAdmin, (req, res) => res.json(irepsLogin(String(req.body?.mobile ?? ''), String(req.body?.captcha ?? ''))));
  app.post('/api/ireps/session/otp', requireAdmin, (req, res) => res.json(irepsOtp(String(req.body?.otp ?? ''))));
  app.post('/api/ireps/session/refresh', requireAdmin, (_req, res) => res.json(irepsRefreshCaptcha()));
  app.post('/api/ireps/session/cancel', requireAdmin, async (_req, res) => res.json(await cancelIrepsSession()));

  // NIT reader: PQ parameters (minimum quantities, similar work, turnover, bid-capacity formula…) for one tender
  app.get('/api/tenders/:id/nit', async (req, res) => {
    const id = String(req.params.id ?? '');
    if (!/^[\w.-]{1,120}$/.test(id)) {
      res.status(400).json({ error: 'Invalid tender id.' });
      return;
    }
    try {
      const feed = await fetchLiveOrCachedTenders(false);
      const tender = feed.tenders.find((t) => t.id === id);
      if (!tender) {
        res.status(404).json({ error: 'Tender not found in the active feed.' });
        return;
      }
      res.json(await getNitDetails(tender, req.query.refresh === '1'));
    } catch (error) {
      console.error('Error in /api/tenders/:id/nit:', error);
      res.status(500).json({ error: 'Could not read the NIT for this tender.' });
    }
  });

  // NIT readings for the list: requirements per tender, tested against PCMR's company data in the browser
  app.get('/api/nit/summaries', async (_req, res) => {
    try {
      const feed = await fetchLiveOrCachedTenders(false);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ summaries: await nitSummariesFor(feed.tenders), prefetch: getNitPrefetchStatus() });
    } catch (error) {
      console.error('Error in /api/nit/summaries:', error);
      res.status(500).json({ error: 'Could not list NIT readings.' });
    }
  });
  app.post('/api/nit/prefetch/run', requireAdmin, (_req, res) => res.json(runNitPrefetch('manual')));

  // Mirror: NIT readings made on the office PC (AP cannot be opened from this server)
  app.post('/api/nit/ingest', express.json({ limit: '40mb' }), async (req, res) => {
    if (!tokenOk(req)) {
      res.status(401).json({ error: 'Invalid or missing token (RELAY_TOKEN on the PC must equal REFRESH_TOKEN here).' });
      return;
    }
    if (!Array.isArray(req.body?.entries)) {
      res.status(400).json({ error: 'Expected { entries[] }.' });
      return;
    }
    const result = await ingestNitEntries(req.body.entries);
    console.log(`[mirror] received NIT readings: ${result.stored} stored, ${result.skipped} skipped`);
    res.json(result);
  });

  // Health check for Render
  app.get('/healthz', (_req, res) => {
    const feed = getFeedMeta();
    res.json({ ok: true, tenders: feed.count, lastSuccessAt: feed.lastSuccessAt, refreshing: feed.refreshing });
  });

  app.get('/api/tenders/live', async (req, res) => {
    try {
      // Only admins can force an immediate re-scrape; clients get the scheduled feed
      const forceRefresh = req.query.refresh === 'true' && isAdmin(req);
      const payload = await fetchLiveOrCachedTenders(forceRefresh);
      // ~3,500 tenders ≈ 4.7 MB JSON → ~0.3 MB gzipped. Cache the gzipped body per feed version/minute.
      if (/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
        const key = `${payload.feed?.version}:${payload.refreshing}:${Math.floor(Date.now() / 60_000)}`;
        if (liveGzipCache?.key !== key) liveGzipCache = { key, body: gzipSync(JSON.stringify(payload), { level: 6 }) };
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.send(liveGzipCache.body);
        return;
      }
      res.json(payload);
    } catch (error) {
      console.error('Error in /api/tenders/live:', error);
      res.status(500).json({
        error: 'Failed to synchronize tender feeds. Please retry.',
      });
    }
  });

  // 2. Gemini AI Bid Analysis Endpoint
  app.post('/api/tenders/analyze', async (req, res) => {
    try {
      const body = req.body as { tenderId?: unknown; force?: unknown };
      if (!body || typeof body.tenderId !== 'string' || body.tenderId.trim().length === 0 || body.tenderId.length > 100) {
        res.status(400).json({ error: 'Valid tenderId is required.' });
        return;
      }

      const tenderId = body.tenderId.trim();
      const force = body.force === true;

      if (!force && analysisCache.has(tenderId)) {
        res.json(analysisCache.get(tenderId));
        return;
      }

      const feed = await fetchLiveOrCachedTenders(false);
      const tender: Tender | undefined = feed.tenders.find((t) => t.id === tenderId);
      if (!tender) {
        res.status(404).json({ error: 'Tender record not found in active feed.' });
        return;
      }

      if (tender.sourceMode === 'live_html' && (tender.estimatedValueCr <= 0 || tender.district === 'Not available')) {
        res.status(422).json({ error: 'Analysis requires a published tender value and location. Verify the tender details on the government portal first.', code: 'INCOMPLETE_TENDER' });
        return;
      }

      const analysis = await analyzeTenderWithGemini(tender);
      analysisCache.set(tenderId, analysis);
      res.json(analysis);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown analysis error';
      console.error('Error in /api/tenders/analyze:', message);

      if (message === 'GEMINI_API_KEY_MISSING' || /API_KEY_INVALID|PERMISSION_DENIED/i.test(message)) {
        res.status(503).json({
          error:
            'AI Bid Analysis requires a valid Gemini API key configured in Settings > Secrets.',
          code: 'API_KEY_ERROR',
        });
        return;
      }

      if (/RESOURCE_EXHAUSTED|429/i.test(message)) {
        res.status(429).json({
          error: 'AI analysis quota temporarily reached. Please wait a moment and retry.',
          code: 'QUOTA_EXCEEDED',
        });
        return;
      }

      res.status(502).json({
        error: 'Could not complete Gemini AI bid analysis right now. Please try again.',
        code: 'ANALYSIS_FAILED',
      });
    }
  });

  // 3. State & District Empaneled Vendors Endpoint
  app.get('/api/vendors', (req, res) => {
    const stateFilter = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const districtFilter = typeof req.query.district === 'string' ? req.query.district.trim() : '';

    let vendors = EMPANELED_VENDORS;
    if (stateFilter === 'Telangana' || stateFilter === 'Andhra Pradesh') {
      vendors = vendors.filter((v) => v.state === stateFilter);
    }
    if (districtFilter) {
      const exact = vendors.filter(
        (v) => v.district.toLowerCase() === districtFilter.toLowerCase()
      );
      const regional = vendors.filter(
        (v) => v.district.toLowerCase() !== districtFilter.toLowerCase()
      );
      vendors = [...exact, ...regional];
    }

    res.json({ vendors });
  });

  // 4. Pre-Bid Vendor RFQ Dispatch (Simulated WhatsApp / Email Inquiry)
  app.post('/api/rfq/dispatch', async (req, res) => {
    try {
      const body = req.body as {
        tenderId?: unknown;
        vendorIds?: unknown;
        channel?: unknown;
        message?: unknown;
      };

      if (
        !body ||
        typeof body.tenderId !== 'string' ||
        !Array.isArray(body.vendorIds) ||
        body.vendorIds.length === 0 ||
        body.vendorIds.length > 25
      ) {
        res.status(400).json({ error: 'Select at least one empaneled vendor to dispatch an RFQ.' });
        return;
      }

      const channel =
        body.channel === 'whatsapp' || body.channel === 'email' || body.channel === 'both'
          ? body.channel
          : 'both';

      const validIds = new Set(
        body.vendorIds.filter((id): id is string => typeof id === 'string')
      );
      const matchedVendors = EMPANELED_VENDORS.filter((v) => validIds.has(v.id));

      if (matchedVendors.length === 0) {
        res.status(400).json({ error: 'No valid empaneled vendors matched your selection.' });
        return;
      }

      const feed = await fetchLiveOrCachedTenders(false);
      const tender = feed.tenders.find((t) => t.id === body.tenderId);

      const cleanMessage =
        typeof body.message === 'string' && body.message.trim().length > 0
          ? body.message.trim().slice(0, 1400)
          : `Pre-Bid Rate Inquiry from PCMR Infrastructure Pvt Ltd for ${tender?.tenderNumber ?? body.tenderId}.`;

      const record: RfqDispatchRecord = {
        id: `RFQ-${Date.now().toString(36).toUpperCase()}`,
        tenderId: tender?.id ?? body.tenderId,
        tenderNumber: tender?.tenderNumber ?? body.tenderId,
        tenderTitle: tender?.title ?? 'Direct Vendor Rate Inquiry',
        district: tender?.district ?? matchedVendors[0].district,
        state: tender?.locationState === 'Telangana' || tender?.locationState === 'Andhra Pradesh' ? tender.locationState : matchedVendors[0].state,
        channel,
        vendors: matchedVendors.map((v) => ({
          id: v.id,
          name: v.name,
          district: v.district,
          phone: v.phone,
          email: v.email,
        })),
        messagePreview: cleanMessage,
        dispatchedAt: new Date().toISOString(),
        status: 'Dispatched',
      };

      rfqDispatchHistory.unshift(record);
      if (rfqDispatchHistory.length > 50) {
        rfqDispatchHistory.length = 50;
      }

      res.status(201).json({ record });
    } catch (error) {
      console.error('Error in /api/rfq/dispatch:', error);
      res.status(500).json({ error: 'Failed to dispatch vendor RFQ.' });
    }
  });

  // Company document upload → automatic extraction of certificates, quantities and turnover
  app.post('/api/documents/extract', express.json({ limit: '20mb' }), async (req, res) => {
    const body = req.body as Partial<ExtractRequestBody> | undefined;
    if (!body || typeof body.data !== 'string' || typeof body.mimeType !== 'string' || typeof body.fileName !== 'string') {
      res.status(400).json({ error: 'fileName, mimeType and base64 data are required.' });
      return;
    }
    try {
      const buf = Buffer.from(body.data, 'base64');
      const result = await extractDocument(buf, body.mimeType);
      res.json(result);
    } catch (error) {
      if (error instanceof ExtractionError) {
        res.status(error.status).json({ error: error.message, code: error.code });
        return;
      }
      console.error('Error in /api/documents/extract:', error);
      res.status(500).json({ error: 'Document extraction failed. Please retry.', code: 'AI_FAILED' });
    }
  });

  app.get('/api/rfq/history', (_req, res) => {
    res.json({ history: rfqDispatchHistory });
  });

  // Frontend serving (Vite middleware in dev, dist/ in production)
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PCMR Tender Intelligence server listening on http://0.0.0.0:${PORT}`);
    // Background portal scraping on a schedule (AUTO_REFRESH_MINUTES, default 15; 0 = off)
    void startAutoRefresh().catch((err) => console.error('[feed] Scheduler failed to start:', err));
    startMirror();
    startGemScheduler();
    // Office PC: readings made here go to the live site straight away
    startNitPrefetch(() => void pushToLive('NIT'));
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
