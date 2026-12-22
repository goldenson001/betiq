import {expandedOptions,validVotes,validReview,type Teams,type Vote,type VotesByModel} from "./ensemble";
export type ResultMatch=Teams&{id:string;status:string;resultProcessed?:boolean;homeScore:number|null;awayScore:number|null;htHomeScore?:number|null;htAwayScore?:number|null;corners?:number|null;cards?:number|null};
export type Grade="won"|"lost"|"void"|"ungraded";
const count=(n:unknown):n is number=>typeof n==="number"&&Number.isInteger(n)&&n>=0;
const result=(h:number,a:number)=>h>a?"1":h<a?"2":"X";
export function gradeVote(p:Vote,m:ResultMatch):Grade {
  if(m.status!=="finished"||m.resultProcessed!==true||!count(m.homeScore)||!count(m.awayScore)||!validVotes([p],expandedOptions(m)).length)return "ungraded";
  const h=m.homeScore,a=m.awayScore,r=result(h,a),s=p.selection;
  const verdict=(ok:boolean):Grade=>ok?"won":"lost";
  switch(p.market){
    case "1x2":return verdict(s===r);
    case "double_chance":return verdict(s.includes(r));
    case "dnb":return r==="X"?"void":verdict(s===(r==="1"?m.homeTeam:m.awayTeam)+" DNB");
    case "ou15":case "ou25":case "ou35":return verdict((h+a>Number(p.market.slice(2))/10)===(s==="over"));
    case "btts":return verdict((h>0&&a>0)===(s==="yes"));
    case "htft":return count(m.htHomeScore)&&count(m.htAwayScore)&&m.htHomeScore<=h&&m.htAwayScore<=a?verdict(s===result(m.htHomeScore,m.htAwayScore)+"/"+r):"ungraded";
    case "correct_score":return verdict(s===h+"-"+a);
    case "win_btts":return verdict(h>0&&a>0&&(r==="1"&&s===m.homeTeam+" win + BTTS"||r==="2"&&s===m.awayTeam+" win + BTTS"));
    case "bet_builder":return verdict(h>0&&a>0&&h+a>2.5);
    case "asian_handicap":{
      const home=s===m.homeTeam+" -0.5"||s===m.homeTeam+" +0.5";
      const margin=(home?h-a:a-h)+(s.endsWith("+0.5")?0.5:-0.5);
      return verdict(margin>0);
    }
    case "corners_ou":return count(m.corners)?verdict((m.corners>9.5)===(s==="over 9.5")):"ungraded";
    case "cards_ou":return count(m.cards)?verdict((m.cards>4.5)===(s==="over 4.5")):"ungraded";
    default:return "ungraded";
  }
}
type Count={won:number;lost:number;void:number;ungraded:number};
const blank=():Count=>({won:0,lost:0,void:0,ungraded:0});
export function modelPerformance(matches:(ResultMatch&{kickoffUtc:Date|string})[],models:string[],reviews:Record<string,VotesByModel>,now=new Date()) {
  return models.map(model=>{
    const total=blank(),markets:Record<string,Count>={};
    let reviewedMatches=0,gradedMatches=0,abstainedMatches=0;
    for(const m of matches){
      const review=validReview(reviews[m.id]?.[model],model,m.kickoffUtc,now,m);
      if(!review)continue;
      reviewedMatches++;
      if(!review.picks.length)abstainedMatches++;
      let graded=false;
      for(const p of review.picks){
        const grade=gradeVote(p,m);
        total[grade]++;(markets[p.market]??=blank())[grade]++;
        if(grade==="won"||grade==="lost")graded=true;
      }
      if(graded)gradedMatches++;
    }
    return {model,...total,eligibleMatches:matches.length,reviewedMatches,gradedMatches,abstainedMatches,missingReviews:matches.length-reviewedMatches,
      accuracy:total.won+total.lost?total.won/(total.won+total.lost):null,markets};
  });
}

