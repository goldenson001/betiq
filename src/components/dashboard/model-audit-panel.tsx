"use client";
import {useState} from "react";
import {useQuery} from "@tanstack/react-query";
import {Card,CardContent,CardHeader,CardTitle} from "@/components/ui/card";
import {marketLabel} from "@/lib/dashboard/format";
type Counts={won:number;lost:number;void:number;ungraded:number};
type Model=Counts&{model:string;accuracy:number|null;eligibleMatches:number;reviewedMatches:number;gradedMatches:number;abstainedMatches:number;missingReviews:number;markets:Record<string,Counts>};
type Audit={from:string;to:string;asOf:string;fixtures:number;processed:number;models:Model[];frozen:(Counts&{id:string;name:string;model:string|null})[];integrity:{snapshotRows:number;parsedSnapshots:number;verified:number;unverified:number}};
const counts=(r:Counts)=>r.won+"W · "+r.lost+"L · "+r.void+" void · "+r.ungraded+" ungraded";
export function ModelAuditPanel(){
 const [days,setDays]=useState("14");
 const q=useQuery<Audit>({queryKey:["model-audit",days],queryFn:async()=>{
  const r=await fetch("/api/model-audit?days="+days);
  const body=await r.json();if(!r.ok)throw new Error(body.error??"Audit unavailable");return body;
 },staleTime:120000,retry:false});
 const a=q.data;
 return <Card><CardHeader className="flex flex-row items-center justify-between gap-2"><CardTitle className="text-base">Recorded prediction audit</CardTitle>
  <select value={days} onChange={e=>setDays(e.target.value)} aria-label="Audit date range" className="border rounded-md bg-background px-2 py-1 text-xs"><option value="7">7 days</option><option value="14">14 days</option><option value="30">30 days</option></select>
 </CardHeader><CardContent className="space-y-3 text-xs">
  <p className="text-muted-foreground">Only stored pre-kickoff votes and frozen combinations. Accuracy excludes void and ungraded picks; votes within a match are related, not independent samples. This is not a historical simulation or a guarantee of future performance.</p>
  {q.isLoading?<p>Loading audit…</p>:q.isError?<p role="alert" className="text-muted-foreground">{(q.error as Error).message}</p>:a&&<>
   <p>{a.from} – {a.to} · {a.fixtures} stored unique fixtures · {a.processed} processed finished results</p>
   <div className="space-y-2">{a.models.map(m=><details key={m.model} className="border rounded-md p-3"><summary className="cursor-pointer font-medium">{m.model} · {m.accuracy===null?"No graded picks":(100*m.accuracy).toFixed(1)+"%"} · {m.won+m.lost} graded picks</summary>
    <div className="mt-2 space-y-1"><div>{counts(m)}</div><div className="text-muted-foreground">{m.reviewedMatches}/{m.eligibleMatches} fixtures reviewed · {m.gradedMatches} with graded picks · {m.abstainedMatches} empty reviews · {m.missingReviews} without a valid review</div>
    {Object.entries(m.markets).map(([market,c])=><div key={market}>{marketLabel(market)}: {counts(c)}</div>)}</div></details>)}</div>
   {!a.models.length&&<p>No configured models.</p>}
   <h4 className="font-semibold">Frozen parlay record</h4>
   <div className="text-muted-foreground">{a.integrity.parsedSnapshots}/{a.integrity.snapshotRows} snapshot records parsed · {a.integrity.verified} structurally verified · {a.integrity.unverified} unverified (not counted as wins). Models shown above are currently configured.</div>
   {a.frozen.length?a.frozen.map(g=><div className="border-b pb-1" key={g.id}>{g.name}: {counts(g)}</div>):<p className="text-muted-foreground">No frozen combinations recorded in this window.</p>}
  </>}
 </CardContent></Card>;
}
