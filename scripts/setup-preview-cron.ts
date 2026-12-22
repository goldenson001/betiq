// The only database affected is the dedicated BetIQ v2 Supabase schema.
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { previewSyncAllowed, tokenDigest, PREVIEW_CRON_HASH, PREVIEW_CRON_STATE, PREVIEW_CRON_NAME, PREVIEW_CRON_EXPRESSION, PREVIEW_CRON_URL } from "@/lib/preview-sync-policy";

import {PREVIEW_CRON_DIAGNOSTICS,type CronDiagnostics} from "@/lib/preview-cron-diagnostics";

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
  const command="SELECT net.http_post(url := '"+PREVIEW_CRON_URL+"', headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = '"+SECRET_NAME+"')), body := '{}'::jsonb, timeout_milliseconds := 120000);";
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

}
