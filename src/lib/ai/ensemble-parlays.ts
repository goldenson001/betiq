import {historyAdjusted,type ParlayFit,type MarketFit} from "./parlay-history";
import {ARCHIVE_MODEL} from "./archive-model";
import {quotedMarket} from "../daily-parlays/quoted-market";
import {unanimous,voteFor,validReview,type VotesByModel,type Vote} from "./ensemble";
import type {DPMatch} from "../daily-parlays/builder";
export type Leg=Vote&{matchId:string;match:string;odds:number;book:string|null;engineProbability:number|null;marketProbability?:number;votes:Record<string,"agree"|"disagree"|"missing">};
function eligible(m:DPMatch,now:Date){return m.status==="scheduled"&&+new Date(m.kickoffUtc)>+now;}
const categories=[{key:"mixed",name:"Mixed markets",markets:null},{key:"goals",name:"Goals",markets:["ou15","ou25","ou35"]},{key:"btts-win",name:"BTTS / winners",markets:["btts","1x2"]},{key:"joint",name:"Combined outcomes",markets:["win_btts","bet_builder"]},{key:"htft",name:"HT/FT",markets:["htft"]},{key:"corners",name:"Corners",markets:["corners_ou"]},{key:"cards",name:"Cards",markets:["cards_ou"]}] as const;
export const COMPETITION_CATEGORIES=["odds-2","odds-5","high-win"] as const;
export const isCompetitionCategory=(category:string)=>(COMPETITION_CATEGORIES as readonly string[]).includes(category);
type Tier=typeof COMPETITION_CATEGORIES[number];
const tierLabel:Record<Tier,string>={"odds-2":"Odds 2+","odds-5":"Odds 5+","high-win":"Higher confidence"};
const product=(legs:Leg[])=>legs.reduce((p,l)=>p*l.odds,1);

const stable=(a:Leg,b:Leg)=>a.odds-b.odds||a.matchId.localeCompare(b.matchId)||a.market.localeCompare(b.market)||a.selection.localeCompare(b.selection);
function verifiedPrice(p:Vote,m:DPMatch,now:Date){
 const markets:Record<string,string[]>={"1x2":["home","draw","away"],ou15:["over15","under15"],ou25:["over25","under25"],ou35:["over35","under35"],btts:["bttsYes","bttsNo"]};
 const keys=markets[p.market];if(!keys)return null;
 const q=quotedMarket(m,keys,false,now);if(!q)return null;
 const idx=p.market==="1x2"?["1","X","2"].indexOf(p.selection):p.selection==="over"||p.selection==="yes"?0:p.selection==="under"||p.selection==="no"?1:-1;
 if(idx<0)return null;
 const price=q[keys[idx]],sum=keys.reduce((s,k)=>s+1/q[k].price,0);
 return {...price,marketProbability:1/price.price/sum};
}
/** Separate model-vote portfolios. No odds or probabilities are fabricated.
 * Price targets use 2–3 distinct matches; a bounded shortlist samples both low
 * odds and odds near the target roots. Higher confidence is two distinct
 * selections each with >=65% margin-normalized market probability. This is
 * an evidence threshold, not a calibrated joint win probability.
 */
