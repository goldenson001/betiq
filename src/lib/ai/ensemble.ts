import {configuredCloudProviders,cloudId} from "./cloud-provider-policy";
/** Exact-match model votes; missing reviews never count as agreement. */
export const VOTE_MARKETS: Record<string, readonly string[]> = {
  "1x2":["1","X","2"], double_chance:["1X","X2","12"], ou15:["over","under"],
  ou25:["over","under"],ou35:["over","under"],btts:["yes","no"],
};
export type Teams={homeTeam:string;awayTeam:string};
export type MarketOptions=Record<string,readonly string[]>;
/** Canonical engine selection strings; no corner-order market without event evidence. */
export function expandedOptions(teams:Teams):MarketOptions {
  const {homeTeam:h,awayTeam:a}=teams;
  return {...VOTE_MARKETS,dnb:[h+" DNB",a+" DNB"],
    asian_handicap:[h+" -0.5",h+" +0.5",a+" -0.5",a+" +0.5"],
    htft:["1","X","2"].flatMap(x=>["1","X","2"].map(y=>x+"/"+y)),
    correct_score:Array.from({length:6},(_,x)=>Array.from({length:6},(_,y)=>x+"-"+y)).flat(),
    win_btts:[h+" win + BTTS",a+" win + BTTS"],
    corners_ou:["over 9.5","under 9.5"],cards_ou:["over 4.5","under 4.5"],
    bet_builder:["btts: yes + ou25: over"],
  };
}
export type Vote = {market:string;selection:string};
export type Review={model:string;generatedAt:string;picks:Vote[]};
export type VotesByModel=Record<string,Review>;
export function localModels(env:Record<string,string|undefined>=process.env): string[] {
  return [...new Set((env.ENSEMBLE_OLLAMA_MODELS??"").split(",").map(s=>s.trim()).filter(s=>/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,80}$/.test(s)&&!/cloud/i.test(s)))].slice(0,3);
}
export function modelIds(env:Record<string,string|undefined>=process.env):string[] {
  const gemini=env.ENABLE_FREE_GEMINI==="1"&&env.GEMINI_MODEL?.trim()?["gemini:"+env.GEMINI_MODEL.trim()]:[];
  return [...gemini,...configuredCloudProviders(env).map(cloudId),...localModels(env).map(m=>"ollama:"+m)];
}
export function validVotes(value:unknown,options:MarketOptions=VOTE_MARKETS):Vote[] {
  if(!Array.isArray(value))return [];
  const accepted=new Map<string,Vote>(),conflicts=new Set<string>();
  for(const entry of value) {
    if(!entry||typeof entry!=="object")continue;
    const {market,selection}=entry;
    if(typeof market!=="string"||typeof selection!=="string"||!Object.hasOwn(options,market)||!options[market].includes(selection))continue;
    if(accepted.has(market)&&accepted.get(market)?.selection!==selection)conflicts.add(market);
    accepted.set(market,{market,selection});
  }
  return [...accepted.values()].filter(p=>!conflicts.has(p.market));
}
export function validReview(value:unknown,model:string,kickoff:Date|string,now=new Date(),teams?:Teams):Review|null {
  if(!value||typeof value!=="object")return null;
  const r=value as Partial<Review>;
  const t=Date.parse(r.generatedAt??""), start=+new Date(kickoff);
  if(!Array.isArray(r.picks)||r.model!==model||!Number.isFinite(t)||!Number.isFinite(start)||!Number.isFinite(+now)||t>=start||t>+now)return null;
  const picks=validVotes(r.picks,teams?expandedOptions(teams):VOTE_MARKETS);
  return {model,generatedAt:r.generatedAt!,picks};
}
export function voteFor(p:Vote,r?:Review):"agree"|"disagree"|"missing" {
  const v=r?.picks.find(x=>x.market===p.market);
  return !v?"missing":v.selection===p.selection?"agree":"disagree";
}
export function unanimous(p:Vote,models:string[],reviews:VotesByModel):boolean {
  return models.length>=2&&models.every(m=>voteFor(p,reviews[m])==="agree");
}
