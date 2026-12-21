import { observedEnvelope, isObservedPrice } from "../odds/provenance";
import { americanToDecimal } from "./espn-prices";
import { normalizeTeam } from "./normalize";

type Fixture = { homeTeam:string; awayTeam:string; status:string; kickoffUtc:Date; oddsJson:string|null };
const object = (v:unknown): Record<string,unknown>|null => v && typeof v==="object" && !Array.isArray(v) ? v as Record<string,unknown> : null;

/** Recover only original, pre-kickoff quotes from the same captured ESPN snapshot.
 * This never changes the raw prediction, opening odds, or any prediction selection.
 */
export function recoverEspnMoneyline(match:Fixture,payloadJson:string,now:Date):string|null {
  if(match.status!=="scheduled" || !(+match.kickoffUtc>+now)) return null;
  let payload:Record<string,unknown>|null;
  try { payload=object(JSON.parse(payloadJson)); } catch { return null; }
  const raw=object(payload?.raw);
  if(!raw || raw.source!=="espn" || raw.espnStatus!=="pre" ||
    typeof raw.eventId!=="string" || !raw.eventId || typeof raw.homeRaw!=="string" || typeof raw.awayRaw!=="string" ||
    normalizeTeam(raw.homeRaw)!==match.homeTeam || normalizeTeam(raw.awayRaw)!==match.awayTeam ||
    typeof raw.capturedAt!=="string") return null;
  const capture=Date.parse(raw.capturedAt);
  if(!Number.isFinite(capture) || capture>+now || capture>=+match.kickoffUtc) return null;
  const quotes=object(raw.espnOdds);
  if(!quotes || typeof quotes.provider!=="string" || !quotes.provider.trim()) return null;
  const home=americanToDecimal(quotes.homeMl), draw=americanToDecimal(quotes.drawMl), away=americanToDecimal(quotes.awayMl);
  if(!isObservedPrice(home)||!isObservedPrice(draw)||!isObservedPrice(away)) return null;
  const overround=1/home+1/draw+1/away;
  if(overround<0.97||overround>1.3) return null;
  const previous=observedEnvelope(match.oddsJson);
  if(match.oddsJson!==null && (!previous||previous.__source!=="espn"||previous.__capturedAt!==raw.capturedAt)) return null;
  // Do not replace an existing complete price set, even if it differs.
  if(previous && ["home","draw","away"].some(k=>previous[k]!==undefined)) return null;
  return JSON.stringify({...previous,home,draw,away,__observedOddsV2:true,__source:"espn",__capturedAt:raw.capturedAt});
}