export function competitionLegs(candidates:Leg[],tier:Tier,fit?:Record<string,MarketFit>):Leg[]{
 const adjusted=(l:Leg)=>historyAdjusted(l.marketProbability??0,fit?.[l.market]);
 const marketProduct=(legs:Leg[])=>legs.reduce((p,l)=>p*adjusted(l),1);
 const valid=candidates.filter(l=>Number.isFinite(l.odds)&&l.odds>1&&typeof l.marketProbability==="number"&&l.marketProbability>0&&l.marketProbability<=1).sort(stable);
 if(tier==="high-win"){
  const chosen:Leg[]=[];
  for(const l of [...valid].filter(l=>l.marketProbability!>=0.65).sort((a,b)=>adjusted(b)-adjusted(a)||b.marketProbability!-a.marketProbability!||stable(a,b))){
   if(!chosen.some(x=>x.matchId===l.matchId))chosen.push(l);
   if(chosen.length===2)return chosen;
  }
  return [];
 }
 const target=tier==="odds-2"?2:5;
 const near=(v:number)=>[...valid].sort((a,b)=>Math.abs(a.odds-v)-Math.abs(b.odds-v)||stable(a,b)).slice(0,24);
 const pool=[...new Set([...valid.slice(0,24),...valid.slice(-24),...near(Math.sqrt(target)),...near(Math.cbrt(target))])].sort(stable);
 let best:Leg[]=[];let bestPrice=Infinity;
 function consider(legs:Leg[]){
  const p=product(legs);
  if(p<target||(tier==="odds-2"&&Math.round(p*100)/100>=5)||!Number.isFinite(p))return;
  if(p<bestPrice-1e-10||(Math.abs(p-bestPrice)<1e-10&&(marketProduct(legs)>marketProduct(best)+1e-10||(Math.abs(marketProduct(legs)-marketProduct(best))<1e-10&&legs.length<best.length)))){best=legs;bestPrice=p;}
 }
 for(let i=0;i<pool.length;i++)for(let j=i+1;j<pool.length;j++){
  const a=pool[i],b=pool[j];if(a.matchId===b.matchId)continue;
  consider([a,b]);
  for(let k=j+1;k<pool.length;k++){const c=pool[k];if(c.matchId!==a.matchId&&c.matchId!==b.matchId)consider([a,b,c]);}
 }
 return best;
}
export function buildModelParlays(matches:DPMatch[],models:string[],byMatch:Record<string,VotesByModel>,now=new Date(),fit:ParlayFit={}) {
  const groups:{id:string;model:string;category:string;name:string;legs:Leg[];combinedOdds:number|null;unpriced:number}[]=[];
  const ai=models.filter(m=>!m.startsWith("stats:")),stats=models.filter(m=>m.startsWith("stats:")&&m!==ARCHIVE_MODEL);
  const cloud=ai.filter(m=>m.startsWith("openrouter:")||m.startsWith("groq:"));
  for(const id of [...models,"consensus",...(cloud.length>=2?["cloud-consensus"]:[]),...(stats.length?["stats-consensus"]:[])]){
    const candidates:Leg[]=[];
    const unpricedByMarket:Vote[]=[];
    for(const m of matches.filter(m=>eligible(m,now))){
      const reviews:VotesByModel={};
      for(const model of models){const r=validReview(byMatch[m.id]?.[model],model,m.kickoffUtc,now,m);if(r)reviews[model]=r;}
      const consensus=id==="consensus"||id==="stats-consensus"||id==="cloud-consensus";
      const picks=consensus?m.predictions.filter(p=>p.coverage!=="stub"&&unanimous(p,id==="consensus"?ai:id==="cloud-consensus"?cloud:stats,reviews)):reviews[id]?.picks??[];
      for(const p of picks){
        const engine=m.predictions.find(e=>e.market===p.market&&e.selection===p.selection&&e.coverage!=="stub"&&Number.isFinite(e.probability)&&e.probability>0&&e.probability<=1);
        if(consensus&&!engine)continue;
        const price=verifiedPrice(p,m,now);
        if(!price){unpricedByMarket.push(p);continue;}
        candidates.push({market:p.market,selection:p.selection,matchId:m.id,match:m.homeTeam+" v "+m.awayTeam,odds:price.price,book:price.book,
          engineProbability:engine?.probability??null,marketProbability:price.marketProbability,votes:Object.fromEntries(models.map(model=>[model,voteFor(p,reviews[model])]))});
      }
    }
    for(const tier of COMPETITION_CATEGORIES){
      const legs=competitionLegs(candidates,tier,fit[id]);
      groups.push({id:id+":competition:"+tier,model:id,category:tier,name:id+" · "+tierLabel[tier],legs,
        combinedOdds:legs.length>=2?Math.round(product(legs)*100)/100:null,unpriced:unpricedByMarket.length});
    }
    // No implied joint probability: model votes are not calibrated and matches may correlate.
    // Rank by observed price (shortest first), one match per group. No fillers.
    for(const category of categories){
    const allowed=(market:string)=>category.markets===null||(category.markets as readonly string[]).includes(market);
    const distinct=new Map<string,Leg>();
    for(const leg of candidates.filter(l=>allowed(l.market)).sort((a,b)=>a.odds-b.odds||a.matchId.localeCompare(b.matchId)||a.market.localeCompare(b.market)))if(!distinct.has(leg.matchId))distinct.set(leg.matchId,leg);
    const legs=[...distinct.values()].slice(0,3);
    groups.push({id:category.key==="mixed"?id:id+":"+category.key,model:id,category:category.key,name:(id==="consensus"?"External AI consensus":id==="stats-consensus"?"Statistical consensus":id==="cloud-consensus"?"Cloud AI consensus":id)+" · "+category.name,legs:legs.length>=2?legs:[],combinedOdds:legs.length>=2?Math.round(legs.reduce((p,l)=>p*l.odds,1)*100)/100:null,unpriced:unpricedByMarket.filter(p=>allowed(p.market)).length});
    }
  }
  return groups;
}
