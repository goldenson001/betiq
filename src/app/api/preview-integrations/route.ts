import {NextResponse} from "next/server";
import {db} from "@/lib/db";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {sourceAllowed} from "@/lib/scrapers/free-data-policy";
import {geminiConfigured} from "@/lib/ai/gemini";
import {localModels} from "@/lib/ai/ensemble";
import {workerConfigured} from "@/lib/ai/preview-worker-policy";
import {brusselsDateString} from "@/lib/time/brussels";
export const dynamic="force-dynamic";
const providers=["espn","openfootball","openligadb","football_data","the_odds_api"] as const;
const json=(value:unknown,status=200)=>NextResponse.json(value,{status,headers:{"Cache-Control":"no-store"}});
/** Preview-only diagnostics: no secret values, raw provider messages, match records or credentials. */
export async function GET(){
 if(!previewSyncAllowed())return json({error:"Not found"},404);
 try{
  const day=brusselsDateString();
  const sources=await Promise.all(providers.map(async name=>{
   const row=await db.scrapeLog.findFirst({where:{source:name},orderBy:{startedAt:"desc"},select:{status:true,matchesFound:true,startedAt:true}});
   return {name,configured:sourceAllowed(name),status:row?.status==="success"?"success":row?.status==="failed"?"failed":"never",matchesFound:row?.matchesFound??0,lastAttempt:row?.startedAt??null};
  }));
  const next=brusselsDateString(new Date(Date.now()+86400000));
  const reviewDays=await Promise.all([day,next].map(async date=>{
   const row=await db.modelState.findUnique({where:{key:"previewGeminiRefresh:v1:"+date},select:{notes:true}});
   try{
    const report=JSON.parse(row?.notes??"null");
    if(report?.date===date&&["stored","no-pending","no-valid-output","unavailable"].includes(report.status))
     return {date,status:report.status,generated:Number.isInteger(report.generated)&&report.generated>=0?report.generated:0,httpStatus:Number.isInteger(report.code)&&report.code>=100&&report.code<=599?report.code:null};
   }catch{/* malformed report is unavailable */}
   return {date,status:"never",generated:0,httpStatus:null};
  }));
  const models=localModels(),keyDate=new Date().toISOString().slice(0,10);
  const [geminiReviews,ollamaReviews,oddsBudget,geminiBudget]=await Promise.all([
   db.modelState.count({where:{key:{startsWith:"gemini:match:"}}}),
   db.modelState.count({where:{key:{startsWith:"ensemble:v2:ollama:"}}}),
   db.modelState.findUnique({where:{key:"previewProviderBudget:v1:odds:"+keyDate},select:{value:true}}),
   db.modelState.findUnique({where:{key:"previewProviderBudget:v1:gemini:"+keyDate},select:{value:true}}),
  ]);
  return json({ok:true,date:day,sources,gemini:{configured:geminiConfigured(),reviews:geminiReviews,refresh:reviewDays,dailyReserved:geminiBudget?.value??0,dailyLimit:4},ollama:{configured:workerConfigured(),models,storedReviews:ollamaReviews},odds:{dailyReserved:oddsBudget?.value??0,dailyLimit:12}});
 }catch{return json({ok:false,error:"Integration status unavailable"},503);}
}
