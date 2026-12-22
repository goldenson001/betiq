import {db} from "@/lib/db";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {geminiConfigured,GeminiError} from "./gemini";
import {analyzeBatch,AI_KEY_PREFIX} from "./match-analysis";
import {freezeCompetitionForDate} from "./competition-store";

/** Bounded first-write preview reviews; absence/error is recorded, never a fake vote. */
export async function refreshPreviewGemini(day:string){
 if(!previewSyncAllowed()||!geminiConfigured())return {status:"not-configured",generated:0};
 const key="previewGeminiRefresh:v1:"+day;
 const report=async(status:string,generated:number,code:number|null=null)=>{
  const data={value:Date.now(),notes:JSON.stringify({date:day,status,generated,code,at:new Date().toISOString()})};
  await db.modelState.upsert({where:{key},create:{key,...data},update:data});
  return {status,generated,code};
 };
 try{
  const fixtures=await db.match.findMany({where:{matchDate:day,status:"scheduled",kickoffUtc:{gt:new Date()},OR:[{homeForm:{not:null}},{h2hJson:{not:null}},{oddsJson:{not:null}}]},select:{id:true},orderBy:{kickoffUtc:"asc"},take:100});
  const cached=new Set((await db.modelState.findMany({where:{key:{in:fixtures.map(m=>AI_KEY_PREFIX+m.id)}},select:{key:true}})).map(r=>r.key));
  const pending=fixtures.filter(m=>!cached.has(AI_KEY_PREFIX+m.id)).slice(0,3);
  if(!pending.length)return await report("no-pending",0);
  const output=await analyzeBatch(pending.map(m=>m.id));
  return await report(output.generated.length?"stored":"no-valid-output",output.generated.length);
 }catch(e){return await report("unavailable",0,e instanceof GeminiError?e.status??null:null);}
 finally{try{await freezeCompetitionForDate(day,"gemini");}catch{console.warn("[preview-competition] Gemini snapshot unavailable");}}
}
