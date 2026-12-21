import type { MatchContext } from "../engine";
import type { RawSourcePrediction } from "@/lib/types";
import { normalizeTeam } from "../../scrapers/normalize";
import { isObservedPrice } from "../../odds/provenance";

type Fixture = {id:string;homeTeam:string;awayTeam:string;kickoffUtc:Date;leagueId:string|null};
const object = (v:unknown):Record<string,unknown>|null => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string,unknown> : null;
const score = (v:unknown):v is number => typeof v==="number"&&Number.isInteger(v)&&v>=0;
const prob = (v:unknown):v is number => typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=1;
const form = (v:unknown) => typeof v==="string"&&/^[WDL]{3,5}$/.test(v)?v:null;

/** Only use data embedded in the same captured ESPN payload. No mutable fixture odds,
 * current ratings, learned weights, or post-match data. Equal identity calibration. */
export function replayInput(f:Fixture,payloadJson:string,now:Date) {
 let payload:Record<string,unknown>|null;
 try {payload=object(JSON.parse(payloadJson));} catch {return null;}
 if(!payload)return null;
 const raw=object(payload.raw);
 if(!raw||raw.source!=="espn"||raw.espnStatus!=="pre"||typeof raw.capturedAt!=="string"||
 typeof raw.homeRaw!=="string"||typeof raw.awayRaw!=="string"||normalizeTeam(raw.homeRaw)!==f.homeTeam||normalizeTeam(raw.awayRaw)!==f.awayTeam||
 !["1","X","2"].includes(String(payload["1x2"])))return null;
 const capture=Date.parse(raw.capturedAt);
 if(!Number.isFinite(capture)||capture>=+f.kickoffUtc||capture>+now)return null;
 const probabilities=object(payload.probabilities);
 if(!probabilities||![probabilities.home,probabilities.draw,probabilities.away].every(prob))return null;
 const sum=Number(probabilities.home)+Number(probabilities.draw)+Number(probabilities.away);
 if(sum<0.98||sum>1.02)return null;
 const odds=object(payload.odds);
 const marketOdds:NonNullable<MatchContext["marketOdds"]>={};
 if(raw.observedOddsV2===true && odds){
   for(const keys of [["home","draw","away"],["over25","under25"]] as const){
     if(keys.every(k=>isObservedPrice(odds[k])))for(const k of keys)marketOdds[k]=Number(odds[k]);
   }
 }
 const cleanProbabilities:NonNullable<RawSourcePrediction["probabilities"]>={};
 for(const k of ["home","draw","away","bttsYes","over25","under25","over15","over35"] as const){
   if(prob(probabilities[k]))cleanProbabilities[k]=probabilities[k];
 }
 const prediction:RawSourcePrediction={
   raw:{}, "1x2":payload["1x2"] as "1"|"X"|"2", probabilities:cleanProbabilities,
   odds:Object.fromEntries(Object.entries(marketOdds).filter(([,v])=>isObservedPrice(v))),
 };
 for(const k of ["htft","correctScore","asianHandicap","cornersOu","cardsOu"] as const){
   if(typeof payload[k]==="string" && payload[k].length<=120)prediction[k]=payload[k];
 }
 for(const k of ["ou15","ou25","ou35"] as const){
   if(payload[k]==="over"||payload[k]==="under")prediction[k]=payload[k];
 }
 if(payload.btts==="yes"||payload.btts==="no")prediction.btts=payload.btts;
 const meetings=object(raw.h2h)?.lastMatches;
 const seen=new Set<string>();
 const valid: {date:string;homeTeam:string;awayTeam:string;homeScore:number;awayScore:number;result:"home"|"away"|"draw"}[]=[];
 if(Array.isArray(meetings))for(const item of meetings.slice(0,30)){
   const g=object(item);
   if(!g||typeof g.date!=="string"||typeof g.homeTeam!=="string"||typeof g.awayTeam!=="string"||!score(g.homeScore)||!score(g.awayScore))continue;
   const t=Date.parse(g.date);
   if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)>=new Date(capture).toISOString().slice(0,10))continue;
   const h=normalizeTeam(g.homeTeam),a=normalizeTeam(g.awayTeam);
   const direct=h===f.homeTeam&&a===f.awayTeam,reverse=h===f.awayTeam&&a===f.homeTeam;
   if(!direct&&!reverse)continue;
   const key=new Date(t).toISOString().slice(0,10)+":"+h+":"+a;
   if(seen.has(key))continue;
   seen.add(key);
   const hs=direct?g.homeScore:g.awayScore,as=direct?g.awayScore:g.homeScore;
   valid.push({date:new Date(t).toISOString(),homeTeam:h,awayTeam:a,homeScore:g.homeScore,awayScore:g.awayScore,result:hs>as?"home":hs<as?"away":"draw"});
 }
 valid.sort((a,b)=>b.date.localeCompare(a.date));
 const ctx:MatchContext={matchId:f.id,homeTeam:f.homeTeam,awayTeam:f.awayTeam,leagueId:f.leagueId,
 homeForm:form(raw.homeForm),awayForm:form(raw.awayForm),h2hJson:valid.length?JSON.stringify({lastMatches:valid}):null,
 marketOdds, rawPredictions:[{sourceId:"espn-replay",sourceName:"espn",weight:1,calibrationA:1,calibrationB:0,prediction}]};
 return {ctx,capturedAt:new Date(capture).toISOString(),h2hCount:valid.length,formAvailable:!!ctx.homeForm&&!!ctx.awayForm};
}
