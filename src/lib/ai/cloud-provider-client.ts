import {CLOUD_PROVIDERS,cloudRequestBody,cloudResponseModelMatches,parseCloudOutput,type CloudProvider} from "./cloud-provider-policy";
export class CloudReviewError extends Error {
 constructor(public kind:"provider"|"transport"|"output"|"configuration",public status:number|null=null){super(kind);}
}
export async function requestCloudReview(provider:CloudProvider,apiKey:string,prompt:string,fetcher:typeof fetch=fetch){
 if(!apiKey.trim()||prompt.length>12000)throw new CloudReviewError("configuration");
 const config=CLOUD_PROVIDERS[provider];
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),25000);
 try{
  const response=await fetcher(config.url,{method:"POST",redirect:"error",cache:"no-store",signal:controller.signal,
   headers:{"authorization":"Bearer "+apiKey,"content-type":"application/json"},body:JSON.stringify(cloudRequestBody(provider,prompt))});
  if(!response.ok)throw new CloudReviewError("provider",response.status);
  const result=await response.json();
  if(!cloudResponseModelMatches(provider,result?.model))throw new CloudReviewError("output");
  const reviews=parseCloudOutput(result?.choices?.[0]?.message?.content);
  if(!reviews)throw new CloudReviewError("output");
  return reviews;
 }catch(error){if(error instanceof CloudReviewError)throw error;throw new CloudReviewError("transport");}
 finally{clearTimeout(timer);}
}
