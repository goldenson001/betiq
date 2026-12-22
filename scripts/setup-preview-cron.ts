// The only database affected is the dedicated BetIQ v2 Supabase schema.
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { previewSyncAllowed, tokenDigest, PREVIEW_CRON_HASH, PREVIEW_CRON_STATE, PREVIEW_CRON_NAME, PREVIEW_CRON_EXPRESSION, PREVIEW_CRON_URL } from "@/lib/preview-sync-policy";

import {brusselsDateString} from "@/lib/time/brussels";
import {PREVIEW_CRON_DIAGNOSTICS,PREVIEW_CRON_DELIVERY,classifyDelivery,type DeliveryStatus,type CronDiagnostics} from "@/lib/preview-cron-diagnostics";

const SECRET_NAME = "betiq-v2-preview-cron";
export async function setupPreviewCron() {
  if (!previewSyncAllowed() || process.env.BETIQ_PREVIEW_INIT_SCHEMA !== "1") throw new Error("Preview scheduler refused");
  await db.$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog");
  await db.$executeRawUnsafe("CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions");
  // Supabase preinstalls Vault. Never store the raw token in application tables or cron command.
  const secrets=await db.$queryRaw<{decrypted_secret:string}[]>`SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name=${SECRET_NAME}`;
  const token=secrets[0]?.decrypted_secret || randomBytes(32).toString("hex");
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error("Unexpected preview scheduler token");
  if (!secrets.length) await db.$queryRaw`SELECT vault.create_secret(${token},${SECRET_NAME},'BetIQ v2 restricted daily refresh token')::text`;
  await db.modelState.upsert({where:{key:PREVIEW_CRON_HASH},create:{key:PREVIEW_CRON_HASH,value:1,notes:tokenDigest(token)},update:{notes:tokenDigest(token)}});
  const command="SELECT net.http_post(url := '"+PREVIEW_CRON_URL+"', headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = '"+SECRET_NAME+"')), body := '{}'::jsonb, timeout_milliseconds := 290000);";
  const configured=await db.$queryRaw<{matches:boolean}[]>`SELECT (active AND schedule=${PREVIEW_CRON_EXPRESSION} AND command=${command}) AS matches FROM cron.job WHERE jobname=${PREVIEW_CRON_NAME}`;
  if(!configured.some(j=>j.matches))await db.$queryRaw`SELECT cron.schedule(${PREVIEW_CRON_NAME},${PREVIEW_CRON_EXPRESSION},${command})`;
  const jobs=await db.$queryRaw<{active:boolean,schedule:string}[]>`SELECT active,schedule FROM cron.job WHERE jobname=${PREVIEW_CRON_NAME}`;
  if(!jobs.some(j=>j.active&&j.schedule===PREVIEW_CRON_EXPRESSION)) throw new Error("Preview schedule not verified");
  await db.modelState.upsert({where:{key:PREVIEW_CRON_STATE},create:{key:PREVIEW_CRON_STATE,value:Date.now(),notes:"scheduled"},update:{value:Date.now(),notes:"scheduled"}});
  let diagnostics:CronDiagnostics={at:new Date().toISOString(),jobActive:true,history:"unavailable",lastRunAt:null,lastRunStatus:null};
  try{
   const history=await db.$queryRaw<{start_time:Date|null;status:string}[]>`SELECT d.start_time,d.status FROM cron.job_run_details d JOIN cron.job j ON j.jobid=d.jobid WHERE j.jobname=${PREVIEW_CRON_NAME} ORDER BY d.start_time DESC NULLS LAST LIMIT 1`;
   const last=history[0];
   diagnostics={...diagnostics,history:last?"recorded":"no-runs",lastRunAt:last?.start_time?.toISOString()??null,lastRunStatus:last?(last.status==="succeeded"||last.status==="failed"||last.status==="running"?last.status:"other"):null};
  }catch{ /* History is optional; do not fail the scheduler if the provider hides it. */ }
  await db.modelState.upsert({where:{key:PREVIEW_CRON_DIAGNOSTICS},create:{key:PREVIEW_CRON_DIAGNOSTICS,value:Date.now(),notes:JSON.stringify(diagnostics)},update:{value:Date.now(),notes:JSON.stringify(diagnostics)}});
  console.log("[preview-cron] Verified active job; safe history state:",diagnostics.history,diagnostics.lastRunStatus);
  // Only test against a completed day: the authenticated runner returns already-claimed
  // without re-ingesting data. This tests the exact delivery path, not a public mutation.
  const day=brusselsDateString();
  const claim=await db.modelState.findUnique({where:{key:"previewCron:day:"+day}});
  if(claim?.notes!=="completed")return;
  const previous=await db.modelState.findUnique({where:{key:PREVIEW_CRON_DELIVERY}});
  if(previous&&Date.now()-previous.value<15*60*1000)return;
  let delivery:DeliveryStatus={at:new Date().toISOString(),status:"unavailable",httpStatus:null};
  try{
    const rows=await db.$queryRaw<{request_id:bigint}[]>`SELECT net.http_post(url := ${PREVIEW_CRON_URL}, headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name=${SECRET_NAME})),body := '{}'::jsonb,timeout_milliseconds := 15000) AS request_id`;
    const id=rows[0]?.request_id;
    if(id!==undefined){
      delivery={...delivery,status:"pending"};
      for(let i=0;i<20;i++){
        const responses=await db.$queryRaw<{status_code:number|null;timed_out:boolean|null;transport_error:boolean;acknowledged:boolean}[]>`SELECT status_code,timed_out,(error_msg IS NOT NULL) AS transport_error,COALESCE(content LIKE '%"status":"already-claimed"%' AND content LIKE '%"ok":true%',false) AS acknowledged FROM net._http_response WHERE id=${id} LIMIT 1`;
        const row=responses[0];
        if(row){delivery={...delivery,status:classifyDelivery(row),httpStatus:row.status_code};break;}
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
    }
  }catch{ /* The probe must never fail a deployment or log response bodies. */ }
  await db.modelState.upsert({where:{key:PREVIEW_CRON_DELIVERY},create:{key:PREVIEW_CRON_DELIVERY,value:Date.now(),notes:JSON.stringify(delivery)},update:{value:Date.now(),notes:JSON.stringify(delivery)}});
  console.log("[preview-cron] Authenticated delivery probe:",delivery.status,delivery.httpStatus);

}
