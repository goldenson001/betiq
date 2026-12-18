/**
 * Minimal Gemini API client (Google AI Studio / Gemini Developer API).
 *
 * Needs the env var GEMINI_API_KEY (free key from https://aistudio.google.com/apikey).
 * Optional GEMINI_MODEL to pin a model; by default the "latest Flash" alias is
 * used, falling back to fixed model names if the alias is unavailable.
 *
 * With `search: true` the call is grounded with Google Search, so Gemini can
 * read the latest team news, injuries and line-ups before answering.
 */

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";
// Tried in order. If one is unknown, overloaded (503) or out of quota (429),
// the next one is used, so a busy model doesn't break the analysis.
const FALLBACK_MODELS = [
  "gemini-flash-latest", "gemini-3.8-flash", "gemini-3.6-flash",
  "gemini-flash-lite-latest", "gemini-3.5-flash-lite", "gemini-2.5-flash",
];

/** The API key, accepting a few common variable names (Vercel names are case-sensitive). */
function apiKey(): string | undefined {
  return process.env.GEMINI_API_KEY || process.env.Gemini_api || process.env.GEMINI_API
    || process.env.GOOGLE_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY || undefined;
}

export function geminiConfigured(): boolean {
  return !!apiKey();
}

export type GeminiResult = {
  text: string;
  model: string;
  sources: { title: string; url: string }[];
};

export class GeminiError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

export async function callGemini(opts: {
  system: string;
  prompt: string;
  search?: boolean;
  temperature?: number;
  timeoutMs?: number;
  maxOutputTokens?: number;
}): Promise<GeminiResult> {
  const key = apiKey();
  if (!key) throw new GeminiError("GEMINI_API_KEY is not set", 503);
  const models = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL, ...FALLBACK_MODELS] : FALLBACK_MODELS;

  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: [{ role: "user", parts: [{ text: opts.prompt }] }],
    generationConfig: { temperature: opts.temperature ?? 0.3, maxOutputTokens: opts.maxOutputTokens ?? 4096 },
  };
  if (opts.search) body.tools = [{ google_search: {} }];

  let lastErr: GeminiError | null = null;
  let quotaHits = 0, busyHits = 0;
  const list = [...new Set(models)];
  for (const model of list) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 40000);
    try {
      const res = await fetch(`${BASE}/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (res.status === 404 || res.status === 400) {
        const t = await res.text();
        // A bad key is final; an unknown model (or unsupported feature) → try the next model.
        if (/api key|API_KEY|permission|unauthenticated/i.test(t)) {
          throw new GeminiError(`Gemini rejected the API key: ${t.slice(0, 200)}`, res.status);
        }
        lastErr = new GeminiError(`model ${model}: HTTP ${res.status}: ${t.slice(0, 200)}`, res.status);
        continue;
      }
      if ([429, 500, 502, 503, 504].includes(res.status)) {
        // Busy or out of quota on this model → try the next one.
        const t = await res.text();
        lastErr = new GeminiError(
          res.status === 429 ? "Gemini daily/minute limit reached — try again later." : "Gemini is busy right now — try again in a few minutes.",
          res.status,
        );
        if (res.status === 429) quotaHits++; else busyHits++;
        console.warn(`[gemini] ${model}: HTTP ${res.status} ${t.slice(0, 120)}`);
        continue;
      }
      if (!res.ok) {
        const t = await res.text();
        throw new GeminiError(`Gemini HTTP ${res.status}: ${t.slice(0, 300)}`, res.status);
      }
      const json = await res.json();
      const cand = json?.candidates?.[0];
      const text = (cand?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("").trim();
      if (!text) throw new GeminiError(`Gemini returned no text (${cand?.finishReason ?? "unknown"})`);
      const chunks = cand?.groundingMetadata?.groundingChunks ?? [];
      const sources = chunks
        .map((c: { web?: { uri?: string; title?: string } }) => ({ url: c.web?.uri ?? "", title: c.web?.title ?? "" }))
        .filter((s: { url: string }) => s.url)
        .slice(0, 8);
      return { text, model, sources };
    } catch (err) {
      if (err instanceof GeminiError) throw err;
      lastErr = new GeminiError(err instanceof Error ? err.message : String(err));
      if ((err as Error)?.name === "AbortError") lastErr = new GeminiError("Gemini timed out");
    } finally {
      clearTimeout(timer);
    }
  }
  // Most models out of quota (the rest timed out / unknown) → report it as a
  // quota stop, so callers stop cleanly instead of burning time on retries.
  if (quotaHits > 0 && quotaHits + busyHits >= list.length - 2) {
    throw new GeminiError("Gemini daily/minute limit reached — try again later.", 429);
  }
  throw lastErr ?? new GeminiError("No Gemini model available");
}

/** Pull the first JSON object out of a model reply (handles ```json fences and stray text). */
export function extractJson<T = unknown>(text: string): T | null {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)) as T; } catch { return null; }
}
