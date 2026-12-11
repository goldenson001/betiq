/**
 * Gemini match analysis — an extra AI analyst on top of the existing engine.
 *
 * For one match it gives Gemini everything the site knows (form, head-to-head,
 * real bookmaker odds, injuries, weather, the engine's picks and the
 * self-learning model's corrected chances) and lets it check the latest news
 * with Google Search. Gemini returns a short analysis plus its own picks with
 * probabilities, which are priced with the real odds (lib/odds/real-odds).
 *
 * Nothing in the engine or the stored predictions changes. Analyses are cached
 * in ModelState (key "gemini:match:<id>", JSON in `notes`) — no schema change.
 * An analysis is frozen once the match kicks off, so Gemini's record can be
 * graded honestly afterwards (see /api/ai/record).
 */

import { db } from "@/lib/db";
import { callGemini, extractJson, geminiConfigured, GeminiError } from "./gemini";
import { oddsView } from "@/lib/odds/real-odds";
import { getOutcomeModel, learnView } from "@/lib/learning/outcome-model";

export const AI_KEY_PREFIX = "gemini:match:";
const CACHE_HOURS = 6;
const MIN_REFRESH_MINUTES = 30;

export const AI_MARKETS = ["1x2", "double_chance", "dnb", "ou15", "ou25", "ou35", "btts"] as const;
type AiMarket = (typeof AI_MARKETS)[number];

export type AiPick = {
  market: AiMarket;
  selection: string; // engine format: 1/X/2, 1X/X2/12, "<Team> DNB", over/under, yes/no
  probability: number;
  confidence: "high" | "medium" | "low";
  reason: string;
  odds: number | null;
  oddsSource: "bookmaker" | "from-1x2" | "estimated";
  edge: number | null;
};

export type MatchAnalysis = {
  matchId: string;
  match: string;
  kickoffUtc: string;
  generatedAt: string;
  model: string;
  summary: string;
  keyFactors: string[];
  picks: AiPick[];
  bestBet: { market: AiMarket; selection: string; reason: string } | null;
  avoid: string[];
  riskNote: string;
  sources: { title: string; url: string }[];
};

const SYSTEM = `You are a careful professional football (soccer) betting analyst.
You estimate real probabilities; you never promise wins. Be honest about uncertainty.
Use the data given and, when available, the latest news (injuries, suspensions, line-ups, motivation, rotation, weather).
Bookmaker prices are usually well-informed: only disagree with them for a concrete reason.
Answer ONLY with one JSON object, no other text.`;

const parse = (s?: string | null) => {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
};
const short = (v: unknown, n: number) => {
  const s = typeof v === "string" ? v : JSON.stringify(v ?? null);
  return s.length > n ? s.slice(0, n) + "…" : s;
};

async function loadMatch(id: string) {
  return db.match.findUnique({
    where: { id },
    include: { league: true, predictions: { where: { coverage: { not: "stub" } } } },
  });
}
type LoadedMatch = NonNullable<Awaited<ReturnType<typeof loadMatch>>>;

