import { describe, expect, test } from "bun:test";
import { discoverGlobalEvents } from "../src/lib/scrapers/global-coverage";
const base = [{ code: "eng.1", name: "Premier League", country: "England" }];
const event = (id: string, uid: string) => ({ id, uid, date: "2026-12-21T18:00:00Z", competitions: [{}] });
describe("global scoreboard", () => {
  test("discovers verified provider identities, deduplicates and preserves canonical naming", () => {
    const catalogue = { leagues: [{ id: "1", slug: "eng.1", name: "English Premier League" }, { id: "2", slug: "nga.2", name: "Provider competition" }] };
    const fixtures = { events: [event("11", "s:600~l:1~e:11"), event("22", "s:600~l:2~e:22"), event("22", "s:600~l:2~e:22"), event("33", "s:600~l:3~e:33")] };
    const result = discoverGlobalEvents(fixtures, catalogue, base);
    expect(result.map(x => x.league.code)).toEqual(["eng.1", "nga.2"]);
    expect(result[0].league.name).toBe("Premier League");
    expect(result[1].league.country).toBe("Nigeria");
  });
  test("invalid shapes, contradictory league IDs, and missing identities are rejected", () => {
    expect(discoverGlobalEvents(null, {}, base)).toEqual([]);
    const catalogue = { leagues: [{ id: "1", slug: "eng.1", name: "A" }, { id: "1", slug: "nga.2", name: "B" }] };
    expect(discoverGlobalEvents({ events: [event("11", "s:600~l:1~e:11")] }, catalogue, base)).toEqual([]);
    expect(discoverGlobalEvents({ events: [{...event("12", ""), date: "invalid", leagueSlug: "eng.1"}] }, {}, base)).toEqual([]);
  });
});
