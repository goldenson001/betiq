import type {FrozenAudit,Grade} from "./ensemble-performance";
export type ParlayCount={won:number;lost:number;void:number;ungraded:number};
export type GroupRecord=ParlayCount&{id:string;name:string;model:string|null};
export type MarketFit={n:number;bias:number};
export type ParlayFit=Record<string,Record<string,MarketFit>>;
export const emptyCount=():ParlayCount=>({won:0,lost:0,void:0,ungraded:0});
export const auditKey=(g:FrozenAudit)=>String(g.date)+":"+g.id;
export function countLegs(legs:{grade:Grade}[]){const c=emptyCount();for(const l of legs)c[l.grade]++;return c;}
/** Earliest frozen group per day, no duplicate votes when one leg appears in several tiers.
 * Use only terminal, verified pre-match evidence; market residual shrunk toward zero.
 */
export function summarizeParlayHistory(groups:FrozenAudit[]){
 const records=new Map<string,GroupRecord>(),seenGroups=new Set<string>(),seenLegs=new Set<string>(),samples=new Map<string,{model:string;market:string;n:number;residual:number}>();
 let total=0;
 for(const g of [...groups].sort((a,b)=>a.capturedAt.localeCompare(b.capturedAt))){
  const key=auditKey(g);if(!g.date||seenGroups.has(key))continue;seenGroups.add(key);total++;
  const r=records.get(g.id)??{id:g.id,name:g.name,model:g.model,...emptyCount()};
  r[g.integrity==="verified"?g.grade:"ungraded"]++;records.set(g.id,r);
  if(g.integrity!=="verified"||!g.model)continue;
  for(const l of g.legs){
   const p=l.marketProbability;
   if((l.grade!=="won"&&l.grade!=="lost")||typeof p!=="number"||!Number.isFinite(p)||p<=0||p>=1)continue;
   const unique=JSON.stringify([g.model,l.matchId,l.market,l.selection]);if(seenLegs.has(unique))continue;seenLegs.add(unique);
   const id=JSON.stringify([g.model,l.market]),s=samples.get(id)??{model:g.model,market:l.market,n:0,residual:0};
   s.n++;s.residual+=Number(l.grade==="won")-p;samples.set(id,s);
  }
 }
 const fit:ParlayFit={};for(const s of samples.values()){
  if(!Object.prototype.hasOwnProperty.call(fit,s.model))Object.defineProperty(fit,s.model,{value:{},writable:true,enumerable:true,configurable:true});
  Object.defineProperty(fit[s.model],s.market,{value:{n:s.n,bias:s.n<20?0:Math.max(-0.05,Math.min(0.05,s.residual/(s.n+30)))},enumerable:true,writable:true,configurable:true});
 }
 return {total,records:[...records.values()],fit,uniqueGradedLegs:seenLegs.size,activeMarkets:[...samples.values()].filter(s=>s.n>=20).length};
}
export function historyAdjusted(probability:number,fit:MarketFit|undefined){
 return fit&&Number.isInteger(fit.n)&&fit.n>=20&&Number.isFinite(fit.bias)?Math.max(0,Math.min(1,probability+Math.max(-0.05,Math.min(0.05,fit.bias)))):probability;
}