function buildPrompt(m: LoadedMatch, model: Awaited<ReturnType<typeof getOutcomeModel>>): string {
  const engine = m.predictions
    .filter(p => (AI_MARKETS as readonly string[]).includes(p.market))
    .map(p => {
      const o = oddsView(p, m);
      const l = learnView(p, m, model, o.bookOdds);
      return `- ${p.market} ${p.selection}: engine ${Math.round(p.probability * 100)}%` +
        (l.learnedProb !== null ? `, corrected by past results ${Math.round(l.learnedProb * 100)}%` : "") +
        (o.bookOdds ? `, odds ${o.bookOdds} (${o.oddsSource})` : "");
    }).join("\n");
  const odds = parse(m.oddsJson), best = parse(m.bestBookOddsJson);
  return `Match: ${m.homeTeam} (home) v ${m.awayTeam} (away)
Competition: ${m.league?.name ?? "unknown"} (${m.league?.country ?? ""})
Kick-off (UTC): ${m.kickoffUtc.toISOString()}

Recent form (last 5, most recent first, W/D/L): home ${m.homeForm ?? "n/a"}, away ${m.awayForm ?? "n/a"}
Venue form: home at home ${m.homeVenueForm ?? "n/a"}, away away ${m.awayVenueForm ?? "n/a"}
Rest days: home ${m.restDaysHome ?? "n/a"}, away ${m.restDaysAway ?? "n/a"}
Head-to-head: ${short(parse(m.h2hJson), 1200)}
Bookmaker 1X2 odds: ${short(odds, 300)}
Best prices across bookmakers (1X2, over/under 2.5): ${short(best, 500)}
Injuries: ${short(parse(m.injuriesJson), 1200)}
Weather: ${short(parse(m.weatherJson), 200)}

Our engine's picks:
${engine || "(none)"}

Task:
1. Search for the latest team news for this match (injuries, suspensions, expected line-ups, motivation).
2. Give your own probability for the most likely outcome in each of these markets:
   1x2 (selection "1", "X" or "2"), double_chance ("1X", "X2" or "12"), dnb ("home" or "away"),
   ou15 / ou25 / ou35 ("over" or "under"), btts ("yes" or "no").
3. Pick at most one best bet, only if you see real value at the given odds; otherwise null.

Return JSON exactly like:
{"summary":"2-4 sentences","keyFactors":["...","..."],
 "picks":[{"market":"1x2","selection":"1","probability":0.55,"confidence":"medium","reason":"one sentence"}],
 "bestBet":{"market":"double_chance","selection":"1X","reason":"one sentence"} or null,
 "avoid":["markets or picks to avoid and why"],"riskNote":"one sentence"}`;
}

function normSelection(market: string, sel: string, m: LoadedMatch): string | null {
  const s = String(sel ?? "").trim();
  const u = s.toUpperCase();
  switch (market) {
    case "1x2": return ["1", "X", "2"].includes(u) ? u : /^home$/i.test(s) ? "1" : /^draw$/i.test(s) ? "X" : /^away$/i.test(s) ? "2" : null;
    case "double_chance": { const v = u.replace(/\s/g, ""); return v === "X1" ? "1X" : v === "2X" ? "X2" : v === "21" ? "12" : ["1X", "X2", "12"].includes(v) ? v : null; }
    case "dnb": return /^(home|1)$/i.test(s) ? `${m.homeTeam} DNB` : /^(away|2)$/i.test(s) ? `${m.awayTeam} DNB` : null;
    case "ou15": case "ou25": case "ou35": return /^over/i.test(s) ? "over" : /^under/i.test(s) ? "under" : null;
    case "btts": return /^(yes|y)$/i.test(s) ? "yes" : /^(no|n)$/i.test(s) ? "no" : null;
  }
  return null;
}

type RawOut = {
  summary?: string; keyFactors?: string[]; riskNote?: string; avoid?: string[];
  picks?: { market?: string; selection?: string; probability?: number; confidence?: string; reason?: string }[];
  bestBet?: { market?: string; selection?: string; reason?: string } | null;
};

