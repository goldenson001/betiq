import {expandedOptions,validVotes,type Teams,type Vote,type VotesByModel} from "./ensemble";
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
export function modelPerformance(matches:ResultMatch[],models:string[],reviews:Record<string,VotesByModel>) {
  return models.map(model=>{
    const total=blank(),markets:Record<string,Count>={};
    for(const m of matches)for(const p of reviews[m.id]?.[model]?.picks??[]){
      const grade=gradeVote(p,m);
      total[grade]++;(markets[p.market]??=blank())[grade]++;
    }
    return {model,...total,accuracy:total.won+total.lost?total.won/(total.won+total.lost):null,markets};
  });
}

type FrozenGroup={id:string;name:string;legs:(Vote&{matchId:string;odds:number})[]};
export function frozenPerformance(snapshots:unknown[],matches:(ResultMatch&{kickoffUtc:Date|string})[]) {
  const matchMap=new Map(matches.map(m=>[m.id,m]));
  const record:Record<string,{name:string;won:number;lost:number;void:number;ungraded:number}>={};
  for(const entry of snapshots){
    if(!entry||typeof entry!=="object")continue;
    const snap=entry as {capturedAt?:string;groups?:FrozenGroup[]};
    const t=Date.parse(snap.capturedAt??"");
    if(!Number.isFinite(t)||!Array.isArray(snap.groups))continue;
    for(const g of snap.groups){
      if(typeof g.id!=="string"||typeof g.name!=="string"||!Array.isArray(g.legs)||g.legs.length<2||g.legs.length>3||new Set(g.legs.map(l=>l.matchId)).size!==g.legs.length)continue;
      const grades=g.legs.map(l=>{
        const m=matchMap.get(l.matchId);
        return m&&t<+new Date(m.kickoffUtc)&&Number.isFinite(l.odds)&&l.odds>1?gradeVote(l,m):"ungraded";
      });
      const grade=grades.includes("ungraded")?"ungraded":grades.includes("lost")?"lost":grades.every(x=>x==="void")?"void":"won";
      const r=record[g.id]??={name:g.name,...blank()};r[grade]++;
    }
  }
  return Object.values(record);
}
