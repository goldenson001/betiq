/** Optional Gemini client. Only the explicitly selected free model is called; no grounding or model fallback. */

import { reserveFreeRequest } from "@/lib/free-provider-budget";
import { previewSyncAllowed } from "@/lib/preview-sync-policy";

const BASE = "https://generativelanguage.googleapis.com/v1beta/models";
/** The API key, accepting a few common variable names (Vercel names are case-sensitive). */
function apiKey(): string | undefined {
  return process.env.GEMINI_API_KEY || process.env.Gemini_api || process.env.GEMINI_API
    || process.env.GOOGLE_API_KEY || process.env.GOOGLE_GENERATIVE_AI_API_KEY || undefined;
}

export function geminiConfigured(): boolean {
  return process.env.ENABLE_FREE_GEMINI === "1" && !!apiKey() && !!process.env.GEMINI_MODEL?.trim();
}

export type GeminiResult = {
  text: string;
  model: string;
  sources: { title: string; url: string }[];
};

export class GeminiError extends Error {
  constructor(message: string, public status?: number, public kind: "provider" | "budget" | "configuration" | "transport" | "output" = "provider") {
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
  json?: boolean;
}): Promise<GeminiResult> {
  const key = apiKey();
  const configuredModel = process.env.GEMINI_MODEL?.trim();
  if (!geminiConfigured() || !key || !configuredModel) throw new GeminiError("Free Gemini is not enabled or configured", undefined, "configuration");
  if (!previewSyncAllowed() || !await reserveFreeRequest("gemini")) throw new GeminiError("Preview free request budget unavailable or exhausted",undefined,"budget");
  const models = [configuredModel];

  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: opts.system }] },
    contents: [{ role: "user", parts: [{ text: opts.prompt }] }],
    generationConfig: { temperature: opts.temperature ?? 0.3, maxOutputTokens: opts.maxOutputTokens ?? 4096, ...(opts.json?{responseMimeType:"application/json"}:{}) },
  };
  // Search grounding is disabled under the zero-cost policy.

  let lastErr: GeminiError | null = null;
  for (const model of [...new Set(models)]) {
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
          throw new GeminiError("Gemini rejected the configured credentials", res.status);
        }
        lastErr = new GeminiError(`Gemini model request failed: HTTP ${res.status}`, res.status);
        continue;
      }
      if ([429, 500, 502, 503, 504].includes(res.status)) {
        // Busy or out of quota on this model → try the next one.
        await res.text();
        lastErr = new GeminiError(
          res.status === 429 ? "Gemini daily/minute limit reached — try again later." : "Gemini is busy right now — try again in a few minutes.",
          res.status,
        );
        console.warn(`[gemini] ${model}: HTTP ${res.status}`);
        continue;
      }
      if (!res.ok) {
        await res.text();
        throw new GeminiError(`Gemini HTTP ${res.status}`, res.status);
      }
      const json = await res.json();
      const cand = json?.candidates?.[0];
      const text = (cand?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? "").join("").trim();
      if (!text) throw new GeminiError(`Gemini returned no text (${cand?.finishReason ?? "unknown"})`,undefined,"output");
      const chunks = cand?.groundingMetadata?.groundingChunks ?? [];
      const sources = chunks
        .map((c: { web?: { uri?: string; title?: string } }) => ({ url: c.web?.uri ?? "", title: c.web?.title ?? "" }))
        .filter((s: { url: string }) => s.url)
        .slice(0, 8);
      return { text, model, sources };
    } catch (err) {
      if (err instanceof GeminiError) throw err;
      lastErr = new GeminiError("Gemini request failed",undefined,"transport");
      if ((err as Error)?.name === "AbortError") lastErr = new GeminiError("Gemini timed out",undefined,"transport");
    } finally {
      clearTimeout(timer);
    }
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
