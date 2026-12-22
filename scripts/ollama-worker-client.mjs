// Preview-only transport. Secrets are sent only to the fixed BetIQ worker URL.
export const PREVIEW="https://betiq-v2.vercel.app/api/ai/worker";
export const LOCAL="http://127.0.0.1:11434";
export function brusselsDay(now=new Date(),offset=0){
 const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Brussels",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);
 const part=t=>parts.find(p=>p.type===t).value;
 const d=new Date(part("year")+"-"+part("month")+"-"+part("day")+"T12:00:00Z");
 d.setUTCDate(d.getUTCDate()+offset);
 return d.toISOString().slice(0,10);
}
export function localModelNames(response){
 return new Set((response.models??[]).filter(m=>typeof m.name==="string"&&m.size>0&&!/cloud/i.test(m.name)&&!m.remote_model&&!m.remote_host).map(m=>m.name));
}
export function validatePicks(answer,options){
 if(!answer||!Array.isArray(answer.picks))throw Error("Invalid JSON picks");
 const seen=new Set(),picks=[];
 for(const p of answer.picks){
  if(!p||typeof p.market!=="string"||typeof p.selection!=="string"||!Object.hasOwn(options,p.market)||!options[p.market].includes(p.selection)||seen.has(p.market))throw Error("Invalid or conflicting model picks");
  seen.add(p.market);picks.push({market:p.market,selection:p.selection});
 }
 return picks;
}
export function picksSchema(options){
 return {type:"object",additionalProperties:false,required:["picks"],properties:{picks:{type:"array",maxItems:Object.keys(options).length,items:{type:"object",additionalProperties:false,required:["market","selection"],properties:{market:{type:"string",enum:Object.keys(options)},selection:{type:"string",enum:[...new Set(Object.values(options).flat())]}}}}}};
}
export class WorkerHttpError extends Error {
 constructor(message,status){super(message);this.status=status;}
}
export function createWorkerClient({token,bypass,fetcher=fetch}){
 if(!/^[a-f0-9]{64}$/.test(token??""))throw Error("Set BETIQ_PREVIEW_WORKER_TOKEN to the existing 64-character lowercase hex worker token.");
 if(typeof bypass!=="string"||!bypass.trim()||/[\r\n]/.test(bypass))throw Error("Set VERCEL_AUTOMATION_BYPASS_SECRET to your existing Vercel automation secret (not your worker token).");
 async function request(url,options={},timeout=30000){
  let response;
  try{response=await fetcher(url,{...options,redirect:"manual",signal:AbortSignal.timeout(timeout)});}
  catch{throw Error("Connection failed or timed out: "+new URL(url).hostname);}
  const preview=new URL(url).origin===new URL(PREVIEW).origin;
  const type=response.headers.get("content-type")??"";
  if(response.status>=300&&response.status<400&&preview)throw new WorkerHttpError("Vercel login redirect: verify the existing automation secret.",response.status);
  if(!response.ok){
   if(preview&&[401,403].includes(response.status)&&!type.includes("application/json"))throw new WorkerHttpError("Vercel protection rejected the automation credential (HTTP "+response.status+").",response.status);
   if(preview&&response.status===401)throw new WorkerHttpError("BetIQ worker token rejected (HTTP 401). Verify the token/hash pair.",401);
   if(preview&&response.status===404)throw new WorkerHttpError("BetIQ preview worker is not configured (HTTP 404).",404);
   throw new WorkerHttpError("HTTP "+response.status+" from "+new URL(url).hostname,response.status);
  }
  if(!type.includes("application/json"))throw Error("Expected JSON from "+new URL(url).hostname+"; check authentication.");
  return response.json();
 }
 const headers={"content-type":"application/json",authorization:"Bearer "+token,"x-vercel-protection-bypass":bypass};
 return {
  queue:date=>request(PREVIEW+"?date="+encodeURIComponent(date),{headers}),
  submit:(date,data)=>request(PREVIEW,{method:"POST",headers,body:JSON.stringify({date,...data})}),
  tags:()=>request(LOCAL+"/api/tags"),
  chat:(body,timeout)=>request(LOCAL+"/api/chat",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)},timeout)
 };
}
