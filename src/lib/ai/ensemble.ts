/** Exact-match model votes; missing reviews never count as agreement. */
export const VOTE_MARKETS: Record<string, readonly string[]> = {
  "1x2":["1","X","2"], double_chance:["1X","X2","12"], ou15:["over","under"],
  ou25:["over","under"],ou35:["over","under"],btts:["yes","no"],
};
export type Vote = {market:string;selection:string};
export type Review={model:string;generatedAt:string;picks:Vote[]};
export type VotesByModel=Record<string,Review>;
export function localModels(env:Record<string,string|undefined>=process.env): string[] {
  return [...new Set((env.ENSEMBLE_OLLAMA_MODELS??"").split(",").map(s=>s.trim()).filter(s=>/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,80}$/.test(s)&&!/cloud/i.test(s)))].slice(0,3);
}
export function modelIds(env:Record<string,string|undefined>=process.env):string[] {
  const gemini=env.ENABLE_FREE_GEMINI==="1"&&env.GEMINI_MODEL?.trim()?["gemini:"+env.GEMINI_MODEL.trim()]:[];
  return [...gemini,...localModels(env).map(m=>"ollama:"+m)];
}
export function validVotes(value:unknown):Vote[] {
  if(!Array.isArray(value))return [];
  const accepted=new Map<string,Vote>(),conflicts=new Set<string>();
  for(const entry of value) {
    if(!entry||typeof entry!=="object")continue;
    const {market,selection}=entry;
    if(typeof market!=="string"||typeof selection!=="string"||!Object.hasOwn(VOTE_MARKETS,market)||!VOTE_MARKETS[market].includes(selection))continue;
    if(accepted.has(market)&&accepted.get(market)?.selection!==selection)conflicts.add(market);
    accepted.set(market,{market,selection});
  }
  return [...accepted.values()].filter(p=>!conflicts.has(p.market));
}
export function validReview(value:unknown,model:string,kickoff:Date|string,now=new Date()):Review|null {
  if(!value||typeof value!=="object")return null;
  const r=value as Partial<Review>;
  const t=Date.parse(r.generatedAt??"");
  if(r.model!==model||!Number.isFinite(t)||t>=+new Date(kickoff)||t>+now)return null;
  const picks=validVotes(r.picks);
  return {model,generatedAt:r.generatedAt!,picks};
}
export function voteFor(p:Vote,r?:Review):"agree"|"disagree"|"missing" {
  const v=r?.picks.find(x=>x.market===p.market);
  return !v?"missing":v.selection===p.selection?"agree":"disagree";
}
export function unanimous(p:Vote,models:string[],reviews:VotesByModel):boolean {
  return models.length>=2&&models.every(m=>voteFor(p,reviews[m])==="agree");
}
