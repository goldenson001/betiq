/** Walk-forward archive evaluation. No database writes or odds assumptions. */
import {goalModel1X2,goalModelOverUnder,goalModelBtts,goalModelWinBtts,goalModelBttsOver25,goalModelHtFt,goalModelCorrectScore,type GoalModelFit} from "../prediction/poisson";
import {ENGINE_CONFIG} from "../config";
type Game={date:string;home:string;away:string;h:number;a:number;hh:number|null;ha:number|null};
type Distribution=Record<string,number>;
type Measure={n:number;correct:number;brier:number;logLoss:number};
type Pair={model:Measure;baseline:Measure};
export type ArchiveInput={code:string;data:unknown};
const score=(x:unknown):x is [number,number]=>Array.isArray(x)&&x.length===2&&x.every(v=>Number.isSafeInteger(v)&&v>=0&&v<=99);
const obj=(x:unknown):Record<string,unknown>=>x!==null&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:{};
const outcome=(h:number,a:number)=>h>a?"1":h<a?"2":"X";
const empty=():Measure=>({n:0,correct:0,brier:0,logLoss:0});
function dateValid(d:string){const t=new Date(d+"T00:00:00Z");return /^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(+t)&&t.toISOString().slice(0,10)===d;}
export function readArchive(data:unknown) {
  const raw=obj(data).matches;
  if(!Array.isArray(raw))throw Error("Invalid archive");
  const unique=new Map<string,Game>(),conflicts=new Set<string>();
  let invalid=0,duplicates=0;
  for(const entry of raw){
    const m=obj(entry),s=obj(m.score),ft=Array.isArray(m.score)?m.score:s.ft;
    if(typeof m.date!=="string"||!dateValid(m.date)||typeof m.team1!=="string"||typeof m.team2!=="string"||!m.team1.trim()||!m.team2.trim()||m.team1.trim()===m.team2.trim()||!score(ft)){invalid++;continue;}
    const ht=score(s.ht)&&s.ht[0]<=ft[0]&&s.ht[1]<=ft[1]?s.ht:null;
    const g={date:m.date,home:m.team1.trim(),away:m.team2.trim(),h:ft[0],a:ft[1],hh:ht?.[0]??null,ha:ht?.[1]??null};
    const key=JSON.stringify([g.date,g.home,g.away]),old=unique.get(key);
    if(old){duplicates++;if(old.h!==g.h||old.a!==g.a||(old.hh!==null&&g.hh!==null&&(old.hh!==g.hh||old.ha!==g.ha)))conflicts.add(key);}
    if(!old||old.hh===null)unique.set(key,g);
  }
  return {games:[...unique.entries()].filter(([k])=>!conflicts.has(k)).map(([,g])=>g).sort((a,b)=>a.date.localeCompare(b.date)||a.home.localeCompare(b.home)||a.away.localeCompare(b.away)),rows:raw.length,invalid,duplicates,conflicts:conflicts.size};
}
function average(a:Game[],field:"h"|"a"){return a.reduce((s,g)=>s+g[field],0)/a.length;}
function fit(history:Game[],home:Game[],away:Game[]):GoalModelFit {
  const lh=Math.max(0.1,average(history,"h")),la=Math.max(0.1,average(history,"a"));
  const shrink=(rows:Game[],field:"h"|"a",prior:number)=>(rows.reduce((s,g)=>s+g[field],0)+5*prior)/(rows.length+5);
  return {lambdaHome:Math.max(0.1,Math.min(5,Math.sqrt(shrink(home,"h",lh)*shrink(away,"h",lh)))),
    lambdaAway:Math.max(0.1,Math.min(5,Math.sqrt(shrink(home,"a",la)*shrink(away,"a",la)))),confidence:0};
}
function empirical(history:Game[],keys:string[],label:(g:Game)=>string|null):Distribution{
  const c:Distribution=Object.fromEntries(keys.map(k=>[k,1]));let n=keys.length;
  for(const g of history){const k=label(g);if(k!==null&&Object.hasOwn(c,k)){c[k]++;n++;}}
  return Object.fromEntries(keys.map(k=>[k,c[k]/n]));
}
function add(m:Measure,dist:Distribution,actual:string){
  const best=Object.entries(dist).sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]))[0][0];
  m.n++;m.correct+=Number(best===actual);
  m.brier+=Object.entries(dist).reduce((sum,[k,p])=>sum+(p-Number(k===actual))**2,0)/2;
  m.logLoss-=Math.log(Math.max(1e-12,dist[actual]??0));
}
function compare(metrics:Record<string,Pair>,key:string,model:Distribution,history:Game[],actual:string|null,label:(g:Game)=>string|null){
  if(actual===null)return;
  const pair=metrics[key]??={model:empty(),baseline:empty()};
  add(pair.model,model,actual);add(pair.baseline,empirical(history,Object.keys(model),label),actual);
}
const yesno=(p:number)=>({yes:p,no:1-p});
const bt=(g:Game)=>g.h>0&&g.a>0?"yes":"no";
const combo=(g:Game)=>g.h>0&&g.a>0&&g.h+g.a>2.5?"yes":"no";
const wb=(g:Game)=>g.h>0&&g.a>0&&g.h!==g.a?outcome(g.h,g.a):"no";
const cs=(g:Game)=>g.h<=6&&g.a<=6?g.h+"-"+g.a:"other";
const htft=(g:Game)=>g.hh===null||g.ha===null?null:outcome(g.hh,g.ha)+"/"+outcome(g.h,g.a);
function measureGame(metrics:Record<string,Pair>,g:Game,history:Game[],fitResult:GoalModelFit){
  const p=goalModel1X2(fitResult),r=outcome(g.h,g.a);
  compare(metrics,"1x2",{"1":p.pHome,X:p.pDraw,"2":p.pAway},history,r,m=>outcome(m.h,m.a));
  if(r!=="X")compare(metrics,"dnb",{"1":p.pHome/(p.pHome+p.pAway),"2":p.pAway/(p.pHome+p.pAway)},history,r,m=>m.h===m.a?null:outcome(m.h,m.a));
  for(const line of [1.5,2.5,3.5]){
    const label=(m:Game)=>m.h+m.a>line?"over":"under",o=goalModelOverUnder(fitResult,line);
    compare(metrics,"ou"+(line*10),{over:o.pOver,under:o.pUnder},history,label(g),label);
  }
  compare(metrics,"btts",yesno(goalModelBtts(fitResult).pYes),history,bt(g),bt);
  const win=goalModelWinBtts(fitResult);
  compare(metrics,"win_btts_outcome",{"1":win.home,"2":win.away,no:1-win.home-win.away},history,wb(g),wb);
  compare(metrics,"bet_builder",yesno(goalModelBttsOver25(fitResult)),history,combo(g),combo);
  const probs=Object.fromEntries(goalModelCorrectScore(fitResult,6));
  probs.other=Math.max(0,1-Object.values(probs).reduce((s,p)=>s+p,0));
  compare(metrics,"correct_score_bucket",probs,history,cs(g),cs);
  if(htft(g)!==null&&history.filter(m=>htft(m)!==null).length>=40){
    compare(metrics,"htft",Object.fromEntries(goalModelHtFt(fitResult)),history,htft(g),htft);
  }
}
function merge(target:Record<string,Pair>,source:Record<string,Pair>){
  for(const [k,p] of Object.entries(source)){const t=target[k]??={model:empty(),baseline:empty()};for(const id of ["model","baseline"] as const)for(const m of ["n","correct","brier","logLoss"] as const)t[id][m]+=p[id][m];}
}
function report(metrics:Record<string,Pair>){
  return Object.fromEntries(Object.entries(metrics).map(([k,p])=>[k,Object.fromEntries((["model","baseline"] as const).map(id=>{const m=p[id];return [id,{n:m.n,accuracy:m.n?m.correct/m.n:null,brier:m.n?m.brier/m.n:null,logLoss:m.n?m.logLoss/m.n:null}];}))]));
}
export function archiveBenchmark(inputs:ArchiveInput[],start="2024-07-01",end="2025-07-01"){
  if(!dateValid(start)||!dateValid(end)||start>=end)throw Error("Invalid date range");
  const aggregate:Record<string,Pair>={},leagues=[];
  for(const input of inputs){
    const {games,rows,invalid,duplicates,conflicts}=readArchive(input.data);
    const metrics:Record<string,Pair>={};let tested=0,warmup=0;
    for(const g of games){
      if(g.date<start||g.date>=end)continue;
      // Strict calendar ordering: never use same-date matches.
      const prior=games.filter(m=>m.date<g.date);
      const home=prior.filter(m=>m.home===g.home).slice(-12),away=prior.filter(m=>m.away===g.away).slice(-12);
      if(prior.length<40||home.length<4||away.length<4){warmup++;continue;}
      measureGame(metrics,g,prior,fit(prior,home,away));tested++;
    }
    merge(aggregate,metrics);
    leagues.push({code:input.code,name:obj(input.data).name,rows,valid:games.length,invalid,duplicates,conflicts,warmup,tested,metrics:report(metrics)});
  }
  return {method:"walk-forward-venue-poisson-v1",start,endExclusive:end,dixonColesRho:ENGINE_CONFIG.DC_RHO,leagues,metrics:report(aggregate),tested:leagues.reduce((s,l)=>s+l.tested,0)};
}
