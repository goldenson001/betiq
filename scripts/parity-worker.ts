// Executed inside an isolated git archive by verify-engine-parity.mjs.
import { readFileSync } from "node:fs";
import { buildPredictionsForMatch, type MatchContext } from "../src/lib/prediction/engine";
const cases = JSON.parse(readFileSync(process.argv[2], "utf8")) as MatchContext[];
const engine = process.argv[3] === "legacy-view" ? (await import("../src/lib/prediction/legacy/engine")).buildPredictionsForMatch : buildPredictionsForMatch;
const results = cases.map(ctx => ({
  id: ctx.matchId,
  picks: engine(ctx).map(p => ({
    market: p.market, selection: p.selection, probability: p.probability,
    coverage: p.coverage ?? null, price: p.bookOdds ?? null,
    top: p.isTopPick, value: p.isValueBet
  }))
}));
console.log(JSON.stringify(results));
