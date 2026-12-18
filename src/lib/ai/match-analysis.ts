/**
 * Gemini match analysis — an extra AI analyst on top of the existing engine.
 *
 * For one match it gives Gemini the raw match data (form, head-to-head, real
 * bookmaker odds, injuries, weather) plus Gemini's OWN lessons from past
 * mistakes, and lets it check the latest news with Google Search. It does not
 * see the engine's picks, so its view stays independent. Gemini returns a short analysis plus its own picks with
 * probabilities, which are priced with the real odds (lib/odds/real-odds).
 *
 * Nothing in the engine or the stored predictions changes. Analyses are cached
 * in ModelState (key "gemini:match:<id>", JSON in `notes`) — no schema change.
 * An analysis is frozen once the match kicks off, so Gemini's record can be
 * graded honestly afterwards (see /api/ai/record).
 */

import { db } from "@/lib/db";
import { callGemini, extractJson, geminiConfigured, GeminiError } from "./gemini";
import { oddsView, impliedProb } from "@/lib/odds/real-odds";
import { getGeminiModel, lessonsForPrompt } from "./gemini-learning";

export const AI_KEY_PREFIX = "gemini:match:";
/** Last Gemini run: { date, at, analysed, remaining, total, done, stopReason } — shown on the Parlays tab. */
export const AI_STATUS_KEY = "gemini_last_run";
const CACHE_HOURS = 6;
const MIN_REFRESH_MINUTES = 30;

export const AI_MARKETS = ["1x2", "double_chance", "dnb", "ou15", "ou25", "ou35", "btts"] as const;
type AiMarket = (typeof AI_MARKETS)[number];

export type AiPick = {
  market: AiMarket;
  selection: string; // engine format: 1/X/2, 1X/X2/12, "<Team> DNB", over/under, yes/no
  probability: number;
  /** Gemini's own view before comparing with the bookmaker. */
  ownProbability?: number | null;
  /** Bookmaker's margin-free probability for this pick (best prices), computed by the site. */
  bookmakerProbability?: number | null;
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
  /** What the prediction sites (FootyStats, Forebet, OLBG, Soccer Stats Hub) say, as found by Gemini. */
  sites?: SitePick[];
};

export type SitePick = { site: string; winner: "1" | "X" | "2" | null; btts: "yes" | "no" | null; bttsPercent: number | null };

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

/** The bookmakers' own (margin-free) probabilities for each market, as prompt lines. */
function bookieBlock(m: LoadedMatch): string {
  const pc = (market: string, sel: string) => {
    const q = impliedProb(market, sel, m);
    return q === null ? null : `${Math.round(q * 1000) / 10}%`;
  };
  const line = (label: string, items: [string, string, string][]) => {
    const parts = items.map(([market, sel, name]) => { const v = pc(market, sel); return v ? `${name} ${v}` : null; }).filter(Boolean);
    return parts.length ? `- ${label}: ${parts.join(", ")}` : null;
  };
  const lines = [
    line("1x2", [["1x2", "1", "\"1\" (home win)"], ["1x2", "X", "\"X\" (draw)"], ["1x2", "2", "\"2\" (away win)"]]),
    line("double_chance", [["double_chance", "1X", "\"1X\""], ["double_chance", "X2", "\"X2\""], ["double_chance", "12", "\"12\""]]),
    line("dnb", [["dnb", `${m.homeTeam} DNB`, "\"home\" (draw = stake back, counted as not lost)"], ["dnb", `${m.awayTeam} DNB`, "\"away\""]]),
    line("ou25", [["ou25", "over", "\"over\""], ["ou25", "under", "\"under\""]]),
  ].filter(Boolean);
  return lines.length ? lines.join("\n") : "- (no bookmaker prices available)";
}

export const PREDICTION_SITES = ["FootyStats", "Forebet", "OLBG", "Soccer Stats Hub"] as const;

