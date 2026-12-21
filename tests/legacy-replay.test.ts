import {test,expect} from "bun:test";
import { replayInput } from "../src/lib/prediction/legacy/replay-input";
import { compareCapturedMatch } from "../src/lib/prediction/legacy/replay";
const f={id:"test",homeTeam:"Sample Home",awayTeam:"Sample Away",leagueId:null,kickoffUtc:new Date("2026-12-22T20:00:00Z")};
const now=new Date("2026-12-22T12:00:00Z");
const base={ "1x2":"1",probabilities:{home:.5,draw:.25,away:.25},odds:{home:2,draw:3.5,away:4,over25:1.9},
 raw:{source:"espn",espnStatus:"pre",capturedAt:"2026-12-22T10:00:00Z",homeRaw:f.homeTeam,awayRaw:f.awayTeam,homeForm:"WWDDL",awayForm:"LLDWW",observedOddsV2:true}};
const input=(raw=base.raw)=>replayInput(f,JSON.stringify({...base,raw}),now);
test("controlled replay uses same captured prices and neutral weights, not incomplete odds",()=>{
 const r=input()!;
 expect(r.ctx.marketOdds).toEqual({home:2,draw:3.5,away:4});
 expect(r.ctx.rawPredictions[0].weight).toBe(1);
 expect(r.formAvailable).toBe(true);
 expect(input({...base.raw,observedOddsV2:false})!.ctx.marketOdds).toEqual({});
});
test("rejects post-kickoff, future, mismatched and live captures",()=>{
 for(const r of [{...base.raw,capturedAt:"2026-12-22T20:00:00Z"},{...base.raw,capturedAt:"2026-12-22T14:00:00Z"},
 {...base.raw,homeRaw:"Other Team"},{...base.raw,espnStatus:"in"}])expect(input(r)).toBeNull();
});
test("H2H excludes same-day and duplicates and recomputes direction",()=>{
 const game={date:"2026-12-20",homeTeam:f.awayTeam,awayTeam:f.homeTeam,homeScore:0,awayScore:2,result:"away"};
 const r=replayInput(f,JSON.stringify({...base,raw:{...base.raw,h2h:{lastMatches:[game,game,{...game,date:"2026-12-22"}]}}}),now)!;
 expect(r.h2hCount).toBe(1);
 expect(JSON.parse(r.ctx.h2hJson!).lastMatches[0].result).toBe("home");
});
test("comparison returns selections/probabilities only, not legacy synthesized odds or stakes",()=>{
 const r=compareCapturedMatch(f,JSON.stringify(base),now)!;
 expect(r.rows.length).toBeGreaterThan(0);
 expect(Object.keys(r.rows.find(x=>x.market==="1x2")!.legacy!).sort()).toEqual(["probability","selection"]);
 expect(r.rows.find(x=>x.market==="1x2")!.rebuilt).not.toBeNull();
});