type AuditMatch=ResultMatch&{kickoffUtc:Date|string;matchDate?:string};
type AuditLeg=Vote&{matchId:string;match:string;odds:number;book:string|null;grade:Grade;score:string|null;marketProbability?:number};
export type FrozenAudit={id:string;name:string;model:string|null;date:string|null;capturedAt:string;combinedOdds:number;grade:Grade;integrity:"verified"|"unverified";legs:AuditLeg[]};
const object=(x:unknown):Record<string,unknown>|null=>x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:null;

/** Read the original frozen selections and prices, not today's recomputed groups.
 * Missing, malformed, duplicate or post-kickoff evidence cannot produce a win.
 */
export function frozenAudit(snapshots:unknown[],matches:AuditMatch[],now=new Date()):FrozenAudit[] {
  const matchMap=new Map(matches.map(m=>[m.id,m]));
  const output:FrozenAudit[]=[];
  const seen=new Set<string>();
  for(const entry of [...snapshots].sort((a,b)=>String(object(a)?.capturedAt??"").localeCompare(String(object(b)?.capturedAt??"")))){
    const snap=object(entry);
    if(!snap||typeof snap.capturedAt!=="string"||!Array.isArray(snap.groups))continue;
    const t=Date.parse(snap.capturedAt);
    if(!Number.isFinite(t)||t>+now)continue;
    const date=typeof snap.date==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(snap.date)?snap.date:null;
    for(const entry of snap.groups){
      const g=object(entry);
      if(!g||typeof g.id!=="string"||typeof g.name!=="string"||!Array.isArray(g.legs)||g.legs.length<2||g.legs.length>3)continue;
      const legs:AuditLeg[]=[];
      let integrity=true;
      for(const entry of g.legs){
        const l=object(entry);
        if(!l||typeof l.matchId!=="string"||typeof l.market!=="string"||typeof l.selection!=="string"||typeof l.odds!=="number"||!Number.isFinite(l.odds)||l.odds<=1)break;
        const m=matchMap.get(l.matchId);
        const vote={market:l.market,selection:l.selection};
        const valid=!!m&&t<+new Date(m.kickoffUtc)&&(!date||!m.matchDate||date===m.matchDate)&&validVotes([vote],expandedOptions(m)).length===1;
        if(!valid)integrity=false;
        legs.push({...vote,matchId:l.matchId,match:m?m.homeTeam+" v "+m.awayTeam:"Fixture unavailable",odds:l.odds,
          book:typeof l.book==="string"?l.book:null,marketProbability:typeof l.marketProbability==="number"&&l.marketProbability>0&&l.marketProbability<=1?l.marketProbability:undefined,grade:valid?gradeVote(vote,m!):"ungraded",
          score:valid&&m?.status==="finished"&&m.resultProcessed===true&&count(m.homeScore)&&count(m.awayScore)?m.homeScore+"-"+m.awayScore:null});
      }
      if(legs.length!==g.legs.length||new Set(legs.map(l=>l.matchId)).size!==legs.length)continue;
      const key=(date??snap.capturedAt)+":"+g.id;
      if(seen.has(key))continue;
      seen.add(key);
      const grades=legs.map(l=>l.grade);
      const grade:Grade=!integrity?"ungraded":grades.includes("lost")?"lost":grades.includes("ungraded")?"ungraded":grades.every(x=>x==="void")?"void":"won";
      output.push({id:g.id,name:g.name,model:typeof g.model==="string"?g.model:null,date,capturedAt:snap.capturedAt,combinedOdds:legs.reduce((p,l)=>p*l.odds,1),grade,integrity:integrity?"verified":"unverified",legs});
    }
  }
  return output;
}
export function frozenPerformance(snapshots:unknown[],matches:AuditMatch[]) {
  const record:Record<string,{id:string;name:string;model:string|null;won:number;lost:number;void:number;ungraded:number}>={};
  for(const g of frozenAudit(snapshots,matches)){
    const r=record[g.id]??={id:g.id,name:g.name,model:g.model,...blank()};r[g.grade]++;
  }
  return Object.values(record);
}
