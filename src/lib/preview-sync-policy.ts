import { createHash, timingSafeEqual } from "node:crypto";
import { previewDatabaseUrl } from "../../scripts/preview-database.mjs";

export const PREVIEW_CRON_HASH = "previewCron:tokenHash";
export const PREVIEW_CRON_STATE = "previewCron:configuration";
export const PREVIEW_CRON_LAST = "previewCron:lastRun";
export const PREVIEW_CRON_NAME = "betiq-v2-daily-refresh";
export const PREVIEW_CRON_EXPRESSION = "15 3,6 * * *";
export const PREVIEW_CRON_URL = "https://betiq-v2.vercel.app/api/preview-sync";

export function previewSyncAllowed(env: Record<string, string | undefined> = process.env) {
  if (env.VERCEL_ENV !== "preview" || env.VERCEL_GIT_COMMIT_REF !== "betiq-v2") return false;
  const url = previewDatabaseUrl(env);
  return !!url && new URL(url).searchParams.get("schema") === "betiq";
}
export function tokenDigest(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
export function candidateToken(header: string | null): string | null {
  return /^Bearer ([0-9a-f]{64})$/.exec(header || "")?.[1] ?? null;
}
export function tokenMatches(token: string, stored: string | null | undefined): boolean {
  if (!/^[0-9a-f]{64}$/.test(token) || !stored || !/^[0-9a-f]{64}$/.test(stored)) return false;
  return timingSafeEqual(Buffer.from(tokenDigest(token), "hex"), Buffer.from(stored, "hex"));
}

/** A second scheduled delivery is a retry only after a failed/stale first claim.
 * One in-flight claim per day, at most two attempts; completed days never rerun.
 */
export const PREVIEW_RETRY_DELAY_MS=10*60*1000;
export function retryableClaim(notes:string|null,value:number,now:number) {
  return (notes==="failed"||notes==="running")&&Number.isFinite(value)&&Number.isFinite(now)&&value>0&&now-value>=PREVIEW_RETRY_DELAY_MS;
}
