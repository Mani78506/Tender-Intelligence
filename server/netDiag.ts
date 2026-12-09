/**
 * Network diagnostics for the government portals, run from wherever this server is hosted.
 * Separates "can't resolve" / "can't connect" / "TLS stalls" / "server answers slowly" so a
 * Chromium timeout on Render can be traced to its real cause. No browser involved.
 */
import dns from 'node:dns/promises';
import net from 'node:net';
import tls from 'node:tls';
import { request } from 'playwright';
import { proxyFor, proxySummary } from './proxy.ts';

const TARGETS = [
  { name: 'TS eProc', jurisdiction: 'TS', url: 'https://tender.telangana.gov.in/' },
  { name: 'AP eProc', jurisdiction: 'AP', url: 'https://tender.apeprocurement.gov.in/' },
  { name: 'CPPP', jurisdiction: 'CENTRAL', url: 'https://eprocure.gov.in/eprocure/app' },
  { name: 'IREPS', jurisdiction: 'IREPS', url: 'https://www.ireps.gov.in/' },
  { name: 'GeM', jurisdiction: 'GEM', url: 'https://bidplus.gem.gov.in/all-bids' },
];

interface Step {
  ok: boolean;
  ms: number;
  detail?: string;
}

export interface PortalDiagnosis {
  name: string;
  url: string;
  dns: Step & { addresses?: string[] };
  tcp: Step;
  tls: Step;
  http: Step & { status?: number; bytes?: number; firstByteMs?: number };
  /** Same page fetched through PORTAL_PROXY (only for portals that use it). */
  viaProxy?: Step & { status?: number; bytes?: number };
  verdict: string;
}

/** Fetch the page through the configured portal proxy (no browser — Playwright's HTTP client). */
async function checkViaProxy(target: { url: string; jurisdiction: string }): Promise<PortalDiagnosis['viaProxy']> {
  const proxy = proxyFor(target.jurisdiction);
  if (!proxy) return undefined;
  const start = Date.now();
  const ctx = await request.newContext({ proxy, ignoreHTTPSErrors: true, timeout: 45_000 });
  try {
    const res = await ctx.get(target.url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36' } });
    const body = await res.body();
    return { ok: res.ok(), ms: Date.now() - start, status: res.status(), bytes: body.byteLength };
  } catch (err) {
    return fail(start, err);
  } finally {
    await ctx.dispose().catch(() => {});
  }
}

const fail = (start: number, err: unknown): Step => ({ ok: false, ms: Date.now() - start, detail: err instanceof Error ? (err as NodeJS.ErrnoException).code || err.message.slice(0, 120) : String(err) });

function tcpConnect(host: string, timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port: 443 });
    const t = setTimeout(() => {
      sock.destroy();
      reject(new Error(`no TCP connection in ${timeout / 1000}s`));
    }, timeout);
    sock.once('connect', () => {
      clearTimeout(t);
      sock.destroy();
      resolve();
    });
    sock.once('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

function tlsHandshake(host: string, timeout: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false });
    const t = setTimeout(() => {
      sock.destroy();
      reject(new Error(`TLS handshake not finished in ${timeout / 1000}s`));
    }, timeout);
    sock.once('secureConnect', () => {
      clearTimeout(t);
      const proto = sock.getProtocol() || 'TLS';
      sock.destroy();
      resolve(proto);
    });
    sock.once('error', (e) => {
      clearTimeout(t);
      reject(e);
    });
  });
}

async function diagnose(target: { name: string; jurisdiction: string; url: string }): Promise<PortalDiagnosis> {
  const proxied = checkViaProxy(target);
  const out = await diagnoseDirect(target);
  out.viaProxy = await proxied;
  if (out.viaProxy) {
    out.verdict += out.viaProxy.ok
      ? ` Through the portal proxy: reachable (HTTP ${out.viaProxy.status}, ${(out.viaProxy.ms / 1000).toFixed(1)} s) — scraping uses the proxy.`
      : ` Through the portal proxy: FAILED (${out.viaProxy.detail ?? `HTTP ${out.viaProxy.status}`}) — check PORTAL_PROXY.`;
  }
  return out;
}

async function diagnoseDirect(target: { name: string; url: string }): Promise<PortalDiagnosis> {
  const host = new URL(target.url).hostname;
  const out: PortalDiagnosis = {
    name: target.name,
    url: target.url,
    dns: { ok: false, ms: 0 },
    tcp: { ok: false, ms: 0, detail: 'skipped' },
    tls: { ok: false, ms: 0, detail: 'skipped' },
    http: { ok: false, ms: 0, detail: 'skipped' },
    verdict: '',
  };

  let start = Date.now();
  try {
    const addrs = await dns.lookup(host, { all: true });
    out.dns = { ok: true, ms: Date.now() - start, addresses: addrs.map((a) => a.address).slice(0, 4) };
  } catch (e) {
    out.dns = fail(start, e);
    out.verdict = 'DNS lookup fails from this host.';
    return out;
  }

  start = Date.now();
  try {
    await tcpConnect(host, 15_000);
    out.tcp = { ok: true, ms: Date.now() - start };
  } catch (e) {
    out.tcp = fail(start, e);
    out.verdict = 'Cannot open a connection — the portal (or its firewall) is not accepting traffic from this host’s network.';
    return out;
  }

  start = Date.now();
  try {
    const proto = await tlsHandshake(host, 20_000);
    out.tls = { ok: true, ms: Date.now() - start, detail: proto };
  } catch (e) {
    out.tls = fail(start, e);
    out.verdict = 'Connection opens but the secure handshake stalls or is reset — typical of a firewall filtering this host’s IP range.';
    return out;
  }

  start = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 45_000);
  try {
    const res = await fetch(target.url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', Accept: 'text/html' },
    });
    const firstByteMs = Date.now() - start;
    const body = await res.arrayBuffer();
    out.http = { ok: res.ok, ms: Date.now() - start, status: res.status, bytes: body.byteLength, firstByteMs };
    out.verdict = !res.ok
      ? res.status >= 500
        ? `Portal answered HTTP ${res.status} — an error on the portal’s side (not a block).`
        : `Portal answered HTTP ${res.status} — it is refusing requests from this host.`
      : out.http.ms > 30_000
        ? 'Reachable but very slow from this host — scraping will time out often.'
        : 'Reachable — page loads normally from this host.';
  } catch (e) {
    out.http = fail(start, e);
    out.verdict = 'Secure connection works but the page never arrives — the portal is throttling or filtering this host.';
  } finally {
    clearTimeout(timer);
  }
  return out;
}

let cache: { at: number; result: Promise<{ checkedAt: string; region: string; proxy: string; portals: PortalDiagnosis[] }> } | null = null;

/** Diagnose every portal in parallel; results are reused for 60 s so the endpoint cannot be used to hammer the portals. */
export function diagnosePortals() {
  if (cache && Date.now() - cache.at < 60_000) return cache.result;
  const result = Promise.all(TARGETS.map(diagnose)).then((portals) => ({
    checkedAt: new Date().toISOString(),
    region: process.env.RENDER ? 'Render' : 'local',
    proxy: proxySummary(),
    portals,
  }));
  cache = { at: Date.now(), result };
  return result;
}
