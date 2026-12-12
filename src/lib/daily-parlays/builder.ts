/**
 * Daily parlays — a separate, read-only layer on top of the existing
 * predictions. It does NOT change the prediction engine or the old parlay
 * builder; it only reads today's matches + predictions and assembles
 * parlays from the picks most likely to win.
 *
 * Only legs with real bookmaker prices are used:
 *   - 1X2 (home or away win)          — odds from Match.oddsJson
 *   - Double chance 1X / X2 / 12       — priced from the same real 1X2 odds
 *     (1 / (1/home + 1/draw)); a real double-chance market costs about the same
 *   - Goals over/under 2.5             — odds from Match.bestBookOddsJson
 * (Other markets on the site use estimated odds, so they are left out.)
 *
 * Each leg's win chance = the self-learning model's probability
 * (lib/learning/outcome-model, trained on every graded pick) for markets
 * where it has beaten the raw engine on unseen results; otherwise half the
 * engine's probability + half the bookmaker's (margin-free) probability.
 *
 * Deterministic: the same date always gives the same parlays (predictions
 * are immutable once the day's pipeline has run), so results can be
 * tracked honestly over time.
 */

import { learnedProbability, type OutcomeModel } from "@/lib/learning/outcome-model";

export type DPMatch = {
  id: string;
  matchDate: string;
  kickoffUtc: Date | string;
  kickoffBrussels: string;
  homeTeam: string;
  awayTeam: string;
  status: string;
  homeScore: number | null;
  awayScore: number | null;
  oddsJson: string | null;
  bestBookOddsJson: string | null;
  leagueId?: string | null;
  league?: { name: string } | null;
  predictions: { market: string; selection: string; probability: number; coverage: string }[];
};

export type DPLeg = {
  matchId: string;
  match: string;
  league: string;
  kickoff: string;
  market: "1x2" | "double_chance" | "ou25";
  selection: string; // 1, 2, 1X, X2, 12, over, under
  label: string; // e.g. "1 (Benevento win)"
  odds: number;
  modelProb: number;
  marketProb: number;
  winChance: number;
  /** True when winChance comes from the self-learning model. */
  learned?: boolean;
  /** "bookmaker" = a real bookmaker price; "from-1x2" = double chance priced from the real 1X2 prices. */
  priceSource: "bookmaker" | "from-1x2";
  /** Where the price came from, e.g. "the-odds-api (best of 10+ books)" or "espn". */
  book: string | null;
  result: "won" | "lost" | "pending";
  score: string | null;
};

export type DPParlay = {
  id: string;
  name: string;
  description: string;
  legs: DPLeg[];
  combinedOdds: number;
  winChance: number;
  status: "won" | "lost" | "pending";
};

const parse = (s: string | null): any => {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
};

const r2 = (x: number) => Math.round(x * 100) / 100;

function outcome(leg: { market: string; selection: string }, m: DPMatch): "won" | "lost" | "pending" {
  if (m.status !== "finished" || m.homeScore === null || m.awayScore === null) return "pending";
  const h = m.homeScore, a = m.awayScore;
  const res = h > a ? "1" : h === a ? "X" : "2";
  if (leg.market === "1x2") return leg.selection === res ? "won" : "lost";
  if (leg.market === "double_chance") return leg.selection.includes(res) ? "won" : "lost";
  if (leg.market === "ou25") return (h + a > 2.5) === (leg.selection === "over") ? "won" : "lost";
  return "pending";
}

