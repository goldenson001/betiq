import { observedEnvelope,isObservedPrice } from "../odds/provenance";

type FixtureOdds={oddsJson:string|null;bestBookOddsJson:string|null;kickoffUtc:Date|string};
type Quote={price:number;book:string};
function beforeKickoff(json:string|null,fixture:FixtureOdds,now:Date){
  const e=observedEnvelope(json);
  if(!e || typeof e.__capturedAt!=="string" || typeof e.__source!=="string" || !e.__source.trim()) return null;
  const t=Date.parse(e.__capturedAt);
  return Number.isFinite(t)&&t<+new Date(fixture.kickoffUtc)&&t<=+now?e:null;
}
export function quotedMarket<K extends string>(fixture:FixtureOdds,keys:readonly K[],bestOnly=false,now=new Date()):Record<K,Quote>|null {
  const best=beforeKickoff(fixture.bestBookOddsJson,fixture,now);
  const single=beforeKickoff(fixture.oddsJson,fixture,now);
  // Never mix different providers or timestamps to complete one market.
  for(const [e,multi] of [[best,true],[single,false]] as const) {
    if(!e || (bestOnly&&!multi)) continue;
    const out={} as Record<K,Quote>;
    let valid=true;
    for(const k of keys){
      const raw=e[k];
      const q=multi&&raw&&typeof raw==="object"&&!Array.isArray(raw)?raw as Record<string,unknown>:null;
      const price=multi?q?.price:raw;
      const book=multi?q?.book:e.__source;
      if(!isObservedPrice(price)||typeof book!=="string"||!book.trim()||(bestOnly&&!/odds-api|best of/i.test(book))){valid=false;break;}
      out[k]={price,book};
    }
    if(!valid)continue;
    const margin=keys.reduce((sum,k)=>sum+1/out[k].price,0);
    if(margin<0.97||margin>1.3)continue;
    return out;
  }
  return null;
}
