import {describe,expect,test} from "bun:test";
import {localModels,modelIds,validVotes,validReview,unanimous,voteFor} from "../src/lib/ai/ensemble";
import {buildModelParlays} from "../src/lib/ai/ensemble-parlays";
import type {DPMatch} from "../src/lib/daily-parlays/builder";
const now=new Date("2026-01-01T10:00Z"),kickoff="2026-01-01T18:00Z";
const p={market:"1x2",selection:"1"},models=["ollama:a","ollama:b"];
const review=(model:string,selection="1")=>({model,generatedAt:"2026-01-01T09:00Z",picks:[{...p,selection}]});
const odds=JSON.stringify({__observedOddsV2:true,home:1.8,draw:3.5,away:4.2,__source:"test",__capturedAt:"2026-01-01T09:00Z"});
const match=(id:string):DPMatch=>({id,matchDate:"2026-01-01",kickoffUtc:kickoff,kickoffBrussels:"19:00",homeTeam:"Home"+id,awayTeam:"Away"+id,status:"scheduled",homeScore:null,awayScore:null,oddsJson:odds,bestBookOddsJson:null,predictions:[{...p,probability:0.6,coverage:"real"}]});
describe("multi-model review",()=>{
 test("explicit opt-in models and no cloud tags",()=>{expect(modelIds({})).toEqual([]);expect(localModels({ENSEMBLE_OLLAMA_MODELS:"a,b,a,x:cloud,https://evil"})).toEqual(["a","b"]);});
 test("invalid/conflicting choices cannot become votes",()=>{expect(validVotes([p,{...p,selection:"2"},{market:"btts",selection:"yes"},{market:"bogus",selection:"yes"}])).toEqual([{market:"btts",selection:"yes"}]);});
 test("only matching pre-kickoff review, missing is not agreement",()=>{expect(validReview(review(models[0]),models[0],kickoff,now)).not.toBeNull();expect(validReview({...review(models[0]),generatedAt:kickoff},models[0],kickoff,now)).toBeNull();expect(voteFor(p)).toBe("missing");expect(unanimous(p,models,{[models[0]]:review(models[0])})).toBe(false);});
 test("consensus requires each model plus engine, observed prices and two distinct upcoming matches",()=>{
  const a={[models[0]]:review(models[0]),[models[1]]:review(models[1])};
  const b={[models[0]]:review(models[0]),[models[1]]:review(models[1],"2")};
  const m=[match("1"),match("2"),{...match("3"),oddsJson:JSON.stringify({home:1.8,draw:3.5,away:4.2})}, {...match("4"),kickoffUtc:"2026-01-01T08:00Z"}];
  const result=buildModelParlays(m,models,{"1":a,"2":a,"3":a,"4":a},now).find(g=>g.id==="consensus")!;
  expect(result.legs.map(l=>l.matchId)).toEqual(["1","2"]);expect(result.combinedOdds).toBe(3.24);
  expect(buildModelParlays(m,models,{"1":a,"2":b,"3":a,"4":a},now).find(g=>g.id==="consensus")?.legs).toEqual([]);
 });
});

test("statistical votes cannot satisfy external AI consensus",()=>{const stat=["stats:a","stats:b"],a=Object.fromEntries(stat.map(m=>[m,review(m)]));const g=buildModelParlays([match("1"),match("2")],stat,{"1":a,"2":a},now);expect(g.find(x=>x.id==="consensus")?.legs).toEqual([]);expect(g.find(x=>x.id==="stats-consensus")?.legs.length).toBe(2);});