function sanitize(raw: RawOut, m: LoadedMatch): Omit<MatchAnalysis, "matchId" | "match" | "kickoffUtc" | "generatedAt" | "model" | "sources"> {
  const picks: AiPick[] = [];
  const seen = new Set<string>();
  for (const p of raw.picks ?? []) {
    const market = String(p.market ?? "").toLowerCase() as AiMarket;
    if (!(AI_MARKETS as readonly string[]).includes(market) || seen.has(market)) continue;
    const selection = normSelection(market, String(p.selection ?? ""), m);
    let prob = Number(p.probability);
    if (prob > 1 && prob <= 100) prob = prob / 100;
    if (!selection || !(prob > 0 && prob < 1)) continue;
    seen.add(market);
    const o = oddsView({ market, selection, probability: prob, bookOdds: null, edge: null }, m);
    picks.push({
      market, selection,
      probability: Math.round(prob * 1000) / 1000,
      confidence: (["high", "medium", "low"].includes(String(p.confidence)) ? p.confidence : "medium") as AiPick["confidence"],
      reason: String(p.reason ?? "").slice(0, 300),
      odds: o.oddsSource === "estimated" ? null : o.bookOdds,
      oddsSource: o.oddsSource,
      edge: o.oddsSource === "estimated" ? null : o.edge,
    });
  }
  let bestBet: MatchAnalysis["bestBet"] = null;
  if (raw.bestBet && raw.bestBet.market) {
    const market = String(raw.bestBet.market).toLowerCase() as AiMarket;
    const selection = (AI_MARKETS as readonly string[]).includes(market) ? normSelection(market, String(raw.bestBet.selection ?? ""), m) : null;
    if (selection) bestBet = { market, selection, reason: String(raw.bestBet.reason ?? "").slice(0, 300) };
  }
  return {
    summary: String(raw.summary ?? "").slice(0, 1200),
    keyFactors: (raw.keyFactors ?? []).map(String).slice(0, 6),
    picks,
    bestBet,
    avoid: (raw.avoid ?? []).map(String).slice(0, 4),
    riskNote: String(raw.riskNote ?? "").slice(0, 300),
  };
}

export async function getCachedAnalysis(matchId: string): Promise<MatchAnalysis | null> {
  const row = await db.modelState.findUnique({ where: { key: AI_KEY_PREFIX + matchId } });
  return row?.notes ? (parse(row.notes) as MatchAnalysis | null) : null;
}

/**
 * Cached analysis, or a fresh one when `generate` is set and the match hasn't
 * started. Cached analyses are reused for 6 hours; a forced refresh is
 * allowed at most every 30 minutes (protects the free Gemini quota).
 */
export async function analyzeMatch(matchId: string, opts?: { generate?: boolean; refresh?: boolean }): Promise<{
  analysis: MatchAnalysis | null; status: "cached" | "generated" | "not-configured" | "not-found" | "locked" | "none";
}> {
  const cached = await getCachedAnalysis(matchId);
  const m = await loadMatch(matchId);
  if (!m) return { analysis: null, status: "not-found" };
  const started = m.kickoffUtc.getTime() <= Date.now() || m.status !== "scheduled";
  if (cached) {
    const age = Date.now() - new Date(cached.generatedAt).getTime();
    const fresh = age < CACHE_HOURS * 3600000;
    const mayRefresh = opts?.refresh && age > MIN_REFRESH_MINUTES * 60000;
    if (started || (fresh && !mayRefresh) || !opts?.generate) return { analysis: cached, status: started ? "locked" : "cached" };
  }
  if (!opts?.generate) return { analysis: null, status: "none" };
  if (started) return { analysis: null, status: "locked" };
  if (!geminiConfigured()) return { analysis: null, status: "not-configured" };

  const model = await getOutcomeModel();
  const prompt = buildPrompt(m, model);
  let res;
  try {
    res = await callGemini({ system: SYSTEM, prompt, search: true });
  } catch (err) {
    // Busy / out of quota on every model → no point retrying right away.
    if (err instanceof GeminiError && (err.status === 429 || err.status === 503)) throw err;
    // Some keys/models don't allow search grounding — try once without it.
    res = await callGemini({ system: SYSTEM, prompt });
  }
  const raw = extractJson<RawOut>(res.text);
  if (!raw) throw new Error("Gemini reply could not be read");
  const analysis: MatchAnalysis = {
    matchId: m.id,
    match: `${m.homeTeam} v ${m.awayTeam}`,
    kickoffUtc: m.kickoffUtc.toISOString(),
    generatedAt: new Date().toISOString(),
    model: res.model,
    sources: res.sources,
    ...sanitize(raw, m),
  };
  await db.modelState.upsert({
    where: { key: AI_KEY_PREFIX + m.id },
    create: { key: AI_KEY_PREFIX + m.id, value: analysis.picks.length, notes: JSON.stringify(analysis) },
    update: { value: analysis.picks.length, notes: JSON.stringify(analysis) },
  });
  return { analysis, status: "generated" };
}
