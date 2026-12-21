// The only database affected is the dedicated BetIQ v2 Supabase schema.
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { previewSyncAllowed, tokenDigest, PREVIEW_CRON_HASH, PREVIEW_CRON_STATE, PREVIEW_CRON_NAME, PREVIEW_CRON_EXPRESSION, PREVIEW_CRON_URL } from "@/lib/preview-sync-policy";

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
  await db.$queryRaw`SELECT cron.schedule(${PREVIEW_CRON_NAME},${PREVIEW_CRON_EXPRESSION},${command})`;
  const jobs=await db.$queryRaw<{active:boolean,schedule:string}[]>`SELECT active,schedule FROM cron.job WHERE jobname=${PREVIEW_CRON_NAME}`;
  if(!jobs.some(j=>j.active&&j.schedule===PREVIEW_CRON_EXPRESSION)) throw new Error("Preview schedule not verified");
  await db.modelState.upsert({where:{key:PREVIEW_CRON_STATE},create:{key:PREVIEW_CRON_STATE,value:Date.now(),notes:"scheduled"},update:{value:Date.now(),notes:"scheduled"}});
  console.log("[preview-cron] Verified active job at 03:15 UTC, with a restricted retry at 06:15 UTC.");
}