/** All usable legs for one match (real-priced markets only). */
function legsForMatch(m: DPMatch, model?: OutcomeModel | null, mw = 0.5): DPLeg[] {
  const out: DPLeg[] = [];
  const odds = parse(m.oddsJson);
  const best = parse(m.bestBookOddsJson);
  const league = m.league?.name ?? "";
  const base = {
    matchId: m.id,
    match: `${m.homeTeam} v ${m.awayTeam}`,
    league,
    kickoff: m.kickoffBrussels,
  };
  const pred = (market: string) => m.predictions.find(p => p.market === market && p.coverage !== "stub");

  // 1X2 + double chance from the 1X2 prices. Use the best real price across
  // bookmakers (bestBookOddsJson, from The Odds API) when available, otherwise
  // the match's own bookmaker odds (ESPN / DraftKings).
  const price = (k: "home" | "draw" | "away") => {
    const b = Number(best?.[k]?.price);
    return b > 1 ? { p: b, book: String(best[k].book ?? "best price") } : { p: Number(odds?.[k]), book: "espn" };
  };
  const ph = price("home"), pd_ = price("draw"), pw = price("away");
  const h = ph.p, d = pd_.p, w = pw.p;
  if (h > 1 && d > 1 && w > 1) {
    const ih = 1 / h, id = 1 / d, iw = 1 / w, sum = ih + id + iw;
    const q = { "1": ih / sum, X: id / sum, "2": iw / sum } as Record<string, number>;

    const p1 = pred("1x2");
    if (p1 && (p1.selection === "1" || p1.selection === "2")) {
      const o = p1.selection === "1" ? h : w;
      const team = p1.selection === "1" ? m.homeTeam : m.awayTeam;
      const mp = q[p1.selection];
      out.push({
        ...base, market: "1x2", selection: p1.selection,
        label: `${p1.selection} (${team} win)`,
        odds: r2(o), modelProb: p1.probability, marketProb: mp,
        winChance: mw * p1.probability + (1 - mw) * mp,
        priceSource: "bookmaker", book: p1.selection === "1" ? ph.book : pw.book,
        result: outcome({ market: "1x2", selection: p1.selection }, m), score: null,
      });
    }

    const pdc = pred("double_chance");
    if (pdc && ["1X", "X2", "12"].includes(pdc.selection)) {
      const parts = pdc.selection.split("") as ("1" | "X" | "2")[];
      const implied = parts.reduce((s, k) => s + (k === "1" ? ih : k === "X" ? id : iw), 0);
      const o = 1 / implied;
      const mp = parts.reduce((s, k) => s + q[k], 0);
      const text = pdc.selection === "1X" ? `${m.homeTeam} or draw`
        : pdc.selection === "X2" ? `draw or ${m.awayTeam}` : `${m.homeTeam} or ${m.awayTeam}`;
      out.push({
        ...base, market: "double_chance", selection: pdc.selection,
        label: `${pdc.selection} (${text})`,
        odds: r2(o), modelProb: pdc.probability, marketProb: mp,
        winChance: mw * pdc.probability + (1 - mw) * mp,
        priceSource: "from-1x2", book: null,
        result: outcome({ market: "double_chance", selection: pdc.selection }, m), score: null,
      });
    }
  }

  // Goals over/under 2.5
  const pou = pred("ou25");
  const ov = Number(best?.over25?.price), un = Number(best?.under25?.price);
  if (pou && (pou.selection === "over" || pou.selection === "under") && ov > 1 && un > 1) {
    const io = 1 / ov, iu = 1 / un;
    const isOver = pou.selection === "over";
    const mp = (isOver ? io : iu) / (io + iu);
    out.push({
      ...base, market: "ou25", selection: pou.selection,
      label: isOver ? "Over 2.5 goals" : "Under 2.5 goals",
      odds: r2(isOver ? ov : un), modelProb: pou.probability, marketProb: mp,
      winChance: mw * pou.probability + (1 - mw) * mp,
      priceSource: "bookmaker", book: String((isOver ? best?.over25?.book : best?.under25?.book) ?? "bookmaker"),
      result: outcome({ market: "ou25", selection: pou.selection }, m), score: null,
    });
  }

  const score = m.homeScore !== null && m.awayScore !== null ? `${m.homeScore}-${m.awayScore}` : null;
  return out.map(l => {
    const lp = learnedProbability(model, { market: l.market, selection: l.selection, probability: l.modelProb }, m);
    return lp === null ? { ...l, score } : { ...l, score, winChance: lp, learned: true };
  });
}

