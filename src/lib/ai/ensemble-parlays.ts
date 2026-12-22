import {ARCHIVE_MODEL} from "./archive-model";
import {quotedMarket} from "../daily-parlays/quoted-market";
import {unanimous,voteFor,type VotesByModel,type Vote} from "./ensemble";
import type {DPMatch} from "../daily-parlays/builder";
export type Leg=Vote&{matchId:string;match:string;odds:number;book:string|null;engineProbability:number|null;votes:Record<string,"agree"|"disagree"|"missing">};
function eligible(m:DPMatch,now:Date){return m.status==="scheduled"&&+new Date(m.kickoffUtc)>+now;}
const categories=[{key:"mixed",name:"Mixed markets",markets:null},{key:"goals",name:"Goals",markets:["ou15","ou25","ou35"]},{key:"btts-win",name:"BTTS / winners",markets:["btts","1x2"]},{key:"joint",name:"Combined outcomes",markets:["win_btts","bet_builder"]},{key:"htft",name:"HT/FT",markets:["htft"]},{key:"corners",name:"Corners",markets:["corners_ou"]},{key:"cards",name:"Cards",markets:["cards_ou"]}] as const;
function verifiedPrice(p:Vote,m:DPMatch,now:Date){
 if(p.market==="1x2"){const q=quotedMarket(m,["home","draw","away"] as const,false,now);return p.selection==="1"?q?.home:p.selection==="X"?q?.draw:p.selection==="2"?q?.away:null;}
 const markets:Record<string,[string,string]>={ou15:["over15","under15"],ou25:["over25","under25"],ou35:["over35","under35"],btts:["bttsYes","bttsNo"]};
 const keys=markets[p.market];if(!keys)return null;
 const q=quotedMarket(m,keys,false,now);
 return p.selection==="over"||p.selection==="yes"?q?.[keys[0]]:p.selection==="under"||p.selection==="no"?q?.[keys[1]]:null;
}
export function buildModelParlays(matches:DPMatch[],models:string[],byMatch:Record<string,VotesByModel>,now=new Date()) {
  const groups:{id:string;model:string;category:string;name:string;legs:Leg[];combinedOdds:number|null;unpriced:number}[]=[];
  const ai=models.filter(m=>!m.startsWith("stats:")),stats=models.filter(m=>m.startsWith("stats:")&&m!==ARCHIVE_MODEL);
  for(const id of [...models,"consensus",...(stats.length?["stats-consensus"]:[])]){
    const candidates:Leg[]=[];
    const unpricedByMarket:Vote[]=[];
    for(const m of matches.filter(m=>eligible(m,now))){
      const reviews=byMatch[m.id]??{};
      const consensus=id==="consensus"||id==="stats-consensus";
      const picks=consensus?m.predictions.filter(p=>p.coverage!=="stub"&&unanimous(p,id==="consensus"?ai:stats,reviews)):reviews[id]?.picks??[];
      for(const p of picks){
        const engine=m.predictions.find(e=>e.market===p.market&&e.selection===p.selection&&e.coverage!=="stub"&&Number.isFinite(e.probability)&&e.probability>0&&e.probability<=1);
        if(consensus&&!engine)continue;
        const price=verifiedPrice(p,m,now);
        if(!price){unpricedByMarket.push(p);continue;}
        candidates.push({market:p.market,selection:p.selection,matchId:m.id,match:m.homeTeam+" v "+m.awayTeam,odds:price.price,book:price.book,
          engineProbability:engine?.probability??null,votes:Object.fromEntries(models.map(model=>[model,voteFor(p,reviews[model])]))});
      }
    }
    // No implied joint probability: model votes are not calibrated and matches may correlate.
    // Rank by observed price (shortest first), one match per group. No fillers.
    for(const category of categories){
    const allowed=(market:string)=>category.markets===null||(category.markets as readonly string[]).includes(market);
    const distinct=new Map<string,Leg>();
    for(const leg of candidates.filter(l=>allowed(l.market)).sort((a,b)=>a.odds-b.odds||a.matchId.localeCompare(b.matchId)||a.market.localeCompare(b.market)))if(!distinct.has(leg.matchId))distinct.set(leg.matchId,leg);
    const legs=[...distinct.values()].slice(0,3);
    groups.push({id:category.key==="mixed"?id:id+":"+category.key,model:id,category:category.key,name:(id==="consensus"?"External AI consensus":id==="stats-consensus"?"Statistical consensus":id)+" · "+category.name,legs:legs.length>=2?legs:[],combinedOdds:legs.length>=2?Math.round(legs.reduce((p,l)=>p*l.odds,1)*100)/100:null,unpriced:unpricedByMarket.filter(p=>allowed(p.market)).length});
    }
  }
  return groups;
}