/** The match data Gemini sees (no engine picks — Gemini stays independent). */
function matchData(m: LoadedMatch, compact = false): string {
  const odds = parse(m.oddsJson), best = parse(m.bestBookOddsJson);
  const n = compact ? 0.5 : 1;
  return `Match: ${m.homeTeam} (home) v ${m.awayTeam} (away)
Competition: ${m.league?.name ?? "unknown"} (${m.league?.country ?? ""})
Kick-off (UTC): ${m.kickoffUtc.toISOString()}
Recent form (last 5, most recent first, W/D/L): home ${m.homeForm ?? "n/a"}, away ${m.awayForm ?? "n/a"}
Venue form: home at home ${m.homeVenueForm ?? "n/a"}, away away ${m.awayVenueForm ?? "n/a"}
Rest days: home ${m.restDaysHome ?? "n/a"}, away ${m.restDaysAway ?? "n/a"}
Head-to-head: ${short(parse(m.h2hJson), 1200 * n)}
Bookmaker 1X2 odds: ${short(odds, 300)}
Best prices across bookmakers (1X2, over/under 2.5): ${short(best, 500)}
Injuries: ${short(parse(m.injuriesJson), 1200 * n)}
Weather: ${short(parse(m.weatherJson), 200)}
Bookmaker probabilities (bookmaker margin removed, best prices across bookmakers):
${bookieBlock(m)}`;
}

const TASK = `Task (for each match):
1. Search for the latest team news (injuries, suspensions, expected line-ups, motivation).
2. Look up what these football prediction sites say for the match: FootyStats (footystats.org),
   Forebet (forebet.com), OLBG (olbg.com tips) and Soccer Stats Hub. For each site you actually find,
   report its predicted winner ("1", "X" or "2") and its both-teams-to-score call ("yes"/"no", with its %
   if shown) in "sites". NEVER invent a site's prediction — leave a site out if you can't find it.
   Weigh each site by its track record given above (if any).
3. For the most likely outcome in each of these markets:
   1x2 (selection "1", "X" or "2"), double_chance ("1X", "X2" or "12"), dnb ("home" or "away"),
   ou15 / ou25 / ou35 ("over" or "under"), btts ("yes" or "no"):
   a. Form your OWN probability from the evidence (news, form, head-to-head, injuries, the sites) — "ownProbability".
   b. Compare it with the bookmaker probability (where given) — "bookmakerProbability".
   c. Decide your final "probability". Bookmakers are usually well-informed: stay close to their number
      unless you have a concrete reason to differ, and say that reason in "reason". Differences of more than
      about 8 percentage points need strong evidence.
4. Pick at most one best bet, only where your final probability is clearly above the bookmaker's
   (real value); otherwise null.`;

const ONE_SCHEMA = `{"summary":"2-4 sentences","keyFactors":["...","..."],
 "sites":[{"site":"Forebet","winner":"1","btts":"yes","bttsPercent":61}],
 "picks":[{"market":"1x2","selection":"1","ownProbability":0.58,"bookmakerProbability":0.52,"probability":0.55,"confidence":"medium","reason":"one sentence, incl. why you differ from the bookmaker"}],
 "bestBet":{"market":"double_chance","selection":"1X","reason":"one sentence"} or null,
 "avoid":["markets or picks to avoid and why"],"riskNote":"one sentence"}`;

function buildPrompt(m: LoadedMatch, lessons: string): string {
  return `${matchData(m)}

${lessons ? lessons + "\n\n" : ""}${TASK}

Return JSON exactly like:
${ONE_SCHEMA}`;
}

function buildBatchPrompt(ms: LoadedMatch[], lessons: string): string {
  const blocks = ms.map((m, i) => `### M${i + 1}\n${matchData(m, true)}`).join("\n\n");
  return `${blocks}

${lessons ? lessons + "\n\n" : ""}${TASK}

Analyse EVERY match above. Return JSON exactly like:
{"matches":[{"id":"M1", ...the fields below...}, {"id":"M2", ...}]}
where each match object has the fields:
${ONE_SCHEMA}`;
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
  picks?: { market?: string; selection?: string; probability?: number; ownProbability?: number; confidence?: string; reason?: string }[];
  bestBet?: { market?: string; selection?: string; reason?: string } | null;
  sites?: { site?: string; winner?: string; btts?: string; bttsPercent?: number }[];
};

function siteName(s: string): string | null {
  const k = s.toLowerCase().replace(/[^a-z]/g, "");
  if (k.includes("footy")) return "FootyStats";
  if (k.includes("forebet")) return "Forebet";
  if (k.includes("olbg")) return "OLBG";
  if (k.includes("soccerstats") || k.includes("statshub")) return "Soccer Stats Hub";
  return null;
}

