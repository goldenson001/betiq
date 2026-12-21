import {shiftCalendarDate,validCalendarDate} from "../sync-coverage";
export const LOOKBACK_DAYS=7;
export const MAX_SETTLEMENT_DATES=2;
export const ELAPSED_GRACE_MS=3*60*60*1000;
export const settlementKey=(date:string)=>"previewCron:settlement:v1:"+date;
export type BacklogDate={date:string;overdue:number;lastAttempt:number|null};
/** Yesterday first, then least recently attempted recent backlog. No unbounded historical fetches. */
export function chooseSettlementDates(rows:BacklogDate[],today:string):string[]{
 const yesterday=shiftCalendarDate(today,-1),oldest=shiftCalendarDate(today,-LOOKBACK_DAYS);
 const unique=new Map<string,BacklogDate>();
 for(const r of rows)if(validCalendarDate(r.date)&&r.date>=oldest&&r.date<=today&&Number.isSafeInteger(r.overdue)&&r.overdue>0&&!unique.has(r.date))unique.set(r.date,r);
 return [...unique.values()].sort((a,b)=>Number(b.date===yesterday)-Number(a.date===yesterday)||(a.lastAttempt??0)-(b.lastAttempt??0)||a.date.localeCompare(b.date)).slice(0,MAX_SETTLEMENT_DATES).map(r=>r.date);
}
export type SettlementReport={date:string;at:string;status:"complete"|"pending"|"failed"|"running";overdue:number;processed:number;predictionsEvaluated:number};
export function readSettlement(notes:string|null|undefined,date:string,now=Date.now()):SettlementReport|null{
 if(!notes)return null;
 try{const r=JSON.parse(notes) as SettlementReport;
 if(r.date!==date||!Number.isFinite(Date.parse(r.at))||!["complete","pending","failed","running"].includes(r.status)||![r.overdue,r.processed,r.predictionsEvaluated].every(n=>Number.isSafeInteger(n)&&n>=0))return null;
 return {date:r.date,at:r.at,status:r.status==="running"&&now-Date.parse(r.at)>10*60*1000?"failed":r.status,overdue:r.overdue,processed:r.processed,predictionsEvaluated:r.predictionsEvaluated};
 }catch{return null;}
}
