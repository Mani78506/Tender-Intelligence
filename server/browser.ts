/**
 * One place that launches headless Chromium for the portal scraper and the NIT reader.
 *
 *  • Docker-safe flags: containers (Render) give /dev/shm only 64 MB, which crashes Chromium
 *    mid-scrape without --disable-dev-shm-usage.
 *  • A small gate limits how many Chromium instances run at once, so a scheduled sync and a
 *    NIT reading never stack up on a 512 MB instance (MAX_BROWSERS, default 1 in production).
 */
import { chromium, type Browser, type LaunchOptions } from 'playwright';

const FLAGS = [
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-default-apps',
  '--disable-sync',
  '--no-first-run',
  '--mute-audio',
  '--blink-settings=imagesEnabled=false',
];

function limit(): number {
  const v = Number(process.env.MAX_BROWSERS);
  if (Number.isFinite(v) && v >= 1) return Math.floor(v);
  return process.env.NODE_ENV === 'production' ? 1 : 2;
}

let active = 0;
const waiting: Array<() => void> = [];

/** Wait for a browser slot; call the returned function once the browser is closed. */
export async function acquireBrowserSlot(): Promise<() => void> {
  if (active < limit()) active++;
  // The releasing job hands its slot straight to the next waiter (no window for a third job to slip in)
  else await new Promise<void>((resolve) => waiting.push(resolve));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = waiting.shift();
    if (next) next();
    else active--;
  };
}

/** Number of browser jobs waiting for a slot. */
export function browserQueueLength(): number {
  return waiting.length;
}

/** Launch headless Chromium with the container-safe flags (caller must hold a slot and close it). */
export function launchChromium(options: LaunchOptions = {}): Promise<Browser> {
  return chromium.launch({ headless: true, timeout: 20_000, ...options, args: [...FLAGS, ...(options.args ?? [])] });
}
