/**
 * Optional proxy for portals that refuse traffic from outside India (AP eProcurement does not answer
 * Render's Singapore servers). Only the listed portals go through it; everything else stays direct.
 *
 *   PORTAL_PROXY      http://user:password@203.0.113.10:8888   (an Indian proxy you control or rent)
 *   PORTAL_PROXY_FOR  AP            (comma list of TS, AP, CENTRAL, IREPS — or ALL; default AP)
 */

export interface PlaywrightProxy {
  server: string;
  username?: string;
  password?: string;
}

let parsed: { proxy: PlaywrightProxy | null; error: string | null } | null = null;

function config() {
  if (parsed) return parsed;
  const raw = process.env.PORTAL_PROXY?.trim();
  if (!raw) return (parsed = { proxy: null, error: null });
  try {
    const u = new URL(raw.includes('://') ? raw : `http://${raw}`);
    if (!/^(http|https|socks5):$/.test(u.protocol) || !u.hostname || !u.port) throw new Error('expected http://host:port');
    parsed = {
      proxy: {
        server: `${u.protocol}//${u.hostname}:${u.port}`,
        username: u.username ? decodeURIComponent(u.username) : undefined,
        password: u.password ? decodeURIComponent(u.password) : undefined,
      },
      error: null,
    };
  } catch (err) {
    parsed = { proxy: null, error: `PORTAL_PROXY is not a valid proxy URL (${err instanceof Error ? err.message : 'invalid'})` };
  }
  return parsed;
}

function portalsUsingProxy(): Set<string> {
  const raw = process.env.PORTAL_PROXY_FOR?.trim().toUpperCase() || 'AP';
  return new Set(raw.split(/[\s,]+/).filter(Boolean));
}

/** Proxy to use for this portal, or undefined to connect directly. */
export function proxyFor(jurisdiction: string): PlaywrightProxy | undefined {
  const { proxy } = config();
  if (!proxy) return undefined;
  const list = portalsUsingProxy();
  return list.has('ALL') || list.has(jurisdiction.toUpperCase()) ? proxy : undefined;
}

/** One-line description for logs / status notes (never includes the password). */
export function proxySummary(): string {
  const { proxy, error } = config();
  if (error) return error;
  if (!proxy) return 'No portal proxy configured (all portals connect directly).';
  return `Portal proxy ${proxy.server}${proxy.username ? ' (with login)' : ''} for ${[...portalsUsingProxy()].join(', ')}`;
}
