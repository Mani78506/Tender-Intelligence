import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchLiveOrCachedTenders } from './server/scraper.ts';
import { analyzeTenderWithGemini } from './server/gemini.ts';
import { EMPANELED_VENDORS } from './server/data/vendors.ts';
import type { RfqDispatchRecord, Tender, TenderAIAnalysis } from './src/types/tender.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

// In-memory caches for session efficiency
const analysisCache = new Map<string, TenderAIAnalysis>();
const rfqDispatchHistory: RfqDispatchRecord[] = [];

async function startServer() {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  // Basic security headers compatible with iframe preview
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // 1. Real-time Government Tender Listings (TS eProc, AP eProc, CPPP)
  app.get('/api/tenders/live', async (req, res) => {
    try {
      const forceRefresh = req.query.refresh === 'true';
      const payload = await fetchLiveOrCachedTenders(forceRefresh);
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
        state: tender?.locationState ?? matchedVendors[0].state,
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
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
