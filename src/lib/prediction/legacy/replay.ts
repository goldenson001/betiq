import { buildPredictionsForMatch } from "../engine";
import { buildPredictionsForMatch as legacy } from "./engine";
import { replayInput } from "./replay-input";

export const LEGACY_REVISION="465962778ec649553bbe1700ad8c96076cb104ab";
export function compareCapturedMatch(...args:Parameters<typeof replayInput>) {
 const input=replayInput(...args);
 if(!input)return null;
 const old=legacy(structuredClone(input.ctx));
 const next=buildPredictionsForMatch(structuredClone(input.ctx));
 // Legacy could synthesize bookmaker prices or include placeholders. Never expose
 // its prices, edge, top/value labels or stake recommendations as genuine quotes.
 const safe=(p:typeof old[number]|undefined)=>p&&p.coverage!=="stub"&&Number.isFinite(p.probability)&&p.probability>=0&&p.probability<=1?
 {selection:p.selection,probability:p.probability}:null;
 const rows=[...new Set([...old,...next].map(p=>p.market))].map(market=>{
   const legacy=safe(old.find(p=>p.market===market)),rebuilt=safe(next.find(p=>p.market===market));
   return {market,legacy,rebuilt,agreement:legacy&&rebuilt?legacy.selection===rebuilt.selection:null};
 });
 return {revision:LEGACY_REVISION,capturedAt:input.capturedAt,h2hCount:input.h2hCount,formAvailable:input.formAvailable,rows};
}
