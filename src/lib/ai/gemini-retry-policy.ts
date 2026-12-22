export const GEMINI_ATTEMPT_KEY="previewGeminiAttempt:v1:global";
export const GEMINI_RETRY_INTERVAL_MS=60*60*1000;
export const GEMINI_DAILY_LIMIT=4;
export const dailyGeminiBudgetKey=(now:Date)=>"previewProviderBudget:v1:gemini:"+now.toISOString().slice(0,10);
/** Never rely on provider billing for enforcing the project's four-request cap. */
export function geminiAttemptAllowed(now:number,reserved:number,lastAttempt:number|null){
 return Number.isFinite(now)&&Number.isInteger(reserved)&&reserved>=0&&reserved<GEMINI_DAILY_LIMIT&&
  (lastAttempt===null||Number.isFinite(lastAttempt)&&lastAttempt>0&&now-lastAttempt>=GEMINI_RETRY_INTERVAL_MS);
}
