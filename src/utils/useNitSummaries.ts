import { useEffect, useState } from 'react';
import type { NitSummary } from '../types/nit';

const EVERY_MS = 3 * 60_000;

/** NIT readings for the tenders in the feed (tenderId → summary); refreshed with the feed and every few minutes. */
export function useNitSummaries(feedVersion: number | null): Map<string, NitSummary> {
  const [map, setMap] = useState<Map<string, NitSummary>>(() => new Map());

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch('/api/nit/summaries', { cache: 'no-store' });
        if (!res.ok) return;
        const json = (await res.json()) as { summaries?: NitSummary[] };
        if (!alive || !Array.isArray(json.summaries)) return;
        const next = new Map(json.summaries.map((s) => [s.tenderId, s]));
        // Keep the same object when nothing changed (avoids re-filtering the list)
        setMap((prev) => {
          if (prev.size === next.size && [...next].every(([id, s]) => prev.get(id)?.fetchedAt === s.fetchedAt)) return prev;
          return next;
        });
      } catch {
        /* offline — keep what we have */
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), EVERY_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [feedVersion]);

  return map;
}
