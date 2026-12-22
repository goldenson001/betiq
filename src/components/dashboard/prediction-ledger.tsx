"use client";
import {useQuery} from "@tanstack/react-query";
import type {Capture,Settlement,LearningFit} from "@/lib/learning/prediction-ledger";
type Ledger={fixtures:number;picks:number;graded:number;settled:number;fit:LearningFit|null;comparison:{n:number;rawBrier:number|null;challengerBrier:number|null};entries:{capture:Capture;settlement:Settlement|null}[]};
export function PredictionLedgerPanel({date}:{date:string}){
 const query=useQuery<Ledger>({queryKey:["prediction-ledger",date],queryFn:async()=>{const r=await fetch("/api/prediction-ledger?date="+encodeURIComponent(date),{cache:"no-store"});if(!r.ok)throw Error("Ledger unavailable");return r.json();}});
 const d=query.data;
 return <section className="rounded-lg border p-4 space-y-3">
  <h3 className="font-semibold">Prediction learning ledger</h3>
  <p className="text-sm text-muted-foreground">Original pre-kickoff picks are immutable. The calibration challenger only activates after beating the original on later, unseen results. No historical picks are reconstructed.</p>
  {query.isLoading?<p>Loading ledger…</p>:!d?<p className="text-sm text-muted-foreground">Ledger unavailable on this deployment.</p>:<>
   <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
    <div><strong>{d.fixtures}</strong> fixtures recorded</div><div><strong>{d.picks}</strong> original picks</div><div><strong>{d.settled}</strong> fixtures settled</div><div><strong>{d.graded}</strong> picks graded</div>
   </div>
   <div className="text-sm">{d.fit?d.fit.markets.filter(m=>m.active).length+" / "+d.fit.markets.length+" markets activated after holdout validation":"No training snapshot for this date."}</div>
   {d.fit?.markets.map(m=><div key={m.market} className="text-xs border-t pt-2">{m.market} · {m.active?"Active challenger":"Learning — original retained"} · {m.trainMatches} training matches / {m.holdoutMatches} holdout matches{m.rawBrier!==null&&m.candidateBrier!==null?" · Brier "+m.rawBrier.toFixed(3)+" → "+m.candidateBrier.toFixed(3):""}</div>)}
   {d.comparison.n>0&&<p className="text-xs">Live paired Brier (lower is better): {d.comparison.rawBrier?.toFixed(3)} original / {d.comparison.challengerBrier?.toFixed(3)} challenger, {d.comparison.n} graded picks.</p>}
   {d.entries.length===0?<p className="text-sm text-muted-foreground">No pre-kickoff records captured for this date yet.</p>:d.entries.map(({capture:c,settlement:s})=><details key={c.matchId} className="border-t pt-2 text-sm"><summary className="cursor-pointer">{c.homeTeam} v {c.awayTeam} · {s?s.score:"Awaiting verified result"} · {c.picks.length} picks</summary><p className="text-xs text-muted-foreground">Captured {new Date(c.capturedAt).toLocaleString("en-GB",{timeZone:"Europe/Brussels"})} Brussels</p>{c.picks.map((p,i)=><div key={p.market+":"+p.selection} className="grid grid-cols-2 gap-2 text-xs py-1"><span>{p.market}: {p.selection}</span><span>{Math.round(p.probability*100)}% original{p.challenger!==null?" · "+Math.round(p.challenger*100)+"% challenger":""} · {s?.grades[i]??"pending"}</span></div>)}</details>)}
  </>}
 </section>;
}
