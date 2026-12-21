import { quotedMarket } from "../daily-parlays/quoted-market";
import { formProbability } from "../prediction/form-model";
import { normalizeTeam } from "../scrapers/normalize";
import { type Review, type Vote } from "./ensemble";

/** Distinct deterministic statistical methods, NOT external AI or independent data providers. */
export const STAT_MODELS = ["stats:market","stats:form","stats:h2h"] as const;
type Fixture={homeTeam:string;awayTeam:string;status:string;kickoffUtc:Date;oddsJson:string|null;bestBookOddsJson:string|null};
const obj=(x:unknown):Record<string,unknown>|null=>x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:null;
const count=(n:unknown):n is number=>typeof n==="number"&&Number.isInteger(n)&&n>=0;
function resultVote(p:number[],gap=0.05):Vote[]{
 const ranked=p.map((v,i)=>({v,selection:["1","X","2"][i]})).sort((a,b)=>b.v-a.v);
 return ranked[0].v-ranked[1].v>=gap?[{market:"1x2",selection:ranked[0].selection}]:[];
}
function binary(market:string,p:number,yes:string,no:string):Vote[]{
 return p>=0.55?[{market,selection:yes}]:p<=0.45?[{market,selection:no}]:[];
}
export function statisticalReviews(m:Fixture,payloadJson:string|null,now:Date):Review[]{
 if(m.status!=="scheduled"||!(+m.kickoffUtc>+now))return [];
 const results:Review[]=[];
 const add=(model:string,picks:Vote[])=>{if(picks.length)results.push({model,generatedAt:now.toISOString(),picks});};
 const money=quotedMarket(m,["home","draw","away"] as const,false,now);
 const totals=quotedMarket(m,["over25","under25"] as const,false,now);
 const mp:Vote[]=[];
 if(money){
  const inv=[1/money.home.price,1/money.draw.price,1/money.away.price],s=inv.reduce((a,b)=>a+b,0);
  mp.push(...resultVote(inv.map(x=>x/s)));
 }
 if(totals){const o=1/totals.over25.price,u=1/totals.under25.price;mp.push(...binary("ou25",o/(o+u),"over","under"));}
 add(STAT_MODELS[0],mp);
 let raw:Record<string,unknown>|null=null;
 try {raw=obj(obj(JSON.parse(payloadJson??"null"))?.raw);}catch{return results;}
 if(!raw||raw.source!=="espn"||raw.espnStatus!=="pre"||typeof raw.homeRaw!=="string"||typeof raw.awayRaw!=="string"||
   normalizeTeam(raw.homeRaw)!==m.homeTeam||normalizeTeam(raw.awayRaw)!==m.awayTeam||typeof raw.capturedAt!=="string")return results;
 const capture=Date.parse(raw.capturedAt);
 if(!Number.isFinite(capture)||capture>+now||capture>=+m.kickoffUtc)return results;
 const h=raw.homeForm,a=raw.awayForm;
 if(typeof h==="string"&&typeof a==="string"&&/^[WDL]{3,5}$/.test(h)&&/^[WDL]{3,5}$/.test(a)){
  const f=formProbability(h,a);
  if(f)add(STAT_MODELS[1],resultVote([f.pHome,f.pDraw,f.pAway]));
 }
 const meetings=obj(raw.h2h)?.lastMatches;
 if(!Array.isArray(meetings))return results;
 const seen=new Set<string>(),rows:{h:number;a:number}[]=[];
 for(const item of meetings.slice(0,30)){
  const g=obj(item);
  if(!g||typeof g.date!=="string"||typeof g.homeTeam!=="string"||typeof g.awayTeam!=="string"||
    !count(g.homeScore)||!count(g.awayScore))continue;
  const t=Date.parse(g.date);
  // Exclude same-calendar-day results as a conservative protection against date-only history.
  if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)>=new Date(capture).toISOString().slice(0,10))continue;
  const gh=normalizeTeam(g.homeTeam),ga=normalizeTeam(g.awayTeam);
  const direct=gh===m.homeTeam&&ga===m.awayTeam,reverse=gh===m.awayTeam&&ga===m.homeTeam;
  if(!direct&&!reverse)continue;
  const key=new Date(t).toISOString().slice(0,10)+":"+gh+":"+ga;
  if(seen.has(key))continue;
  seen.add(key);rows.push(direct?{h:g.homeScore,a:g.awayScore}:{h:g.awayScore,a:g.homeScore});
 }
 if(rows.length>=3){
  const n=rows.length,p=(f:(r:{h:number;a:number})=>boolean)=>rows.filter(f).length/n;
  const picks=resultVote([p(r=>r.h>r.a),p(r=>r.h===r.a),p(r=>r.h<r.a)],0.15);
  for(const [market,line] of [["ou15",1.5],["ou25",2.5],["ou35",3.5]] as const)picks.push(...binary(market,p(r=>r.h+r.a>line),"over","under"));
  picks.push(...binary("btts",p(r=>r.h>0&&r.a>0),"yes","no"));
  add(STAT_MODELS[2],picks);
 }
 return results;
}
