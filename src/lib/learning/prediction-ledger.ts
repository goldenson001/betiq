import {expandedOptions,validVotes,type Vote} from "../ai/ensemble";
import {gradeVote,type ResultMatch,type Grade} from "../ai/ensemble-performance";
export type LedgerPick=Vote&{probability:number;coverage:string;challenger:number|null};
export type Capture={version:1;date:string;matchId:string;homeTeam:string;awayTeam:string;kickoff:string;capturedAt:string;picks:LedgerPick[]};
export type Settlement={version:1;matchId:string;date:string;settledAt:string;score:string;grades:Grade[]};
export type Sample={date:string;matchId:string;market:string;p:number;y:0|1};
export type MarketFit={market:string;trainMatches:number;holdoutMatches:number;trainPicks:number;holdoutPicks:number;rawBrier:number|null;candidateBrier:number|null;offset:number;active:boolean};
export type LearningFit={version:1;date:string;trainedAt:string;markets:MarketFit[]};
const clamp=(p:number)=>Math.max(0.01,Math.min(0.99,p));
export function validCapture(c:Capture){return c?.version===1&&typeof c.matchId==="string"&&typeof c.homeTeam==="string"&&typeof c.awayTeam==="string"&&typeof c.date==="string"&&Number.isFinite(Date.parse(c.capturedAt))&&Date.parse(c.capturedAt)<Date.parse(c.kickoff)&&Array.isArray(c.picks)&&c.picks.every(p=>Number.isFinite(p.probability)&&p.probability>0&&p.probability<1&&p.coverage!=="stub"&&validVotes([p],expandedOptions(c)).length===1);}
export function createCapture(m:{id:string;matchDate:string;homeTeam:string;awayTeam:string;kickoffUtc:Date;status:string;predictions:(Vote&{probability:number;coverage:string;createdAt:Date})[]},now:Date,fit:LearningFit|null):Capture|null{
 if(m.status!=="scheduled"||+m.kickoffUtc<=+now)return null;
 const picks:LedgerPick[]=[],seen=new Set<string>();
 for(const p of m.predictions){
  const key=p.market+"\0"+p.selection;
  if(seen.has(key)||p.coverage==="stub"||!Number.isFinite(+p.createdAt)||+p.createdAt>+now||!Number.isFinite(p.probability)||p.probability<=0||p.probability>=1||!validVotes([p],expandedOptions(m)).length)continue;
  seen.add(key);
  const model=fit?.markets.find(x=>x.market===p.market&&x.active);
  picks.push({market:p.market,selection:p.selection,probability:p.probability,coverage:p.coverage,challenger:model?clamp(p.probability+model.offset):null});
 }
 return picks.length?{version:1,date:m.matchDate,matchId:m.id,homeTeam:m.homeTeam,awayTeam:m.awayTeam,kickoff:m.kickoffUtc.toISOString(),capturedAt:now.toISOString(),picks}:null;
}
export function settleCapture(c:Capture,m:ResultMatch,now:Date):Settlement|null{
 if(!validCapture(c)||m.id!==c.matchId||m.homeTeam!==c.homeTeam||m.awayTeam!==c.awayTeam||m.status!=="finished"||!m.resultProcessed||typeof m.homeScore!=="number"||typeof m.awayScore!=="number"||+now<=Date.parse(c.kickoff))return null;
 const grades=c.picks.map(p=>gradeVote(p,m));
 if(!grades.some(g=>g==="won"||g==="lost"||g==="void"))return null;
 return {version:1,matchId:m.id,date:c.date,settledAt:now.toISOString(),score:m.homeScore+"-"+m.awayScore,grades};
}
export function samplesFrom(c:Capture,s:Settlement):Sample[]{
 if(!validCapture(c)||s?.version!==1||s.matchId!==c.matchId||s.date!==c.date||!Array.isArray(s.grades)||s.grades.length!==c.picks.length||!Number.isFinite(Date.parse(s.settledAt))||Date.parse(s.settledAt)<=Date.parse(c.kickoff))return [];
 return c.picks.flatMap((p,i)=>s.grades[i]==="won"||s.grades[i]==="lost"?[{date:c.date,matchId:c.matchId,market:p.market,p:p.probability,y:s.grades[i]==="won"?1 as const:0 as const}]:[]);
}
const count=(rows:Sample[])=>new Set(rows.map(s=>s.matchId)).size;
const offset=(rows:Sample[])=>Math.max(-0.15,Math.min(0.15,rows.reduce((n,r)=>n+r.y-r.p,0)/(rows.length+30)));
const brier=(rows:Sample[],delta:number|null)=>rows.reduce((n,r)=>n+((delta===null?r.p:clamp(r.p+delta))-r.y)**2,0)/rows.length;
/** Forward validation by whole calendar days. Never promote on in-sample fit or a small sample. */
export function fitLedger(samples:Sample[],date:string,now:Date):LearningFit{
 const clean=samples.filter(s=>s.date<date&&Number.isFinite(s.p)&&s.p>0&&s.p<1&&(s.y===0||s.y===1));
 const markets=[...new Set(clean.map(s=>s.market))].sort().map(market=>{
  const rows=clean.filter(s=>s.market===market),days=[...new Set(rows.map(s=>s.date))].sort();
  const cut=days[Math.floor(days.length*0.7)]??date,train=rows.filter(s=>s.date<cut),holdout=rows.filter(s=>s.date>=cut);
  const delta=offset(train),raw=holdout.length?brier(holdout,null):null,candidate=holdout.length?brier(holdout,delta):null;
  const active=count(train)>=30&&count(holdout)>=15&&days.length>=5&&raw!==null&&candidate!==null&&candidate<raw-0.002;
  return {market,trainMatches:count(train),holdoutMatches:count(holdout),trainPicks:train.length,holdoutPicks:holdout.length,rawBrier:raw,candidateBrier:candidate,offset:delta,active};
 });
 return {version:1,date,trainedAt:now.toISOString(),markets};
}
