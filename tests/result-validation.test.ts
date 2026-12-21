import {test,expect} from "bun:test";
import {parseFootballScore,scoreInteger} from "../src/lib/scrapers/espn-result-policy";
import {verifiedPredictionGrade,verifiedRawForecast,verifiedParlayGrade} from "../src/lib/learning/result-validation";
const final={state:"post",completed:true,name:"STATUS_FULL_TIME"};
test("strict integer and status parsing",()=>{
 expect(scoreInteger("2 (4 pens)")).toBeNull();expect(scoreInteger(-1)).toBeNull();expect(scoreInteger(1.5)).toBeNull();
 expect(parseFootballScore({state:"pre"},0,0,[],[]).homeScore).toBeNull();
 expect(parseFootballScore({state:"in",completed:true},0,1,[],[]).status).toBe("live");
 expect(parseFootballScore({completed:true},0,1,[],[]).status).toBe("scheduled");
 expect(parseFootballScore({...final,completed:false},1,2,[],[]).awayScore).toBeNull();
 expect(parseFootballScore({state:"post",name:"STATUS_POSTPONED"},0,0,[],[]).status).toBe("postponed");
});
test("regulation scores and object-shaped half-time periods, including zero",()=>{
 const r=parseFootballScore(final,"0","2",[{period:1,value:0},{period:2,value:0}],[{period:1,value:1},{period:2,value:1}]);
 expect(r).toEqual({status:"finished",homeScore:0,awayScore:2,htHomeScore:0,htAwayScore:1});
 expect(parseFootballScore(final,0,2,[{period:2,value:0}],[{period:1,value:3}]).htHomeScore).toBeNull();
});
test("extra-time and shootout aggregate scores never grade regulation markets",()=>{
 for(const marker of ["STATUS_FINAL_PEN","After Extra Time","AET","Penalty Shootout"]){
  const r=parseFootballScore({...final,name:marker},3,2,[],[]);
  expect(r.homeScore).toBeNull();
 }
 expect(parseFootballScore(final,3,2,[0,1,2],[0,1,1]).homeScore).toBeNull();
});
const kickoff=new Date("2026-12-21T18:00:00Z");
const before=new Date("2026-12-21T17:00:00Z"),now=new Date("2026-12-21T21:00:00Z");
const match={id:"m",homeTeam:"Home",awayTeam:"Away",kickoffUtc:kickoff,status:"finished",resultProcessed:true,homeScore:1,awayScore:1};
test("pre-match only, draws void DNB, and missing evidence never wins",()=>{
 const p={market:"dnb",selection:"Home DNB",createdAt:before,coverage:"real"};
 expect(verifiedPredictionGrade(p,match,now)).toBe("void");
 expect(verifiedPredictionGrade({...p,createdAt:kickoff},match,now)).toBe("ungraded");
 expect(verifiedPredictionGrade({...p,coverage:"stub"},match,now)).toBe("ungraded");
 expect(verifiedPredictionGrade({...p,market:"ou25",selection:"under"},{...match,status:"live"},now)).toBe("ungraded");
 expect(verifiedPredictionGrade({...p,market:"htft",selection:"X/X"},match,now)).toBe("ungraded");
});
test("raw source requires both captured and inserted prior to kickoff",()=>{
 const p={createdAt:before,source:{name:"espn"},payloadJson:JSON.stringify({"1x2":"1",raw:{capturedAt:before.toISOString(),espnStatus:"pre"}})};
 expect(verifiedRawForecast(p,kickoff,now)).toBe(true);
 expect(verifiedRawForecast({...p,createdAt:kickoff},kickoff,now)).toBe(false);
 expect(verifiedRawForecast({...p,payloadJson:JSON.stringify({"1x2":"1",raw:{capturedAt:kickoff.toISOString(),espnStatus:"pre"}})},kickoff,now)).toBe(false);
 expect(verifiedRawForecast({...p,payloadJson:"broken"},kickoff,now)).toBe(false);
});
test("bool-only parlay requires every leg fully graded",()=>{
 expect(verifiedParlayGrade(["won","won"])).toBe("won");
 expect(verifiedParlayGrade(["won","lost"])).toBe("lost");
 expect(verifiedParlayGrade(["won","ungraded"])).toBe("ungraded");
 expect(verifiedParlayGrade(["lost","ungraded"])).toBe("ungraded");
 expect(verifiedParlayGrade(["won","void"])).toBe("ungraded");
 expect(verifiedParlayGrade([])).toBe("ungraded");
});
