import {describe,expect,test} from "bun:test";
import {expandedOptions,validVotes,validReview} from "../src/lib/ai/ensemble";
import {reviewEvidence,evidenceOptions} from "../src/lib/ai/ensemble-evidence";
import {gradeVote,frozenPerformance,modelPerformance} from "../src/lib/ai/ensemble-performance";
const fixture={id:"target",leagueId:"l",homeTeam:"Home",awayTeam:"Away",kickoffUtc:new Date("2026-03-20T18:00Z")};
const now=new Date("2026-03-20T10:00Z");
const match={...fixture,status:"finished",resultProcessed:true,homeScore:2,awayScore:1,htHomeScore:1,htAwayScore:0,corners:10,cards:null};
describe("expanded AI reviews and tracked outcomes",()=>{
 test("14 original markets except first corner order",()=>{
  const options=expandedOptions(fixture);expect(Object.keys(options).length).toBe(14);expect(options.corners_first).toBeUndefined();
  expect(validVotes([{market:"dnb",selection:"Other DNB"},{market:"win_btts",selection:"Home win + BTTS"}],options)).toEqual([{market:"win_btts",selection:"Home win + BTTS"}]);
  expect(validReview({model:"m",generatedAt:"2026-03-19",picks:[{market:"dnb",selection:"Home DNB"}]},"m",fixture.kickoffUtc,now,fixture)?.picks.length).toBe(1);
 });
 test("evidence gates missing totals and halftime; future/same day removed",()=>{
  const rows=Array.from({length:8},(_,i)=>[{...fixture,id:"h"+i,awayTeam:"Other",kickoffUtc:new Date(Date.UTC(2026,2,i+1)),homeScore:2,awayScore:1,htHomeScore:1,htAwayScore:0,corners:10,cards:null},{...fixture,id:"a"+i,homeTeam:"Other",kickoffUtc:new Date(Date.UTC(2026,2,i+1)),homeScore:0,awayScore:1,htHomeScore:0,htAwayScore:0,corners:9,cards:null}]).flat();
  const evidence=reviewEvidence([...rows,{...rows[0],id:"today",kickoffUtc:new Date("2026-03-20T00:00Z")}],fixture,now);
  expect(evidence.home.n).toBe(8);const opts=evidenceOptions(fixture,evidence);expect(opts.htft).toBeDefined();expect(opts.corners_ou).toBeDefined();expect(opts.cards_ou).toBeUndefined();
  expect(evidenceOptions(fixture,reviewEvidence([],fixture,now)).htft).toBeUndefined();
 });
 test("settlement preserves void and missing, joint and first-half exact",()=>{
  expect(gradeVote({market:"htft",selection:"1/1"},match)).toBe("won");
  expect(gradeVote({market:"win_btts",selection:"Home win + BTTS"},match)).toBe("won");
  expect(gradeVote({market:"corners_ou",selection:"over 9.5"},match)).toBe("won");
  expect(gradeVote({market:"cards_ou",selection:"over 4.5"},match)).toBe("ungraded");
  expect(gradeVote({market:"htft",selection:"1/1"},{...match,htHomeScore:null})).toBe("ungraded");
  expect(gradeVote({market:"dnb",selection:"Home DNB"},{...match,homeScore:1})).toBe("void");
  expect(gradeVote({market:"1x2",selection:"1"},{...match,resultProcessed:false})).toBe("ungraded");
 });
 test("only graded selections enter accuracy, snapshots cannot use post-kickoff records",()=>{
  const picks=[{market:"1x2",selection:"1"},{market:"cards_ou",selection:"over 4.5"}];
  const r=modelPerformance([match],["m"],{target:{m:{model:"m",generatedAt:"2026-03-19",picks}}})[0];expect(r.accuracy).toBe(1);expect(r.ungraded).toBe(1);
  const two={...match,id:"other"};
  const group={id:"m",name:"m",legs:[{...picks[0],matchId:"target",odds:2},{...picks[0],matchId:"other",odds:2}]};
  expect(frozenPerformance([{capturedAt:"2026-03-19",groups:[group]}],[match,two])[0].won).toBe(1);
  expect(frozenPerformance([{capturedAt:"2026-03-21",groups:[group]}],[match,two])[0].ungraded).toBe(1);
 });
});

test("auditing validates review timestamps independently and counts abstentions and missing",()=>{
 const abstain={...match,id:"abstain"},late={...match,id:"late"},invalid={...match,id:"invalid",kickoffUtc:"bad-date"},missing={...match,id:"missing"};
 const p={market:"1x2",selection:"1"};
 const review=(generatedAt:string,picks:typeof p[])=>({model:"m",generatedAt,picks});
 const result=modelPerformance([match,abstain,late,invalid,missing],["m"],{
  target:{m:review("2026-03-19",[p,p])},abstain:{m:review("2026-03-19",[])},
  late:{m:review("2026-03-20T18:00Z",[p])},invalid:{m:review("2026-03-19",[p])}},
  new Date("2026-03-21T00:00Z"))[0];
 expect(result.won).toBe(1);expect(result.reviewedMatches).toBe(2);expect(result.gradedMatches).toBe(1);
 expect(result.abstainedMatches).toBe(1);expect(result.missingReviews).toBe(3);expect(result.eligibleMatches).toBe(5);
});
test("no reviewed results means unknown accuracy, not zero percent",()=>{
 expect(modelPerformance([match],["m"],{})[0].accuracy).toBeNull();
});
