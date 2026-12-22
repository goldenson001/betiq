import {createHash} from "node:crypto";
import {candidateToken,tokenMatches,previewSyncAllowed} from "../preview-sync-policy";
import {localModels,validVotes,type MarketOptions} from "./ensemble";
import {brusselsDateString} from "../time/brussels";
export const WORKER_HEARTBEAT_KEY="previewOllamaWorker:v1:heartbeat";
export const WORKER_HASH_ENV="BETIQ_PREVIEW_WORKER_TOKEN_HASH";
export function workerConfigured(env:Record<string,string|undefined>=process.env){
 return previewSyncAllowed(env)&&env.ENABLE_PREVIEW_OLLAMA_WORKER==="1"&&/^[0-9a-f]{64}$/.test(env[WORKER_HASH_ENV]??"")&&localModels(env).length>0;
}
export function workerAuthorized(header:string|null,env:Record<string,string|undefined>=process.env){
 const token=candidateToken(header);
 return workerConfigured(env)&&!!token&&tokenMatches(token,env[WORKER_HASH_ENV]);
}
export function workerDateAllowed(date:string,now:Date){
 const today=brusselsDateString(now);
 const tomorrow=new Date(today+"T12:00:00Z");tomorrow.setUTCDate(tomorrow.getUTCDate()+1);
 return date===today||date===tomorrow.toISOString().slice(0,10);
}
export function evidenceDigest(value:unknown){
 return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export function workerVotes(value:unknown,options:MarketOptions){
 if(!Array.isArray(value)||value.length>Object.keys(options).length)return null;
 const picks=validVotes(value,options);
 // Reject any unrecognized or duplicate choice rather than partially accepting.
 return picks.length===value.length?picks:null;
}
export function matchIdAllowed(value:unknown):value is string {
 return typeof value==="string"&&/^[A-Za-z0-9_-]{1,100}$/.test(value);
}

export function heartbeatModels(value:unknown,configured:string[]){
 if(!Array.isArray(value)||value.length>configured.length||value.some(m=>typeof m!=="string"||!configured.includes(m))||new Set(value).size!==value.length)return null;
 return value as string[];
}
export function readWorkerHeartbeat(row:{value:number;notes:string|null}|null,configured:string[]){
 if(!row||!Number.isFinite(row.value)||row.value<=0||row.value>Date.now())return null;
 try{const models=heartbeatModels(JSON.parse(row.notes??"null"),configured);return models?{at:new Date(row.value).toISOString(),models}:null;}catch{return null;}
}
