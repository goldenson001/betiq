/** Conservative parsing for regulation-time football markets. No invented scores. */
export type ScoreStatus="scheduled"|"live"|"finished"|"postponed"|"cancelled";
type Status={state?:string;name?:string;description?:string;detail?:string;shortDetail?:string;completed?:boolean};
const obj=(x:unknown):Record<string,unknown>|null=>x&&typeof x==="object"&&!Array.isArray(x)?x as Record<string,unknown>:null;
export function scoreInteger(v:unknown):number|null{
  const n=typeof v==="number"?v:typeof v==="string"&&/^\d+$/.test(v.trim())?Number(v.trim()):NaN;
  return Number.isSafeInteger(n)&&n>=0?n:null;
}
function periodValue(v:unknown,period:number):number|null {
 const row=obj(v);
 if(!row)return scoreInteger(v);
 if(row.period!==undefined&&scoreInteger(row.period)!==period)return null;
 const n=scoreInteger(row.value??row.displayValue);
 return n;
}
export function parseFootballScore(type:Status|undefined,home:unknown,away:unknown,homePeriods:unknown,awayPeriods:unknown){
 const marker=[type?.name,type?.description,type?.detail,type?.shortDetail].filter(Boolean).join(" ").toLowerCase().replace(/_/g," ");
 const status:ScoreStatus=/postpon/.test(marker)?"postponed":/cancel|abandon|suspend|forfeit|walkover/.test(marker)?"cancelled":
  type?.state==="in"?"live":type?.state==="post"?"finished":"scheduled";
 const empty={status,homeScore:null,awayScore:null,htHomeScore:null,htAwayScore:null};
 if(status!=="live"&&status!=="finished")return empty;
 const h=scoreInteger(home),a=scoreInteger(away);
 if(h===null||a===null)return empty;
 // AET/penalty results are not regulation-time scores. Never grade those
 // from a displayed aggregate; let the next verified regulation feed resolve.
 const beyondRegulation=/extra.?time|after extra|penalt|\bpen\b|shoot.?out|\baet\b|\bft pen\b/.test(marker)||
  (Array.isArray(homePeriods)&&homePeriods.length>2)||(Array.isArray(awayPeriods)&&awayPeriods.length>2);
 if(beyondRegulation)return empty;
 // A finished state with explicit incomplete status is contradictory.
 if(status==="finished"&&type?.completed===false)return empty;
 // First period is half-time only if the period score is actually supplied.
 const hh=Array.isArray(homePeriods)&&homePeriods.length&& (status==="finished"||homePeriods.length>=2)?periodValue(homePeriods[0],1):null;
 const ha=Array.isArray(awayPeriods)&&awayPeriods.length&& (status==="finished"||awayPeriods.length>=2)?periodValue(awayPeriods[0],1):null;
 const validHalf=hh!==null&&ha!==null&&hh<=h&&ha<=a;
 return {status,homeScore:h,awayScore:a,htHomeScore:validHalf?hh:null,htAwayScore:validHalf?ha:null};
}
