/**
 * Real-odds view for predictions — display layer only.
 *
 * The prediction engine stores a `bookOdds` for every pick, but for several
 * markets there is no bookmaker price in the data, so the engine estimates
 * one from its own probability (~4% margin). This helper does NOT change the
 * engine or the database; API routes run predictions through `oddsView()`
 * just before returning them, so the site shows:
 *
 *   - 1X2 (1 / X / 2)          → the real price (best across bookmakers when known)
 *   - Over/Under 2.5           → the real bookmaker price
 *   - Double chance (1X/X2/12) → priced from the real 1X2 odds: 1 / (1/a + 1/b)
 *   - Draw no bet              → priced from the real 1X2 odds: win × (draw − 1) / draw
 *   - everything else          → unchanged, flagged "estimated" when the engine
 *                                found no bookmaker price
 *
 * The edge shown is recomputed from the price shown (probability × odds − 1).
 */

export type OddsSource = "bookmaker" | "from-1x2" | "estimated";

type MatchOdds = {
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

const parse = (s?: string | null): any => {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
};
const norm = (s: string) => (s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
const r3 = (x: number) => Math.round(x * 1000) / 1000;

function realPrice(market: string, selection: string, m: MatchOdds): { odds: number; book: string; source: OddsSource } | null {
  const odds = parse(m.oddsJson);
  const best = parse(m.bestBookOddsJson);
  const price = (k: string): { p: number; book: string } | null => {
    const b = Number(best?.[k]?.price);
    if (b > 1) return { p: b, book: String(best[k].book ?? "bookmaker") };
    const o = Number(odds?.[k]);
    return o > 1 ? { p: o, book: "espn" } : null;
  };

  if (market === "ou25" && (selection === "over" || selection === "under")) {
    const b = Number(best?.[selection === "over" ? "over25" : "under25"]?.price);
    return b > 1 ? { odds: r3(b), book: String(best[selection === "over" ? "over25" : "under25"].book ?? "bookmaker"), source: "bookmaker" } : null;
  }

  const h = price("home"), d = price("draw"), w = price("away");
  if (!h || !d || !w) return null;

  if (market === "1x2") {
    const x = selection === "1" ? h : selection === "X" ? d : selection === "2" ? w : null;
    return x ? { odds: r3(x.p), book: x.book, source: "bookmaker" } : null;
  }
  if (market === "double_chance") {
    const inv: Record<string, number> = { "1": 1 / h.p, X: 1 / d.p, "2": 1 / w.p };
    if (!["1X", "X2", "12"].includes(selection)) return null;
    const imp = selection.split("").reduce((s, k) => s + inv[k], 0);
    return { odds: r3(1 / imp), book: "from 1X2 odds", source: "from-1x2" };
  }
  if (market === "dnb") {
    const team = selection.replace(/\s*DNB\s*$/i, "");
    const isHome = norm(team) === norm(m.homeTeam) || (norm(team).length > 3 && norm(m.homeTeam).includes(norm(team)));
    const isAway = norm(team) === norm(m.awayTeam) || (norm(team).length > 3 && norm(m.awayTeam).includes(norm(team)));
    if (isHome === isAway) return null;
    const win = isHome ? h.p : w.p;
    const o = (win * (d.p - 1)) / d.p;
    return o > 1 ? { odds: r3(o), book: "from 1X2 odds", source: "from-1x2" } : null;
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
    bookOdds: p.bookOdds,
    edge: p.edge,
    bestBook: p.bestBook ?? null,
    oddsSource: p.bestBook ? "bookmaker" : "estimated",
  };
}