function sanitizeSites(raw: RawOut["sites"]): SitePick[] {
  const out: SitePick[] = [];
  for (const s of raw ?? []) {
    const site = siteName(String(s.site ?? ""));
    if (!site || out.some(o => o.site === site)) continue;
    const w = String(s.winner ?? "").toUpperCase().trim();
    const b = String(s.btts ?? "").toLowerCase().trim();
    const pct = Number(s.bttsPercent);
    const pick: SitePick = {
      site,
      winner: w === "1" || w === "X" || w === "2" ? w : null,
      btts: b.startsWith("y") ? "yes" : b.startsWith("n") ? "no" : null,
      bttsPercent: pct > 0 && pct <= 100 ? Math.round(pct) : null,
    };
    if (pick.winner || pick.btts) out.push(pick);
  }
  return out;
}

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
    let own = Number(p.ownProbability);
    if (own > 1 && own <= 100) own = own / 100;
    const bq = impliedProb(market, selection, m);
    picks.push({
      market, selection,
      probability: Math.round(prob * 1000) / 1000,
      ownProbability: own > 0 && own < 1 ? Math.round(own * 1000) / 1000 : null,
      bookmakerProbability: bq === null ? null : Math.round(bq * 1000) / 1000,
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
    sites: sanitizeSites(raw.sites),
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

  // Gemini works independently: it never sees the engine's picks, only the
  // match data and its OWN past mistakes (lib/ai/gemini-learning).
  const prompt = buildPrompt(m, lessonsForPrompt(await getGeminiModel()));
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
  await saveAnalysis(analysis);
  return { analysis, status: "generated" };
}

async function saveAnalysis(a: MatchAnalysis) {
  await db.modelState.upsert({
    where: { key: AI_KEY_PREFIX + a.matchId },
    create: { key: AI_KEY_PREFIX + a.matchId, value: a.picks.length, notes: JSON.stringify(a) },
    update: { value: a.picks.length, notes: JSON.stringify(a) },
  });
}

/**
 * Analyse several matches in ONE Gemini request (default 6). Much lighter on
 * the free Gemini quota than one request per match, so a whole day's
 * programme fits. Matches already analysed (fresh) or already started are
 * skipped. Throws GeminiError on quota/overload so callers can stop.
 */
export async function analyzeBatch(matchIds: string[]): Promise<{ generated: string[]; skipped: string[]; model?: string }> {
  if (!geminiConfigured()) return { generated: [], skipped: matchIds };
  const ms = await db.match.findMany({
    where: { id: { in: matchIds } },
    include: { league: true, predictions: { where: { coverage: { not: "stub" } } } },
  });
  const todo: LoadedMatch[] = [];
  const skipped: string[] = [];
  for (const m of ms) {
    const started = m.kickoffUtc.getTime() <= Date.now() || m.status !== "scheduled";
    const cached = await getCachedAnalysis(m.id);
    const fresh = cached && Date.now() - new Date(cached.generatedAt).getTime() < CACHE_HOURS * 3600000;
    if (started || fresh) skipped.push(m.id); else todo.push(m);
  }
  if (todo.length === 0) return { generated: [], skipped };

  const prompt = buildBatchPrompt(todo, lessonsForPrompt(await getGeminiModel()));
  const call = (search: boolean) => callGemini({ system: SYSTEM, prompt, search, maxOutputTokens: 8000 * todo.length, timeoutMs: 60000 + 8000 * todo.length });
  let res;
  try {
    res = await call(true);
  } catch (err) {
    if (err instanceof GeminiError && (err.status === 429 || err.status === 503)) throw err;
    if (err instanceof Error && /timed out/i.test(err.message)) throw err;
    res = await call(false);
  }
  const raw = extractJson<{ matches?: (RawOut & { id?: string })[] }>(res.text);
  if (!raw?.matches?.length) throw new Error("Gemini batch reply could not be read");

  const generated: string[] = [];
  for (const entry of raw.matches) {
    const idx = Number(String(entry.id ?? "").replace(/\D/g, "")) - 1;
    const m = todo[idx];
    if (!m || generated.includes(m.id)) continue;
    const analysis: MatchAnalysis = {
      matchId: m.id,
      match: `${m.homeTeam} v ${m.awayTeam}`,
      kickoffUtc: m.kickoffUtc.toISOString(),
      generatedAt: new Date().toISOString(),
      model: res.model,
      sources: res.sources,
      ...sanitize(entry, m),
    };
    if (analysis.picks.length === 0) continue;
    await saveAnalysis(analysis);
    generated.push(m.id);
  }
  return { generated, skipped, model: res.model };
}
