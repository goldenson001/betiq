import {brusselsDateString} from "./time/brussels";
import {retryableClaim} from "./preview-sync-policy";
export const PREVIEW_CRON_DIAGNOSTICS="previewCron:diagnostics:v1";
export const PREVIEW_CRON_DELIVERY="previewCron:lastDelivery:v1";
export type DeliveryStatus={at:string;status:"received"|"unconfirmed"|"http-error"|"timeout"|"network-error"|"pending"|"unavailable";httpStatus:number|null};
export function classifyDelivery(row:{status_code:number|null;timed_out:boolean|null;transport_error:boolean;acknowledged:boolean}|null):DeliveryStatus["status"]{
 if(!row)return "pending";
 if(row.timed_out)return "timeout";
 if(row.transport_error||row.status_code===null)return "network-error";
 return row.status_code>=200&&row.status_code<300?(row.acknowledged?"received":"unconfirmed"):"http-error";
}
export function readDeliveryStatus(notes:string|null|undefined):DeliveryStatus|null{
 if(!notes)return null;
 try{const r=JSON.parse(notes) as DeliveryStatus;
 if(!Number.isFinite(Date.parse(r.at))||!["received","unconfirmed","http-error","timeout","network-error","pending","unavailable"].includes(r.status))return null;
 return {at:r.at,status:r.status,httpStatus:typeof r.httpStatus==="number"&&Number.isInteger(r.httpStatus)&&r.httpStatus>=100&&r.httpStatus<=599?r.httpStatus:null};
 }catch{return null;}
}
export type CronDiagnostics={at:string;jobActive:boolean;history:"unavailable"|"no-runs"|"recorded";lastRunAt:string|null;lastRunStatus:"succeeded"|"failed"|"running"|"other"|null};
/** Never include cron SQL, vault secrets, pg_net response bodies or provider error messages. */
export function readCronDiagnostics(notes:string|null|undefined):CronDiagnostics|null{
 if(!notes)return null;
 try{const r=JSON.parse(notes) as CronDiagnostics;
 if(!Number.isFinite(Date.parse(r.at))||typeof r.jobActive!=="boolean"||!["unavailable","no-runs","recorded"].includes(r.history))return null;
 return {at:r.at,jobActive:r.jobActive,history:r.history,lastRunAt:typeof r.lastRunAt==="string"&&Number.isFinite(Date.parse(r.lastRunAt))?r.lastRunAt:null,lastRunStatus:r.lastRunStatus===null?null:["succeeded","failed","running"].includes(r.lastRunStatus)?r.lastRunStatus:"other"};
 }catch{return null;}
}
/** A deployment can recover today's missed run, but cannot create extra scheduled deliveries.
 * UTC day must match the Brussels day, and the normal claim lease still applies.
 */
export function shouldBuildCatchup(now:Date,claim:{notes:string|null;value:number}|null){
 if(!Number.isFinite(+now)||brusselsDateString(now)!==now.toISOString().slice(0,10))return false;
 const minutes=now.getUTCHours()*60+now.getUTCMinutes();
 if(minutes<3*60+30)return false;
 if(!claim)return true;
 return minutes>=6*60+30&&retryableClaim(claim.notes,claim.value,+now);
}
