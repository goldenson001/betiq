import {db} from "@/lib/db";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {geminiConfigured,GeminiError} from "./gemini";
import {analyzeBatch,AI_KEY_PREFIX} from "./match-analysis";
import {brusselsDateString} from "@/lib/time/brussels";
import {freezeCompetitionForDate} from "./competition-store";

import {GEMINI_ATTEMPT_KEY,GEMINI_RETRY_INTERVAL_MS,dailyGeminiBudgetKey,geminiAttemptAllowed} from "./gemini-retry-policy";
/** Atomic, cross-deployment claim. Do not retry provider immediately on 503 or 429. */
async function claimAttempt(now:Date){
 const key=GEMINI_ATTEMPT_KEY;
 try{await db.modelState.create({data:{key,value:+now,notes:"attempt"}});return true;}
 catch(e){if((e as {code?:string}).code!=="P2002")throw e;}
 const updated=await db.modelState.updateMany({where:{key,value:{lte:+now-GEMINI_RETRY_INTERVAL_MS}},data:{value:+now,notes:"attempt"}});
 return updated.count===1;
}
/** Bounded first-write preview reviews; absence/error is recorded, never a fake vote. */
export async function refreshPreviewGemini(day:string){
 if(!previewSyncAllowed()||!geminiConfigured())return {status:"not-configured",generated:0};
 const key="previewGeminiRefresh:v1:"+day;
 const report=async(status:string,generated:number,code:number|null=null,reason:string|null=null)=>{
  const data={value:Date.now(),notes:JSON.stringify({date:day,status,generated,code,reason,at:new Date().toISOString()})};
  await db.modelState.upsert({where:{key},create:{key,...data},update:data});
  return {status,generated,code,reason};
 };
 try{
  const fixtures=await db.match.findMany({where:{matchDate:day,status:"scheduled",kickoffUtc:{gt:new Date()},OR:[{homeForm:{not:null}},{h2hJson:{not:null}},{oddsJson:{not:null}}]},select:{id:true},orderBy:{kickoffUtc:"asc"},take:100});
  const cached=new Set((await db.modelState.findMany({where:{key:{in:fixtures.map(m=>AI_KEY_PREFIX+m.id)}},select:{key:true}})).map(r=>r.key));
  const pending=fixtures.filter(m=>!cached.has(AI_KEY_PREFIX+m.id)).slice(0,3);
  if(!pending.length)return await report("no-pending",0);
  const now=new Date();
  const budget=await db.modelState.findUnique({where:{key:dailyGeminiBudgetKey(now)},select:{value:true}});
  // Do not overwrite the actual provider error with local quota/cooldown skips.
  if(!geminiAttemptAllowed(+now,budget?.value??0,null))return {status:"budget-exhausted",generated:0};
  if(!await claimAttempt(now))return {status:"cooldown",generated:0};
  const output=await analyzeBatch(pending.map(m=>m.id));
  return await report(output.generated.length?"stored":"no-valid-output",output.generated.length);
 }catch(e){
  if(e instanceof GeminiError&&e.kind==="budget")return {status:"budget-unavailable",generated:0};
  return await report("unavailable",0,e instanceof GeminiError?e.status??null:null,e instanceof GeminiError?e.kind:"analysis");
 }
 finally{try{await freezeCompetitionForDate(day,"gemini");}catch{console.warn("[preview-competition] Gemini snapshot unavailable");}}
}

/** Kick off at most one provider attempt per authenticated worker heartbeat.
 * Today's unfinished queue takes priority; tomorrow is attempted when today has no pending tasks. */
export async function refreshGeminiFromHeartbeat(){
 if(!previewSyncAllowed()||!geminiConfigured())return;
 const now=new Date();
 const [budget,claim]=await Promise.all([
  db.modelState.findUnique({where:{key:dailyGeminiBudgetKey(now)},select:{value:true}}),
  db.modelState.findUnique({where:{key:GEMINI_ATTEMPT_KEY},select:{value:true}})
 ]);
 if(!geminiAttemptAllowed(+now,budget?.value??0,claim?.value??null))return;
 const day=brusselsDateString(now);
 const result=await refreshPreviewGemini(day);
 if(result.status==="no-pending")await refreshPreviewGemini(brusselsDateString(new Date(+now+86400000)));
}
