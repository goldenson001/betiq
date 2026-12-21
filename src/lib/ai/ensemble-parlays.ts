import {oddsView} from "../odds/real-odds";
import {unanimous,voteFor,type VotesByModel,type Vote} from "./ensemble";
import type {DPMatch} from "../daily-parlays/builder";
export type Leg=Vote&{matchId:string;match:string;odds:number;book:string|null;engineProbability:number|null;votes:Record<string,"agree"|"disagree"|"missing">};
function eligible(m:DPMatch,now:Date){return m.status==="scheduled"&&+new Date(m.kickoffUtc)>+now;}
const categories=[{key:"mixed",name:"Mixed markets",markets:null},{key:"goals",name:"Goals",markets:["ou15","ou25","ou35"]},{key:"btts-win",name:"BTTS / winners",markets:["btts","1x2"]},{key:"joint",name:"Combined outcomes",markets:["win_btts","bet_builder"]},{key:"htft",name:"HT/FT",markets:["htft"]},{key:"corners",name:"Corners",markets:["corners_ou"]},{key:"cards",name:"Cards",markets:["cards_ou"]}] as const;
export function buildModelParlays(matches:DPMatch[],models:string[],byMatch:Record<string,VotesByModel>,now=new Date()) {
  const groups:{id:string;model:string;category:string;name:string;legs:Leg[];combinedOdds:number|null;unpriced:number}[]=[];
  for(const id of [...models,"consensus"]){
    const candidates:Leg[]=[];
    const unpricedByMarket:Vote[]=[];
    for(const m of matches.filter(m=>eligible(m,now))){
      const reviews=byMatch[m.id]??{};
      const picks=id==="consensus"?m.predictions.filter(p=>p.coverage!=="stub"&&unanimous(p,models,reviews)):reviews[id]?.picks??[];
      for(const p of picks){
        const engine=m.predictions.find(e=>e.market===p.market&&e.selection===p.selection&&e.coverage!=="stub"&&Number.isFinite(e.probability)&&e.probability>0&&e.probability<=1);
        if(id==="consensus"&&!engine)continue;
        const price=oddsView({...p,probability:engine?.probability??0,bookOdds:null,edge:null},m);
        if(price.oddsSource!=="bookmaker"||price.bookOdds===null||price.bookOdds<=1){unpricedByMarket.push(p);continue;}
        candidates.push({market:p.market,selection:p.selection,matchId:m.id,match:m.homeTeam+" v "+m.awayTeam,odds:price.bookOdds,book:price.bestBook,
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
    groups.push({id:category.key==="mixed"?id:id+":"+category.key,model:id,category:category.key,name:(id==="consensus"?"All-model consensus":id)+" · "+category.name,legs:legs.length>=2?legs:[],combinedOdds:legs.length>=2?Math.round(legs.reduce((p,l)=>p*l.odds,1)*100)/100:null,unpriced:unpricedByMarket.filter(p=>allowed(p.market)).length});
    }
  }
  return groups;
}
