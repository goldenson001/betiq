/**
 * Real-odds view for predictions — display layer only.
 *
 * Legacy engine versions stored a `bookOdds` for every pick, but for several
 * markets there is no bookmaker price in the data, so the engine estimates
 * one from its own probability (~4% margin). This helper does NOT change the
 * engine or the database; API routes run predictions through `oddsView()`
 * just before returning them, so the site shows:
 *
 *   - 1X2 (1 / X / 2)          → the real price (best across bookmakers when known)
 *   - Over/Under 2.5           → the real bookmaker price
 *   - Unsupported/unmarked quotes → null prices; fair odds are separate.
 * The edge is computed only from an observed price.
 */

import { observedEnvelope, isObservedPrice } from "./provenance";

export type OddsSource = "bookmaker" | "from-1x2" | "estimated";

export type MatchOdds = {
  homeTeam: string;
  awayTeam: string;
  oddsJson?: string | null;
  bestBookOddsJson?: string | null;
};

type PredLike = {
  market: string;
  selection: string;
  probability: number;
  bookOdds: number | null;
  edge: number | null;
  bestBook?: string | null;
};

const parse = (s?: string | null): any => observedEnvelope(s);
const norm = (s: string) => (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
const r3 = (x: number) => Math.round(x * 1000) / 1000;

function realPrice(market: string, selection: string, m: MatchOdds): { odds: number; book: string; source: OddsSource } | null {
  const odds = parse(m.oddsJson);
  const best = parse(m.bestBookOddsJson);
  const price = (k: string): { p: number; book: string } | null => {
    const b = Number(best?.[k]?.price);
    if (isObservedPrice(b)) return { p: b, book: String(best[k].book ?? "bookmaker") };
    const o = Number(odds?.[k]);
    return isObservedPrice(o) ? { p: o, book: String(odds?.__source ?? "provider") } : null;
  };

  const binaryKeys: Record<string, Record<string,string>> = { ou15: {over:"over15",under:"under15"}, ou25: {over:"over25",under:"under25"}, ou35: {over:"over35",under:"under35"}, btts: {yes:"bttsYes",no:"bttsNo"} };
  const key = binaryKeys[market]?.[selection];
  if (key) {
    const p = price(key);
    return p ? { odds: r3(p.p), book: p.book, source: "bookmaker" } : null;
  }

  const h = price("home"), d = price("draw"), w = price("away");
  if (!h || !d || !w) return null;
  // Mismatched price feeds (implied total far from ~100–120%) → no real price.
  const book = 1 / h.p + 1 / d.p + 1 / w.p;
  if (book < 0.97 || book > 1.3) return null;

  if (market === "1x2") {
    const x = selection === "1" ? h : selection === "X" ? d : selection === "2" ? w : null;
    return x ? { odds: r3(x.p), book: x.book, source: "bookmaker" } : null;
  }
  return null;
}

/** Fields to spread over a prediction before returning it from an API route. */
export function oddsView(p: PredLike, m: MatchOdds | null | undefined): {
  bookOdds: number | null;
  edge: number | null;
  bestBook: string | null;
  oddsSource: OddsSource;
} {
  const real = m ? realPrice(p.market, p.selection, m) : null;
  if (real) {
    return { bookOdds: real.odds, edge: r3(p.probability * real.odds - 1), bestBook: real.book, oddsSource: real.source };
  }
  return {
    bookOdds: null,
    edge: null,
    bestBook: null,
    oddsSource: "estimated",
  };
}

/**
 * Bookmaker's margin-free probability that the pick wins (as it is graded),
 * or null without an observed price. DNB is conditional on a non-draw.
 */
export function impliedProb(market: string, selection: string, m: MatchOdds): number | null {
  const odds = parse(m.oddsJson);
  const best = parse(m.bestBookOddsJson);
  if (market === "ou25") {
    const o = Number(best?.over25?.price ?? odds?.over25), u = Number(best?.under25?.price ?? odds?.under25);
    if (!(o > 1 && u > 1)) return null;
    const io = 1 / o, iu = 1 / u;
    return selection === "over" ? io / (io + iu) : selection === "under" ? iu / (io + iu) : null;
  }
  const pr = (k: string): number | null => {
    const b = Number(best?.[k]?.price);
    if (b > 1) return b;
    const o = Number(odds?.[k]);
    return o > 1 ? o : null;
  };
  const h = pr("home"), d = pr("draw"), w = pr("away");
  if (!h || !d || !w) return null;
  const s = 1 / h + 1 / d + 1 / w;
  if (s < 0.97 || s > 1.3) return null; // mismatched price feeds
  const q: Record<string, number> = { "1": 1 / h / s, X: 1 / d / s, "2": 1 / w / s };
  if (market === "1x2") return q[selection] ?? null;
  if (market === "double_chance") {
    if (!["1X", "X2", "12"].includes(selection)) return null;
    return selection.split("").reduce((a, k) => a + q[k], 0);
  }
  if (market === "dnb") {
    const team = selection.replace(/\s*DNB\s*$/i, "");
    const isHome = norm(team) === norm(m.homeTeam) || (norm(team).length > 3 && norm(m.homeTeam).includes(norm(team)));
    const isAway = norm(team) === norm(m.awayTeam) || (norm(team).length > 3 && norm(m.awayTeam).includes(norm(team)));
    if (isHome === isAway) return null;
    return (isHome ? q["1"] : q["2"]) / (q["1"] + q["2"]);
  }
  return null;
}
