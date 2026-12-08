/**
 * Admin sign-in. Clients browse tenders; only admins run portal syncs (CAPTCHAs, IREPS OTP),
 * add or remove IREPS entries and force a live re-scrape.
 *
 *   ADMIN_PASSWORD — required in production. Without it nobody is admin on a production server;
 *                    on a local development server (npm run dev) everyone is admin.
 *
 * The session is an HMAC-signed cookie (12 h). Changing ADMIN_PASSWORD signs everyone out.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type express from 'express';

const COOKIE = 'pcmr_admin';
const SESSION_MS = 12 * 3600_000;
const isProduction = () => process.env.NODE_ENV === 'production';
const password = () => process.env.ADMIN_PASSWORD?.trim() || '';

export const adminConfigured = () => password().length > 0;

const key = () => createHash('sha256').update(`pcmr-admin:${password()}`).digest();
const sign = (payload: string) => createHmac('sha256', key()).update(payload).digest('base64url');

function cookieValue(req: express.Request, name: string): string | null {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

function validToken(token: string | null): boolean {
  if (!token || !adminConfigured()) return false;
  const [exp, mac] = token.split('.');
  if (!exp || !mac || !/^\d+$/.test(exp) || Number(exp) < Date.now()) return false;
  const a = Buffer.from(mac);
  const b = Buffer.from(sign(exp));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isAdmin(req: express.Request): boolean {
  if (!adminConfigured()) return !isProduction(); // local development: you are the admin
  return validToken(cookieValue(req, COOKIE));
}

export function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (isAdmin(req)) return next();
  res.status(403).json({ error: 'Admin sign-in required.' });
}

// Slow down password guessing: 8 attempts per 15 minutes per address
const attempts = new Map<string, { n: number; since: number }>();
function tooMany(ip: string): boolean {
  const now = Date.now();
  const a = attempts.get(ip);
  if (!a || now - a.since > 15 * 60_000) {
    attempts.set(ip, { n: 1, since: now });
    return false;
  }
  a.n++;
  return a.n > 8;
}

export function registerAdminRoutes(app: express.Express) {
  app.get('/api/admin/me', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ admin: isAdmin(req), configured: adminConfigured(), devMode: !adminConfigured() && !isProduction() });
  });

  app.post('/api/admin/login', (req, res) => {
    if (!adminConfigured()) {
      res.status(400).json({ error: isProduction() ? 'Admin sign-in is not set up. Add ADMIN_PASSWORD in the server environment.' : 'No ADMIN_PASSWORD is set, so this local server already treats you as admin.' });
      return;
    }
    if (tooMany(req.ip ?? 'unknown')) {
      res.status(429).json({ error: 'Too many attempts. Wait 15 minutes and try again.' });
      return;
    }
    const given = Buffer.from(String(req.body?.password ?? ''));
    const expected = Buffer.from(password());
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      res.status(401).json({ error: 'That password is not correct.' });
      return;
    }
    const exp = String(Date.now() + SESSION_MS);
    res.setHeader('Set-Cookie', `${COOKIE}=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${isProduction() ? '; Secure' : ''}`);
    res.json({ admin: true });
  });

  app.post('/api/admin/logout', (_req, res) => {
    res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isProduction() ? '; Secure' : ''}`);
    res.json({ admin: false });
  });
}
