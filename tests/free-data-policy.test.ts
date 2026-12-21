import { describe, expect, test } from "bun:test";
import { sourceAllowed, validPrice, forecastAllowed } from "../src/lib/scrapers/free-data-policy";

describe("zero-cost data policy", () => {
  test("no paid-capable source is enabled by a key alone", () => {
    expect(sourceAllowed("espn", {})).toBe(true);
    expect(sourceAllowed("openfootball", {})).toBe(true);
    expect(sourceAllowed("openligadb", {})).toBe(true);
    expect(sourceAllowed("unknown", {})).toBe(false);
    expect(sourceAllowed("the_odds_api", { THE_ODDS_API_KEY: "key" })).toBe(false);
    expect(sourceAllowed("football_data", { ENABLE_FREE_FOOTBALL_DATA: "1" })).toBe(false);
    expect(sourceAllowed("the_odds_api", { ENABLE_FREE_ODDS_API: "1", THE_ODDS_API_KEY: "key" })).toBe(true);
  });
  test("invalid or absent prices are not observed prices", () => {
    for (const price of [0, 1, NaN, Infinity, undefined, "2.0"]) expect(validPrice(price)).toBe(false);
    expect(validPrice(1.95)).toBe(true);
  });
  test("only pre-kickoff forecasts, never fixture-only or final results", () => {
    const kickoff = new Date("2026-01-02T18:00:00Z");
    const before = new Date("2026-01-02T17:00:00Z");
    expect(forecastAllowed("espn", kickoff, before, { espnStatus: "pre" }, true)).toBe(true);
    expect(forecastAllowed("espn", kickoff, kickoff, { espnStatus: "pre" }, true)).toBe(false);
    expect(forecastAllowed("espn", kickoff, before, { espnStatus: "post" }, true)).toBe(false);
    expect(forecastAllowed("football_data", kickoff, before, { status: "FINISHED" }, true)).toBe(false);
    expect(forecastAllowed("football_data", kickoff, before, { status: "TIMED" }, false)).toBe(false);
    expect(forecastAllowed("openfootball", kickoff, before, {}, true)).toBe(false);
  });
});
