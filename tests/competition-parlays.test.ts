import {describe,expect,test} from "bun:test";
import {competitionLegs,buildModelParlays,type Leg} from "../src/lib/ai/ensemble-parlays";
import type {DPMatch} from "../src/lib/daily-parlays/builder";
const leg=(matchId:string,odds:number,marketProbability:number):Leg=>({matchId,match:matchId,market:"1x2",selection:"1",odds,marketProbability,book:"test",engineProbability:null,votes:{}});
const now=new Date("2026-01-01T10:00Z");
describe("per-model competition tiers",()=>{
 test("odds targets use distinct fixtures and do not invent prices",()=>{
  const pool=[leg("a",1.3,.73),leg("a",2.5,.36),leg("b",1.6,.59),leg("c",2.1,.45),leg("d",2.6,.36)];
  const low=competitionLegs(pool,"odds-2"),high=competitionLegs(pool,"odds-5");
  expect(low.length).toBeGreaterThanOrEqual(2);expect(low.reduce((p,l)=>p*l.odds,1)).toBeGreaterThanOrEqual(2);
  expect(high.reduce((p,l)=>p*l.odds,1)).toBeGreaterThanOrEqual(5);
  for(const g of [low,high])expect(new Set(g.map(l=>l.matchId)).size).toBe(g.length);
  expect(competitionLegs([leg("a",2,.5),leg("a",3,.3)],"odds-5")).toEqual([]);
  expect(competitionLegs([leg("a",1.2,.8),leg("b",1.3,.73)],"odds-5")).toEqual([]);
 });
 test("higher confidence requires two distinct individually strong market quotes",()=>{
  const a=leg("a",1.3,.72),b=leg("b",1.4,.67),c=leg("c",2.2,.42);
  expect(competitionLegs([a,b,c],"high-win")).toEqual([a,b]);
  expect(competitionLegs([a,c],"high-win")).toEqual([]);
 });
 test("model competition independently respects votes, pre-kickoff timestamps and complete observed quotes",()=>{
  const matches=["a","b","c"].map(id=>({id,matchDate:"2026-01-01",kickoffUtc:"2026-01-01T18:00Z",kickoffBrussels:"19:00",homeTeam:"Home"+id,awayTeam:"Away"+id,status:"scheduled",homeScore:null,awayScore:null,
    oddsJson:JSON.stringify({__observedOddsV2:true,__source:"test",__capturedAt:"2026-01-01T09:00Z",home:1.75,draw:3.6,away:4.5}),bestBookOddsJson:null,predictions:[]}) as DPMatch);
  const a="ollama:a",b="gemini:b",c="ollama:missing";
  const reviews=Object.fromEntries(matches.map(m=>[m.id,{[a]:{model:a,generatedAt:"2026-01-01T09:00Z",picks:[{market:"1x2",selection:"1"}]},[b]:{model:b,generatedAt:"2026-01-01T09:00Z",picks:[{market:"1x2",selection:"2"}]}}]));
  const groups=buildModelParlays(matches,[a,b,c],reviews,now);
  expect(groups.find(g=>g.id===a+":competition:odds-2")?.legs.every(l=>l.selection==="1")).toBe(true);
  expect(groups.find(g=>g.id===b+":competition:odds-5")?.legs.every(l=>l.selection==="2")).toBe(true);
  expect(groups.filter(g=>g.model===c&&g.id.includes(":competition:")).every(g=>!g.legs.length)).toBe(true);
  const future={...reviews,a:{...reviews.a,[a]:{...reviews.a[a],generatedAt:"2026-01-01T18:30Z"}}};
  expect(buildModelParlays(matches.slice(0,2),[a],future,now).find(g=>g.id===a+":competition:odds-2")?.legs).toEqual([]);
 });
});
test("hosted-agent consensus remains independent of an offline local worker",()=>{
 const models=["openrouter:nvidia/nemotron-3.5-lightning:free","groq:openai/gpt-oss-120b","ollama:offline"];
 const matches=["a","b"].map(id=>({id,matchDate:"2026-01-01",kickoffUtc:"2026-01-01T18:00Z",kickoffBrussels:"19:00",homeTeam:"Home"+id,awayTeam:"Away"+id,status:"scheduled",homeScore:null,awayScore:null,
  oddsJson:JSON.stringify({__observedOddsV2:true,__source:"test",__capturedAt:"2026-01-01T09:00Z",home:1.75,draw:3.6,away:4.5}),bestBookOddsJson:null,predictions:[{market:"1x2",selection:"1",probability:0.6,coverage:"full"}]}) as DPMatch);
 const reviews=Object.fromEntries(matches.map(m=>[m.id,Object.fromEntries(models.slice(0,2).map(model=>[model,{model,generatedAt:"2026-01-01T09:00Z",picks:[{market:"1x2",selection:"1"}]}]))]));
 const groups=buildModelParlays(matches,models,reviews,now);
 expect(groups.find(g=>g.id==="cloud-consensus:competition:odds-2")?.legs.length).toBe(2);
 expect(groups.find(g=>g.id==="consensus:competition:odds-2")?.legs).toEqual([]);
 const missing=Object.fromEntries(matches.map(m=>[m.id,{[models[0]]:reviews[m.id][models[0]]}]));
 expect(buildModelParlays(matches,models,missing,now).find(g=>g.id==="cloud-consensus:competition:odds-2")?.legs).toEqual([]);
});
