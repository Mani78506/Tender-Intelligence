import type { GenerateContentParameters, GenerateContentResponse, GoogleGenAI } from '@google/genai';

/** Single Gemini model setting for every AI feature (tender analysis, document reading, NIT extraction). */
// gemini-2.5-flash is no longer offered to new API keys (404 "not available to new users"); 3.5 Flash is its successor.
export const GEMINI_MODEL = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash';

/** Lighter model used when the main one is busy (503) or out of quota (429). */
export const GEMINI_FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL?.trim() || 'gemini-3.5-flash-lite';

export function geminiApiKey(): string | null {
  const k = process.env.GEMINI_API_KEY;
  return k && k.trim() && k !== 'MY_GEMINI_API_KEY' ? k.trim() : null;
}

const TRANSIENT = /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|overloaded|high demand|no answer|abort|fetch failed|ECONNRESET|ETIMEDOUT/i;

/**
 * generateContent with a time limit, falling back to the lighter model when the main one is busy
 * (503), out of quota (429) or too slow. Other errors (bad request, bad key) are thrown at once.
 */
export async function generateWithFallback(
  ai: GoogleGenAI,
  params: Omit<GenerateContentParameters, 'model'>,
  timeoutMs = 45_000
): Promise<{ response: GenerateContentResponse; model: string }> {
  const models = [...new Set([GEMINI_MODEL, GEMINI_FALLBACK_MODEL])];
  let lastErr: unknown;
  for (const model of models) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const response = await Promise.race([
        ai.models.generateContent({ ...params, model, config: { ...params.config, abortSignal: ctl.signal } }),
        new Promise<never>((_, reject) => ctl.signal.addEventListener('abort', () => reject(new Error(`no answer in ${Math.round(timeoutMs / 1000)}s`)))),
      ]);
      return { response, model };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (!TRANSIENT.test(msg)) break;
      console.warn(`[gemini] ${model} unavailable (${msg.replace(/\s+/g, ' ').slice(0, 90)}) — trying the next model`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Gemini unavailable');
}
