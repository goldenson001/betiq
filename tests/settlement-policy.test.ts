import {test,expect} from "bun:test";
import {chooseSettlementDates,readSettlement} from "../src/lib/learning/settlement-policy";
import {confirmedResultIndex,resultForFixture} from "../src/lib/learning/result-identity";
const today="2026-12-22";
const r=(date:string,lastAttempt:number|null=null,overdue=1)=>({date,lastAttempt,overdue});
test("yesterday then oldest unattempted eligible backlog, max two",()=>{
 expect(chooseSettlementDates([r("2026-12-21",10),r("2026-12-20",1),r("2026-12-16"),r("2026-12-14"),r("2026-12-22",null,0)],today)).toEqual(["2026-12-21","2026-12-16"]);
 expect(chooseSettlementDates([r("2026-12-21",10),r("2026-12-20",1),r("2026-12-16",20)],today)).toEqual(["2026-12-21","2026-12-20"]);
});
test("invalid dates, zero overdue and future dates ignored",()=>{
 expect(chooseSettlementDates([r("2026-12-23"),r("2026-02-30"),r("2026-12-21",null,0)],today)).toEqual([]);
});
const match={externalId:"m",homeTeam:"Home",awayTeam:"Away",kickoffUtc:"2026-12-21T18:00:00Z"};
const result={...match,status:"finished",homeScore:2,awayScore:1,htHomeScore:1,htAwayScore:0};
const now=new Date("2026-12-21T22:00:00Z");
test("duplicate identical provider records accepted, conflicting ones withheld",()=>{
 expect(resultForFixture(confirmedResultIndex([result,result]),match,now)).toEqual(result);
 expect(resultForFixture(confirmedResultIndex([result,{...result,homeScore:3},result]),match,now)).toBeUndefined();
});
test("mismatched teams, changed kickoff and premature results withheld",()=>{
 const index=confirmedResultIndex([result]);
 expect(resultForFixture(index,{...match,homeTeam:"Other"},now)).toBeUndefined();
 expect(resultForFixture(index,{...match,kickoffUtc:"2026-12-21T19:00Z"},now)).toBeUndefined();
 expect(resultForFixture(index,match,new Date("2026-12-21T17:00Z"))).toBeUndefined();
 expect(resultForFixture(index,{...match,kickoffUtc:"bad"},now)).toBeUndefined();
});
test("settlement report validates counts and does not expose provider errors",()=>{
 const report={date:today,at:"2026-12-22T04:00Z",status:"pending",overdue:1,processed:2,predictionsEvaluated:3,secret:"hidden"};
 expect(readSettlement(JSON.stringify(report),today)).toEqual({date:today,at:report.at,status:"pending",overdue:1,processed:2,predictionsEvaluated:3});
 expect(readSettlement(JSON.stringify({...report,overdue:-1}),today)).toBeNull();
});
test("stale running marker becomes incomplete",()=>{
 const report={date:today,at:"2026-12-22T04:00Z",status:"running",overdue:1,processed:0,predictionsEvaluated:0};
 expect(readSettlement(JSON.stringify(report),today,Date.parse("2026-12-22T04:11Z"))?.status).toBe("failed");
});