function makeParlay(id: string, name: string, description: string, legs: DPLeg[]): DPParlay {
  const combinedOdds = legs.reduce((o, l) => o * l.odds, 1);
  const winChance = legs.reduce((p, l) => p * l.winChance, 1);
  const status = legs.some(l => l.result === "lost") ? "lost"
    : legs.every(l => l.result === "won") ? "won" : "pending";
  return { id, name, description, legs, combinedOdds: r2(combinedOdds), winChance: Math.round(winChance * 1000) / 1000, status };
}

/**
 * Build the day's parlays. Always returns parlays when at least two matches
 * have a usable leg: the odds floor is relaxed step by step if needed.
 *
 * Every match is used in ONE parlay only, so a single bad result can't sink
 * several parlays at once: the Double takes the 2 strongest picks, the Treble
 * the next 3, and the Accumulator is built from the picks that are left.
 */
export function buildDailyParlays(
  date: string,
  matches: DPMatch[],
  model?: OutcomeModel | null,
  /** modelWeight: share of the pick's own probability in the win chance (rest = bookmaker). Default 0.5. */
  opts?: { modelWeight?: number },
): { parlays: DPParlay[]; poolSize: number; note: string | null } {
  const mw = Math.min(1, Math.max(0, opts?.modelWeight ?? 0.5));
  const all = matches.flatMap(m => legsForMatch(m, model, mw));

  let pool: DPLeg[] = [];
  let note: string | null = null;
  for (const minOdds of [1.2, 1.12, 1.01]) {
    const best = new Map<string, DPLeg>();
    for (const l of all) {
      if (l.odds < minOdds || l.odds > 2.6 || l.winChance < 0.5) continue;
      const cur = best.get(l.matchId);
      // Prefer a real bookmaker price; a double chance priced from the 1X2
      // odds is used only when it is clearly more likely to win (+5 pts).
      const score = (x: DPLeg) => x.winChance + (x.priceSource === "bookmaker" ? 0.05 : 0);
      if (!cur || score(l) > score(cur)) best.set(l.matchId, l);
    }
    pool = [...best.values()].sort((a, b) => b.winChance - a.winChance || b.odds - a.odds);
    // 8 different matches are needed for all three parlays (2 + 3 + 3).
    if (pool.length >= 8) break;
    if (minOdds > 1.01) note = "Few matches today — lower-priced legs were allowed so more parlays could be built.";
  }

  const parlays: DPParlay[] = [];
  const tag = date.replace(/-/g, "");
  // Hand out matches in order of strength; each match goes to one parlay only.
  let next = 0;
  if (pool.length - next >= 2) {
    parlays.push(makeParlay(`dp-${tag}-double`, "Banker Double",
      "The 2 picks most likely to win today.", pool.slice(next, next + 2)));
    next += 2;
  }
  if (pool.length - next >= 3) {
    parlays.push(makeParlay(`dp-${tag}-treble`, "Safe Treble",
      "The next 3 strongest picks — different matches from the Double.", pool.slice(next, next + 3)));
    next += 3;
  }
  if (pool.length - next >= 3) {
    const legs: DPLeg[] = [];
    let odds = 1;
    for (const l of pool.slice(next)) {
      legs.push(l);
      odds *= l.odds;
      if (legs.length >= 3 && odds >= 5) break;
      if (legs.length >= 8) break;
    }
    if (odds >= 3) {
      parlays.push(makeParlay(`dp-${tag}-acca`, "Odds-5 Accumulator",
        "The strongest remaining picks (no match from the Double or Treble), added until the combined odds reach about 5.", legs));
    }
  }
  if (pool.length < 2) note = "Not enough priced matches today to build a parlay.";
  else if (parlays.length < 3 && !note) note = "Not enough different matches today for all three parlays — each match is only used once.";
  return { parlays, poolSize: pool.length, note };
}
