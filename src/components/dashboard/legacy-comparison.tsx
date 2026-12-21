"use client";
import { useState } from "react";
import type { compareCapturedMatch } from "@/lib/prediction/legacy/replay";
type Comparison=NonNullable<ReturnType<typeof compareCapturedMatch>>;
export function LegacyComparison({id}:{id:string}){
 const [result,setResult]=useState<Comparison|null>(null);
 const [status,setStatus]=useState<"idle"|"loading"|"available"|"unavailable"|"error">("idle");
 async function load(){
   setStatus("loading");
   try{
     const r=await fetch("/api/matches/legacy?matchId="+encodeURIComponent(id));
     if(!r.ok)throw Error("Unavailable");
     const data=await r.json();
     if(data.status==="available"){setResult(data);setStatus("available");}
     else setStatus("unavailable");
   }catch{setStatus("error");}
 }
 const show=(p:Comparison["rows"][number]["legacy"])=>p?p.selection+" · "+(p.probability*100).toFixed(1)+"%":"N/A";
 return <section className="border-t pt-3 space-y-2">
   <h4 className="text-xs font-semibold">Original engine comparison</h4>
   <p className="text-xs text-muted-foreground">Replay both engines using the same captured ESPN input and neutral source weights. These are comparison estimates, not the original website's saved predictions or verified bookmaker odds.</p>
   {status==="idle"||status==="error"?<button type="button" className="rounded border px-3 py-1.5 text-xs hover:bg-muted" onClick={load}>{status==="error"?"Retry comparison":"Compare legacy and 2.0"}</button>:null}
   {status==="loading"&&<p className="text-xs text-muted-foreground">Running comparison…</p>}
   {status==="unavailable"&&<p className="text-xs text-muted-foreground">No verified pre-kickoff snapshot available.</p>}
   {result&&status==="available"&&<>
    <p className="text-xs text-muted-foreground">Captured {new Date(result.capturedAt).toLocaleString()} · H2H {result.h2hCount} · Form {result.formAvailable?"available":"limited"}. Saved predictions are unchanged.</p>
    <div className="overflow-x-auto"><table className="w-full text-xs text-left"><thead><tr className="border-b"><th className="p-1">Market</th><th className="p-1">Legacy</th><th className="p-1">2.0 replay</th></tr></thead><tbody>
      {result.rows.map(row=><tr key={row.market} className="border-b border-border/40"><td className="p-1">{row.market.replaceAll("_"," ")}</td><td className="p-1">{show(row.legacy)}</td><td className="p-1">{show(row.rebuilt)}{row.agreement===false&&<span className="block text-muted-foreground">Differs</span>}</td></tr>)}
    </tbody></table></div>
   </>}
 </section>;
}
