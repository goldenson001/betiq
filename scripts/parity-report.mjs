import assert from "node:assert/strict";

export function compareEngines(legacy, rebuilt) {
  function index(rows) {
    const map = new Map();
    for (const row of rows) {
      assert(!map.has(row.id), "Duplicate fixture ID");
      const picks = new Map();
      for (const p of row.picks) {
        assert(!picks.has(p.market), "Duplicate market: " + p.market);
        assert(Number.isFinite(p.probability) && p.probability >= 0 && p.probability <= 1, "Invalid probability");
        picks.set(p.market, p);
      }
      map.set(row.id, picks);
    }
    return map;
  }
  const old = index(legacy), next = index(rebuilt);
  assert(old.size > 0 && old.size === next.size, "Fixture sets differ");
  const totals = { fixtures: old.size, shared: 0, sameSelection: 0, sameProbability: 0,
    sameTopFlag: 0, oldOnly: 0, newOnly: 0 };
  const perFixture = [];
  for (const [id, before] of old) {
    const after = next.get(id);
    assert(after, "Missing rebuilt fixture " + id);
    const markets = [];
    for (const market of new Set([...before.keys(), ...after.keys()])) {
      const a = before.get(market), b = after.get(market);
      if (!a || !b) {
        totals[a ? "oldOnly" : "newOnly"]++;
        markets.push({ market, status: a ? "legacy-only" : "rebuild-only" });
        continue;
      }
      const sameSelection = a.selection === b.selection;
      const delta = b.probability - a.probability;
      totals.shared++;
      totals.sameSelection += Number(sameSelection);
      // Exact strings and numeric probabilities at floating-point tolerance.
      totals.sameProbability += Number(sameSelection && Math.abs(delta) <= 1e-9);
      totals.sameTopFlag += Number(a.top === b.top);
      markets.push({ market, before: a.selection, after: b.selection, sameSelection,
        probabilityDeltaPoints: sameSelection ? Math.round(delta * 10000) / 100 : null,
        oldTop: a.top, newTop: b.top, oldCoverage: a.coverage, newCoverage: b.coverage,
        oldHasPrice: a.price !== null, newHasPrice: b.price !== null });
    }
    perFixture.push({ id, markets });
  }
  return { totals, perFixture };
}
