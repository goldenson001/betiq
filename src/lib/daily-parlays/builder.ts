/** Read-only combinations from observed, pre-match 1X2 or goal-total quotes.
 * Historical combinations are reconstructions, not frozen records.
 * Unquoted markets and contradictory evidence are excluded.
 */
import { learnedProbability, type OutcomeModel } from "@/lib/learning/outcome-model";
import { crossCheck, type LegCheck, type NewsPicks } from "./cross-check";
import { quotedMarket } from "./quoted-market";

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
  h2hJson?: string | null;
  homeForm?: string | null;
  awayForm?: string | null;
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
  /** Cross-check against head-to-head, team strength and news (lib/daily-parlays/cross-check). */
  check?: LegCheck;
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

function legsForMatch(m: DPMatch, model?: OutcomeModel | null, mw = 0.5, bestOnly = false): DPLeg[] {
  const out: DPLeg[] = [];
  const league = m.league?.name ?? "";
  const base = {
    matchId: m.id,
    match: `${m.homeTeam} v ${m.awayTeam}`,
    league,
    kickoff: m.kickoffBrussels,
  };
  const pred = (market: string) => m.predictions.find(p => p.market === market && p.coverage !== "stub" && Number.isFinite(p.probability) && p.probability > 0 && p.probability <= 1);

  // Actual pre-match 1X2 quotes only. Never mix sources to complete the market.
  const quoted = quotedMarket(m, ["home","draw","away"] as const, bestOnly);
  if (quoted) {
    const h=quoted.home.price, d=quoted.draw.price, w=quoted.away.price;
    const ih=1/h, id=1/d, iw=1/w, sum=ih+id+iw;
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
        priceSource: "bookmaker", book: p1.selection === "1" ? quoted.home.book : quoted.away.book,
        result: outcome({ market: "1x2", selection: p1.selection }, m), score: null,
      });
    }

  }

  // Double chance is excluded until an actual quote for that market is available.
  // Goals over/under 2.5
  const pou = pred("ou25");
  const totals=quotedMarket(m,["over25","under25"] as const,bestOnly);
  if (pou && (pou.selection === "over" || pou.selection === "under") && totals) {
    const ov=totals.over25.price, un=totals.under25.price;
    const io = 1 / ov, iu = 1 / un;
    const isOver = pou.selection === "over";
    const mp = (isOver ? io : iu) / (io + iu);
    out.push({
      ...base, market: "ou25", selection: pou.selection,
      label: isOver ? "Over 2.5 goals" : "Under 2.5 goals",
      odds: r2(isOver ? ov : un), modelProb: pou.probability, marketProb: mp,
      winChance: mw * pou.probability + (1 - mw) * mp,
      priceSource: "bookmaker", book: isOver ? totals.over25.book : totals.under25.book,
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
 * Build the day's parlays — FEW legs at good odds, not many tiny ones.
 *
 * Every extra leg multiplies in another chance to lose, so each parlay has at
 * most 3 matches, and legs are chosen for strong value at decent prices
 * instead of stacking 1.20 favourites:
 *
 *   Banker Double     2 legs, odds 1.30–2.00 each, the highest win chances
 *   Value Treble      3 legs, odds 1.45–2.40, ranked by value
 *                     (win chance × odds), win chance ≥ 55%
 *   Odds-5 Parlay     2 or 3 legs, odds 1.70–3.20 each, combined ≈ 4.5–9:
 *                     the combination with the highest chance of winning,
 *                     so 2 legs are used whenever 2 can reach the target
 *
 * Every leg must pass the cross-check first (lib/daily-parlays/cross-check):
 * head-to-head must back the pick, or — without conclusive H2H — team strength
 * and the latest news must. Every match is used in ONE parlay only. When a day is short of matches the
 * limits are relaxed step by step (and a note says so).
 */
export function buildDailyParlays(
  date: string,
  matches: DPMatch[],
  model?: OutcomeModel | null,
  /**
   * modelWeight: share of the pick's own probability in the win chance (rest = bookmaker). Default 0.5.
   * news: Gemini analyses by match id — the latest-news signal for the cross-check.
   */
  opts?: { modelWeight?: number; news?: Map<string, NewsPicks>; bestPriceOnly?: boolean },
): { parlays: DPParlay[]; poolSize: number; note: string | null; rejected?: number } {
  // Default 0: win chance = the bookmaker's (margin-free) probability — it beat
  // our model in the backtest. Gemini's parlays pass 1 (its own probability).
  const mw = Math.min(1, Math.max(0, opts?.modelWeight ?? 0));
  // Every candidate leg is cross-checked (H2H, then team strength + news);
  // legs the evidence doesn't back are never used.
  const checked = matches.flatMap(m => legsForMatch(m, model, mw, opts?.bestPriceOnly ?? true).map(l => ({ ...l, check: crossCheck(l, m, opts?.news?.get(m.id)) })));
  const all = checked.filter(l => l.check.ok);
  const rejected = checked.length - all.length;
  const used = new Set<string>();
  const ev = (l: DPLeg) => l.winChance * l.odds; // expected return per 1 staked
  const notes: string[] = [];

  /** Best leg per unused match that passes `ok`, sorted by `score` (highest first). */
  const candidates = (ok: (l: DPLeg) => boolean, score: (l: DPLeg) => number): DPLeg[] => {
    const best = new Map<string, DPLeg>();
    for (const l of all) {
      if (used.has(l.matchId) || !ok(l)) continue;
      const cur = best.get(l.matchId);
      if (!cur || score(l) > score(cur)) best.set(l.matchId, l);
    }
    return [...best.values()].sort((a, b) => score(b) - score(a) || b.odds - a.odds);
  };
  /** First set of limits that yields `n` legs; earlier limits are stricter. */
  const pick = (n: number, tiers: { ok: (l: DPLeg) => boolean; score: (l: DPLeg) => number }[], label: string): DPLeg[] | null => {
    for (let t = 0; t < tiers.length; t++) {
      const c = candidates(tiers[t].ok, tiers[t].score);
      if (c.length >= n) {
        if (t > 0) notes.push(`${label}: limits relaxed — few matches fit today.`);
        const legs = c.slice(0, n);
        legs.forEach(l => used.add(l.matchId));
        return legs;
      }
    }
    return null;
  };

  const parlays: DPParlay[] = [];
  const tag = date.replace(/-/g, "");
  const bonus = (l: DPLeg) => (l.priceSource === "bookmaker" ? 0.02 : 0);

  // 1. Banker Double — the two most likely winners, even at short odds.
  // Prioritize probability without claiming the free-tier policy was backtested.
  const strong = (l: DPLeg) => l.winChance + (l.priceSource === "bookmaker" ? 0.05 : 0);
  const dbl = pick(2, [
    { ok: l => l.odds >= 1.2 && l.odds <= 2.6 && l.winChance >= 0.5, score: strong },
    { ok: l => l.odds >= 1.12 && l.odds <= 2.6 && l.winChance >= 0.5, score: strong },
    { ok: l => l.odds >= 1.01 && l.odds <= 2.6 && l.winChance >= 0.5, score: strong },
  ], "Banker Double");
  if (dbl) parlays.push(makeParlay(`dp-${tag}-double`, "Banker Double",
    "The 2 picks most likely to win today (cross-checked). Uses recorded pre-match prices; no performance guarantee.", dbl));

  // 2. Value Treble — three picks with the best value at decent odds.
  const tre = pick(3, [
    { ok: l => l.odds >= 1.45 && l.odds <= 2.4 && l.winChance >= 0.55 && ev(l) >= 0.97, score: l => ev(l) + bonus(l) },
    { ok: l => l.odds >= 1.35 && l.odds <= 2.6 && l.winChance >= 0.5, score: l => ev(l) + bonus(l) },
    { ok: l => l.odds >= 1.2 && l.winChance >= 0.5, score: l => ev(l) + bonus(l) },
  ], "Value Treble");
  if (tre) parlays.push(makeParlay(`dp-${tag}-treble`, "Value Treble",
    "Three different matches with the best value at decent odds (1.45–2.40) — no tiny-odds filler.", tre));

  // 3. Odds-5 Parlay — 2 or 3 legs reaching ~5, the combination most likely to win.
  for (const [minO, maxO, minWin] of [[1.7, 3.2, 0.42], [1.5, 3.6, 0.38]] as const) {
    const c = candidates(l => l.odds >= minO && l.odds <= maxO && l.winChance >= minWin && ev(l) >= 0.95, l => ev(l)).slice(0, 10);
    const found: { legs: DPLeg[] | null; p: number } = { legs: null, p: 0 };
    const consider = (legs: DPLeg[]) => {
      const o = legs.reduce((x, l) => x * l.odds, 1);
      if (o < (legs.length === 2 ? 4.5 : 5) || o > 9) return;
      const p = legs.reduce((x, l) => x * l.winChance, 1);
      if (p > found.p) { found.p = p; found.legs = legs; }
    };
    for (let a = 0; a < c.length; a++) for (let b2 = a + 1; b2 < c.length; b2++) {
      consider([c[a], c[b2]]);
      for (let d = b2 + 1; d < c.length; d++) consider([c[a], c[b2], c[d]]);
    }
    if (found.legs) {
      if (minO < 1.7) notes.push("Odds-5 Parlay: limits relaxed — few matches fit today.");
      const legs = found.legs;
      legs.forEach(l => used.add(l.matchId));
      parlays.push(makeParlay(`dp-${tag}-acca`, "Odds-5 Parlay",
        `For fun, small stakes only: ${legs.length} picks at bigger odds (combined about 5). Higher combined odds also mean a lower estimated chance of success.`, legs));
      break;
    }
  }

  const poolSize = new Set(all.map(l => l.matchId)).size;
  let note: string | null = notes.length ? notes.join(" ") : null;
  if (parlays.length === 0) note = "Not enough independently cross-checked matches with observed pre-match prices to build a parlay.";
  else if (parlays.length < 3) note = `${note ? note + " " : ""}Not enough strong picks today for all three parlays — no weak legs were added to fill them.`;
  return { parlays, poolSize, note, rejected };
}
