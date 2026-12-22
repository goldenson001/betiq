import {CLOUD_DAILY_LIMIT,type CloudProvider} from "@/lib/ai/cloud-provider-policy";
import {db} from "@/lib/db";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";

/** Conservative preview-only caps. Requests are reserved before transmission, never refunded. */
export async function reserveFreeRequest(provider:"odds"|"gemini"|CloudProvider,now=new Date()):Promise<boolean>{
 if(!previewSyncAllowed())return false;
 const limit=provider==="odds"?12:provider==="gemini"?4:CLOUD_DAILY_LIMIT;
 const key="previewProviderBudget:v1:"+provider+":"+now.toISOString().slice(0,10);
 try{
  try{await db.modelState.create({data:{key,value:1,notes:"reserved requests (UTC, no secrets)"}});return true;}
  catch(e){if((e as {code?:string}).code!=="P2002")throw e;}
  const result=await db.modelState.updateMany({where:{key,value:{gte:0,lt:limit}},data:{value:{increment:1}}});
  return result.count===1;
 }catch{return false;}
}
