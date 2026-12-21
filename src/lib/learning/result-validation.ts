import {gradeVote,type ResultMatch,type Grade} from "../ai/ensemble-performance";
import {forecastAllowed} from "../scrapers/free-data-policy";

/** Provider-side clock and DB insertion must both precede the fixture. */
export function verifiedRawForecast(row:{createdAt:Date;payloadJson:string;source:{name:string}},kickoff:Date,now:Date){
 if(!Number.isFinite(+kickoff)||!Number.isFinite(+now)||!Number.isFinite(+row.createdAt)||+row.createdAt>=+kickoff||+row.createdAt>+now)return false;
 try{
  const p=JSON.parse(row.payloadJson),raw=p?.raw;
  const capture=new Date(raw?.capturedAt??"");
  return Number.isFinite(+capture)&&+capture<=+now&&forecastAllowed(row.source.name,kickoff,capture,raw,["1","X","2"].includes(p["1x2"]));
 }catch{return false;}
}
export function verifiedPredictionGrade(p:{market:string;selection:string;createdAt:Date;coverage?:string|null},m:ResultMatch&{kickoffUtc:Date},now:Date):Grade{
 if(!Number.isFinite(+m.kickoffUtc)||!Number.isFinite(+now)||!Number.isFinite(+p.createdAt)||+p.createdAt>=+m.kickoffUtc||+p.createdAt>+now||p.coverage==="stub")return "ungraded";
 return gradeVote(p,m);
}
/** Legacy bool-only parlay records cannot distinguish void payouts correctly.
 * Do not publish a success/loss without a confirmed grade for every leg. */
export function verifiedParlayGrade(grades:Grade[]):"won"|"lost"|"ungraded"{
 if(!grades.length||grades.some(g=>g==="ungraded"||g==="void"))return "ungraded";
 return grades.every(g=>g==="won")?"won":"lost";
}
