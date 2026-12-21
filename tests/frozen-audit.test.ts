import {test,expect} from "bun:test";
import {frozenAudit,frozenPerformance} from "../src/lib/ai/ensemble-performance";
const now=new Date("2026-03-21T12:00Z");
const base={id:"a",matchDate:"2026-03-20",kickoffUtc:"2026-03-20T18:00Z",homeTeam:"Home",awayTeam:"Away",status:"finished",resultProcessed:true,homeScore:2,awayScore:1};
const matches=[base,{...base,id:"b",homeScore:0,awayScore:1}];
const group={id:"stats:market",name:"Market",legs:[{matchId:"a",market:"1x2",selection:"1",odds:2,book:"espn"},{matchId:"b",market:"1x2",selection:"1",odds:1.9,book:"espn"}]};
const snapshot={date:"2026-03-20",capturedAt:"2026-03-20T09:00Z",groups:[group]};
test("audit retains original odds and grades confirmed results",()=>{
 const g=frozenAudit([snapshot],matches,now)[0];
 expect(g.combinedOdds).toBe(3.8);expect(g.grade).toBe("lost");expect(g.integrity).toBe("verified");
 expect(g.legs.map(l=>[l.odds,l.grade,l.score])).toEqual([[2,"won","2-1"],[1.9,"lost","0-1"]]);
});
test("unprocessed or missing results do not generate a win",()=>{
 const g=frozenAudit([snapshot],[base,{...matches[1],resultProcessed:false}],now)[0];
 expect(g.grade).toBe("ungraded");expect(g.legs[1].score).toBeNull();
 const lost=frozenAudit([snapshot],[{...base,homeScore:0,awayScore:1},{...matches[1],resultProcessed:false}],now)[0];
 expect(lost.grade).toBe("lost");
});
test("late or wrong-date captures cannot enter wins",()=>{
 for(const bad of [{...snapshot,capturedAt:"2026-03-20T19:00Z"},{...snapshot,date:"2026-03-19"}]){
  const g=frozenAudit([bad],matches,now)[0];expect(g.grade).toBe("ungraded");expect(g.integrity).toBe("unverified");
 }
 expect(frozenAudit([{...snapshot,capturedAt:"2026-03-22T00:00Z"}],matches,now)).toEqual([]);
});
test("malformed groups and repeated legs are skipped; duplicate snapshots count once",()=>{
 const invalid={...snapshot,groups:[null,{...group,legs:[group.legs[0],group.legs[0]]},{...group,legs:[null,group.legs[0]]}]};
 expect(frozenAudit([invalid],matches,now)).toEqual([]);
 expect(frozenAudit([snapshot,snapshot],matches,now).length).toBe(1);
 expect(frozenPerformance([snapshot,snapshot],matches)[0].lost).toBe(1);
});
