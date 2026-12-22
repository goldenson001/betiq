"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { CheckCircle2, XCircle, Clock, Trophy, Sparkles } from "lucide-react";

type Leg = {
  matchId: string;
  match: string;
  league: string;
  kickoff: string;
  market: string;
  selection: string;
  label: string;
  odds: number;
  winChance: number;
  /** Bookmaker's margin-free probability for this pick. */
  marketProb?: number;
  learned?: boolean;
  /** Gemini parlays only: the engine picks the same outcome for this match. */
  agree?: boolean;
  /** Cross-check against head-to-head, team strength and news. */
  check?: { ok: boolean; summary: string };
  priceSource: "bookmaker" | "from-1x2";
  book: string | null;
  result: "won" | "lost" | "pending";
  score: string | null;
};
type Parlay = {
  id: string;
  name: string;
  description: string;
  legs: Leg[];
  combinedOdds: number;
  winChance: number;
  status: "won" | "lost" | "pending";
};
type ModelVotes = Record<string, Record<string,{picks:{market:string;selection:string}[]}>>;
type FrozenGroup={id:string;name:string;model?:string|null;date:string|null;capturedAt:string;combinedOdds:number;grade:"won"|"lost"|"void"|"ungraded";integrity:"verified"|"unverified";legs:{matchId:string;match:string;market:string;selection:string;odds:number;book:string|null;score:string|null;grade:string}[]};
type GroupCount={id?:string;name:string;model?:string|null;won:number;lost:number;void:number;ungraded:number};
type Ensemble = {lifetimeRecord?:GroupCount[]|null;historyAsOf?:string|null;historyTraining?:{uniqueGradedLegs:number;activeMarkets:number}|null;aiStatus?:{cloud?:{model:string;configured:boolean;status:string;httpStatus:number|null;storedReviews:number;quotaUsed:number;quotaLimit:number;lastAttempt:string|null}[];gemini:{configured:boolean;quotaUsed:number;quotaLimit:number;httpStatus:number|null;reason?:string|null};ollama:{configured:boolean;storedReviews:number;heartbeat?:{at:string;models:string[]}|null}}|null;frozenGroups?:FrozenGroup[];models:string[];byMatch:ModelVotes;frozenRecord?:{id?:string;model?:string|null;name:string;won:number;lost:number;void:number;ungraded:number}[];performance?:{model:string;won:number;lost:number;void:number;ungraded:number;accuracy:number|null;markets:Record<string,{won:number;lost:number;void:number;ungraded:number}>}[];groups:{id:string;model:string;category:string;unpriced:number;name:string;combinedOdds:number|null;legs:{matchId:string;match:string;market:string;selection:string;odds:number;book:string|null;votes:Record<string,string>}[]}[]};
type Resp = {
  ensemble?:Ensemble;
  ok: boolean;
  error?: string;
  parlays: Parlay[];
  poolSize: number;
  note: string | null;
  record: Record<string, { won: number; lost: number; pending: number }>;
  gemini?: {
    parlays: Parlay[];
    poolSize: number;
    note: string | null;
    analysed: number;
    eligible: number;
    learned?: number;
    record: Record<string, { won: number; lost: number; pending: number }>;
    run?: { date: string; at: string; done: number; total: number; remaining: number; stopReason: string | null } | null;
    multi?: { parlay: MultiParlay | null; candidates: number; note: string | null; record: { won: number; lost: number; pending: number } };
  };
};
type MultiLeg = {
  matchId: string; match: string; league: string; kickoff: string; market: string; selection:string; label: string;
  odds: number; estimated: boolean; winChance: number; support: string;
  result: "won" | "lost" | "pending"; scoreLine: string | null;
};
type MultiParlay = {
  id: string; name: string; description: string; legs: MultiLeg[];
  combinedOdds: number; winChance: number; status: "won" | "lost" | "pending"; estimatedOdds: boolean;
};

function runText(run: NonNullable<NonNullable<Resp["gemini"]>["run"]>): string {
  const at = new Date(run.at).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
  const base = `Last Gemini run ${at}: ${run.done}/${run.total} of the day's matches analysed.`;
  if (run.stopReason === "quota") return `${base} Stopped because the free Gemini quota for today is used up — it can retry on a subsequent scheduled run.`;
  if (run.stopReason === "busy") return `${base} Stopped because Gemini was overloaded — it retries on the next update.`;
  return base;
}

function WL({won,lost}:{won:number;lost:number}) {
  return <span className="font-semibold tabular-nums whitespace-nowrap"><span className="text-emerald-500">{won}W</span><span className="text-muted-foreground"> / </span><span className="text-rose-500">{lost}L</span></span>;
}
function LegResults({legs}:{legs:{grade?:string;result?:string}[]}) {
 const grades=legs.map(l=>l.grade??l.result);
 const won=grades.filter(g=>g==="won").length,lost=grades.filter(g=>g==="lost").length,voids=grades.filter(g=>g==="void").length;
 const pending=grades.length-won-lost-voids;
 return <span className="text-xs">Legs: <WL won={won} lost={lost}/>{voids>0&&<span className="text-muted-foreground"> · {voids} void</span>}{pending>0&&<span className="text-muted-foreground"> · {pending} pending/ungraded</span>}</span>;
}
function MultiCard({ p, record, ensemble }: { p: MultiParlay; record: { won: number; lost: number; pending: number };ensemble?:Ensemble }) {
  return (
    <Card className={cn(p.status === "won" && "border-emerald-500/60", p.status === "lost" && "border-rose-500/40")}>
      <CardHeader className="pb-2">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-sm flex items-center gap-1.5">
            <Sparkles className="h-4 w-4 text-violet-500" /> {p.name}
          </CardTitle>
          <div className="flex items-center gap-1">
            <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400"
                  title="4–6 legs: every extra leg is another chance to lose">High risk</span>
            <StatusPill status={p.status} />
          </div>
        </div>
        <p className="text-[11px] text-muted-foreground">{p.description}</p>
        <LegResults legs={p.legs}/>
        <div className="flex items-center gap-4 pt-1">
          <div>
            <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Total odds{p.estimatedOdds ? " (est.)" : ""}</div>
            <div className="text-lg font-bold font-mono tabular-nums">{p.combinedOdds.toFixed(2)}</div>
          </div>
          <div>
            <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Win chance</div>
            <div className="text-lg font-bold tabular-nums">{Math.round(p.winChance * 100)}%</div>
          </div>
          {record.won + record.lost > 0 && (
            <div title="Reconstructed results over the last 14 days (not frozen)">
              <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Replay · 14 days</div>
              <div className="text-sm font-semibold tabular-nums">
                <span className="text-emerald-500">{record.won}W</span><span className="text-muted-foreground"> / </span><span className="text-rose-500">{record.lost}L</span>
              </div>
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-1.5">
        {p.legs.map((l, i) => (
          <div key={l.matchId} className="rounded-md border border-border/50 px-2 py-1.5">
            <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
              <span className="truncate">{i + 1}. {l.kickoff} · {l.league}</span>
              {l.result !== "pending" ? (
                <span className={cn("font-bold uppercase", l.result === "won" ? "text-emerald-500" : "text-rose-500")}>
                  {l.result}{l.scoreLine ? ` ${l.scoreLine}` : ""}
                </span>
              ) : null}
            </div>
            <div className="text-xs font-medium truncate">{l.match}</div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold">{l.label}</span>
              <span className="text-xs font-mono tabular-nums shrink-0" title={l.estimated ? "No real bookmaker price for BTTS in our data — estimated from Gemini's probability" : "Real bookmaker price"}>
                {l.odds.toFixed(2)}{l.estimated && <sup className="text-[8px] text-muted-foreground ml-0.5">est.</sup>}
                {" · "}<span className="text-muted-foreground">{Math.round(l.winChance * 100)}%</span>
              </span>
            </div>
            <div className="text-[10px] text-muted-foreground mt-0.5" title="External prediction site evidence is not verified">{l.support}</div>
            <ModelMarks leg={l} ensemble={ensemble}/>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
type Rec = Record<string, { won: number; lost: number; pending: number }>;

const MARKET_SHORT: Record<string, string> = {
  "1x2": "1X2",
  double_chance: "Double chance",
  ou25: "Goals O/U 2.5",
};

function StatusPill({ status }: { status: "won" | "lost" | "pending" }) {
  return (
    <span className={cn(
      "inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded",
      status === "won" && "bg-emerald-500 text-white",
      status === "lost" && "bg-rose-500 text-white",
      status === "pending" && "bg-muted text-muted-foreground",
    )}>
      {status === "won" ? <CheckCircle2 className="h-3 w-3" /> : status === "lost" ? <XCircle className="h-3 w-3" /> : <Clock className="h-3 w-3" />}
      {status === "pending" ? "Open" : status}
    </span>
  );
}

function ModelMarks({leg,ensemble}:{leg:{matchId:string;market:string;selection:string};ensemble?:Ensemble}) {
  if(!ensemble?.models.length)return null;
  return <div className="text-[10px] text-muted-foreground mt-1 flex flex-wrap gap-1">{ensemble.models.map(model=>{const pick=ensemble.byMatch[leg.matchId]?.[model]?.picks.find(p=>p.market===leg.market);return <span key={model} className="rounded border px-1">{model}: {pick?(pick.selection===leg.selection?"agrees":"disagrees"):"no vote"}</span>;})}</div>;
}
function ParlayGrid({ parlays, record, ai = false, ensemble }: { parlays: Parlay[]; record: Rec; ai?: boolean;ensemble?:Ensemble }) {
  return (
    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
      {parlays.map((p) => {
        const rec = record[p.name];
        return (
          <Card key={p.id} className={cn(
            p.status === "won" && "border-emerald-500/60",
            p.status === "lost" && "border-rose-500/40",
          )}>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-sm flex items-center gap-1.5">
                  {ai ? <Sparkles className="h-4 w-4 text-violet-500" /> : <Trophy className="h-4 w-4 text-amber-500" />} {p.name}
                </CardTitle>
                <div className="flex items-center gap-1">
                  {p.id.endsWith("-acca") && (
                    <span className="text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400"
                          title="Multiple legs increase uncertainty">Multiple legs</span>
                  )}
                  <StatusPill status={p.status} />
                </div>
              </div>
              <p className="text-[11px] text-muted-foreground">{p.description}</p>
              <LegResults legs={p.legs}/>
              <div className="flex items-center gap-4 pt-1">
                <div>
                  <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Total odds</div>
                  <div className="text-lg font-bold font-mono tabular-nums">{p.combinedOdds.toFixed(2)}</div>
                </div>
                <div>
                  <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Win chance</div>
                  <div className="text-lg font-bold tabular-nums">{Math.round(p.winChance * 100)}%</div>
                </div>
                {rec && (rec.won + rec.lost) > 0 && (
                  <div title="Reconstructed results of this parlay over the last 14 days (not frozen)">
                    <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Replay · 14 days</div>
                    <div className="text-sm font-semibold tabular-nums">
                      <span className="text-emerald-500">{rec.won}W</span>
                      <span className="text-muted-foreground"> / </span>
                      <span className="text-rose-500">{rec.lost}L</span>
                    </div>
                  </div>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-1.5">
              {p.legs.map((l, i) => (
                <div key={l.matchId + l.market} className="rounded-md border border-border/50 px-2 py-1.5">
                  <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                    <span className="truncate">{i + 1}. {l.kickoff} · {l.league}</span>
                    {l.result !== "pending" ? (
                      <span className={cn("font-bold uppercase", l.result === "won" ? "text-emerald-500" : "text-rose-500")}>
                        {l.result}{l.score ? ` ${l.score}` : ""}
                      </span>
                    ) : null}
                  </div>
                  <div className="text-xs font-medium truncate flex items-center gap-1.5">
                    <span className="truncate">{l.match}</span>
                    {ai && l.agree && (
                      <span className="shrink-0 text-[9px] font-bold uppercase tracking-wider text-emerald-950 bg-emerald-300 px-1 rounded"
                            title="Our engine picks the same outcome for this match">Engine agrees</span>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs">
                      <span className="text-muted-foreground">{MARKET_SHORT[l.market] ?? l.market}: </span>
                      <span className="font-semibold">{l.label}</span>
                    </span>
                    <span
                      className="text-xs font-mono tabular-nums shrink-0"
                      title={l.priceSource === "bookmaker"
                        ? `Real bookmaker price${l.book ? ` (${l.book})` : ""}`
                        : "Priced from the real 1X2 bookmaker odds"}
                    >
                      {l.odds.toFixed(2)}
                      {l.priceSource === "from-1x2" && <sup className="text-[8px] text-muted-foreground ml-0.5">1X2</sup>}
                      {" · "}<span
                        className={l.learned ? "text-violet-500" : "text-muted-foreground"}
                        title={ai ? "Gemini's final chance (G) compared with the bookmaker's probability (B)" : "Win chance: the bookmaker's margin-free probability from recorded quotes"}
                      >{ai && l.marketProb !== undefined
                          ? <>G {Math.round(l.winChance * 100)}% · B {Math.round(l.marketProb * 100)}%</>
                          : <>{Math.round(l.winChance * 100)}%{l.learned ? " AI" : ""}</>}</span>
                    </span>
                  </div>
                  <ModelMarks leg={l} ensemble={ensemble}/>
                  {l.check?.summary && (
                    <div className="text-[10px] text-muted-foreground mt-0.5" title="Cross-check: ✓ supports · ✗ against · · no clear signal">
                      {l.check.summary}
                    </div>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

export function DailyParlays({ date }: { date: string }) {
  const [modelFilter,setModelFilter]=useState("all");
  const [categoryFilter,setCategoryFilter]=useState("targets");
  const [view,setView]=useState("competition");
  const q = useQuery<Resp>({
    queryKey: ["daily-parlays", date],
    queryFn: async () => {
      const r = await fetch(`/api/daily-parlays?date=${date}`);
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j?.error || `HTTP ${r.status}`);
      return j as Resp;
    },
    staleTime: 60_000,
    refetchInterval: 120_000,
  });

  if (q.isLoading) {
    return (
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-56 rounded-lg" />)}
      </div>
    );
  }
  if (q.isError || !q.data) {
    return (
      <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">
        Failed to load parlays{q.error instanceof Error ? ` (${q.error.message})` : ""}.
      </CardContent></Card>
    );
  }

  const { parlays, note, record, gemini, ensemble } = q.data;
  const frozenById=new Map((ensemble?.frozenGroups??[]).filter(g=>g.integrity==="verified").map(g=>[g.id,g]));
  const groups=(ensemble?.groups??[]).map(g=>{
    const frozen=frozenById.get(g.id);
    return frozen?{...g,combinedOdds:frozen.combinedOdds,legs:frozen.legs.map(l=>({...l,votes:{} as Record<string,string>})),frozen}: {...g,frozen:undefined};
  });
  const track=ensemble?.lifetimeRecord??ensemble?.frozenRecord??[];
  const historyById=new Map(track.map(r=>[r.id??r.name,r]));
  const status=ensemble?.aiStatus;
  const modelStatus=(m:string)=>{
    if(m.startsWith("gemini:")&&status){
      const g=status.gemini;
      if(!g.configured)return "Gemini is not configured.";
      if(g.quotaUsed>=g.quotaLimit)return "Free daily request cap reached ("+g.quotaUsed+"/"+g.quotaLimit+"). Next quota window: 00:00 UTC.";
      if(g.httpStatus)return "Last Gemini attempt returned HTTP "+g.httpStatus+". No review was saved. The daily pipeline or optional worker retries when the cooldown and free budget permit.";
      if(g.reason==="transport")return "Gemini request timed out or could not connect. Awaiting a bounded retry.";
      if(g.reason==="output"||g.reason==="analysis")return "Gemini did not return usable analysis; awaiting a bounded retry.";
      if(g.reason==="configuration")return "Gemini configuration rejected; verify the free API project and model.";
      return "Configured; awaiting a valid Gemini review.";
    }
    const cloud=status?.cloud?.find(c=>c.model===m);
    if(cloud){
      const quota=" · "+cloud.quotaUsed+"/"+cloud.quotaLimit+" daily requests";
      if(cloud.httpStatus)return "Cloud provider returned HTTP "+cloud.httpStatus+"; no valid review from that attempt"+quota;
      if(cloud.quotaUsed>=cloud.quotaLimit)return "Daily request cap reached"+quota;
      if(cloud.status==="stored")return "Cloud reviews recorded · PC not required"+quota;
      if(cloud.status==="no-pending")return "No additional eligible fixtures in this batch"+quota;
      if(cloud.status==="never")return "Configured; awaiting scheduled cloud analysis"+quota;
      return "Cloud analysis: "+cloud.status.replace(/-/g," ")+quota;
    }
    if(m.startsWith("ollama:")&&status){
      const o=status.ollama;
      if(!o.configured)return "Local worker is not configured.";
      if(!o.heartbeat)return "No authenticated Windows worker contact yet.";
      const at=new Date(o.heartbeat.at).toLocaleString("en-GB",{timeZone:"Europe/Brussels"});
      return (o.heartbeat.models.includes(m.slice(7))?"Local model detected by worker":"Local model missing from worker")+" · Last contact "+at+" (Brussels). Connection does not mean predictions have been received.";
    }
    return null;
  };
  const categories=[...new Set(groups.map(g=>g.category))];
  const modelList=[...new Set(groups.map(g=>g.model))];
  const targetCategories=["odds-2","odds-5","high-win"];
  const activeCategories=targetCategories.some(c=>categories.includes(c))?targetCategories:["mixed"];
  const filtered=groups.filter(g=>(modelFilter==="all"||g.model===modelFilter)&&(categoryFilter==="targets"?activeCategories.includes(g.category):g.category===categoryFilter));
  const available=filtered.filter(g=>g.legs.length>=2).length;
  const legLabel=(l:{market:string;selection:string})=>l.market==="1x2"?({1:"Home win",X:"Draw",2:"Away win"} as Record<string,string>)[l.selection]??l.selection:l.market.startsWith("ou")?((l.selection==="over"?"Over ":"Under ")+Number(l.market.slice(2))/10+" goals"):l.market==="btts"?(l.selection==="yes"?"Both teams to score":"Both teams not to score"):l.selection;
  const views=[["competition","Model competition"],["engine","Original engine"],["gemini","Gemini details"],["history","Results & history"]];
  const categoryName=(c:string)=>(({"odds-2":"Odds 2+","odds-5":"Odds 5+","high-win":"Higher confidence","mixed":"Mixed markets","goals":"Goals","btts-win":"BTTS / winners","joint":"Combined outcomes","htft":"Half-time / full-time","corners":"Corners","cards":"Cards"} as Record<string,string>)[c]??c);
  const friendlyStats:Record<string,string>={"stats:market":"Market model","stats:form":"Form model","stats:h2h":"Head-to-head model","stats:archive":"Historical archive"};
  const modelName=(m:string)=>friendlyStats[m]??(m==="consensus"?"External AI consensus":m==="stats-consensus"?"Statistical consensus":m==="cloud-consensus"?"OpenRouter + Groq consensus":m.startsWith("ollama:")?m.slice(7):m.startsWith("gemini:")?m.slice(7):m.startsWith("stats:")?m.slice(6).replace(/[-_]/g," "):m.startsWith("openrouter:")?"OpenRouter · "+m.slice(11):m.startsWith("groq:")?"Groq · "+m.slice(5):m);
  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div><h2 className="text-xl font-semibold tracking-tight">Parlays</h2><p className="text-sm text-muted-foreground">Compare independent selections and their recorded results for {date}.</p></div>
        <span className="text-xs text-muted-foreground">Recorded prices · Not live bookmaker quotes</span>
      </div>
      <nav aria-label="Parlay sections" className="flex flex-wrap gap-1 rounded-xl border bg-muted/30 p-1">
        {views.map(([key,label])=><button type="button" key={key} aria-pressed={view===key} onClick={()=>setView(key)} className={cn("flex-1 rounded-lg px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap",view===key?"bg-background text-foreground shadow-sm":"text-muted-foreground hover:text-foreground")}>{label}</button>)}
      </nav>
      {view==="competition"&&<section className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          {[[modelList.length,"Models & consensus"],[available,"Available combinations"],[[...frozenById.keys()].filter(k=>k.includes(":competition:")).length,"Recorded competition groups"]].map(([value,label])=><div key={label} className="rounded-xl border bg-card p-4"><div className="text-xs text-muted-foreground">{label}</div><div className="text-2xl font-semibold tabular-nums mt-1">{value}</div></div>)}
        </div>
        <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3">
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">Model<select className="max-w-full rounded-md border bg-background px-3 py-2 text-sm text-foreground" value={modelFilter} onChange={e=>setModelFilter(e.target.value)}><option value="all">All models</option>{modelList.map(m=><option key={m} value={m}>{modelName(m)}</option>)}</select></label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">Combination<select className="rounded-md border bg-background px-3 py-2 text-sm text-foreground" value={categoryFilter} onChange={e=>setCategoryFilter(e.target.value)}><option value="targets">Main combinations</option>{categories.map(c=><option key={c} value={c}>{categoryName(c)}</option>)}</select></label>
          <p className="text-xs text-muted-foreground sm:ml-auto">{available} / {filtered.length} available</p>
        </div>
        <p className="text-xs text-muted-foreground">Recorded groups stay fixed; unrecorded groups are upcoming previews. Each model uses its own recorded picks and verified prices. Odds 2+ targets 2.00–4.99; Odds 5+ targets at least 5.00 (both 2–3 distinct matches). Higher confidence requires two matches with market-implied probability of at least 65% each; it is not a guaranteed or calibrated combined win chance. Missing evidence produces no combination. Statistical models are not external AI.</p>
        {filtered.length===0&&<div className="rounded-xl border p-6 text-center text-sm text-muted-foreground">No combinations match these filters.</div>}
        {modelList.filter(m=>filtered.some(g=>g.model===m)).map(m=>{
          const modelGroups=filtered.filter(g=>g.model===m);
          const reviews=Object.values(ensemble?.byMatch??{}).filter(x=>x[m]).length;
          const isConsensus=m.endsWith("consensus");
          return <section key={m} className="rounded-xl border bg-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2"><div><h3 className="font-semibold capitalize">{modelName(m)}</h3><p className="text-xs text-muted-foreground">{isConsensus?"Agreement across models":m.startsWith("stats:")?"Statistical model · "+reviews+" recorded reviews":"AI model · "+reviews+" recorded reviews"}</p></div><span className="text-xs text-muted-foreground">{modelGroups.filter(g=>g.legs.length>=2).length}/{modelGroups.length} available</span></div>
            {(reviews===0||m.startsWith("ollama:")||m.startsWith("openrouter:")||m.startsWith("groq:"))&&modelStatus(m)&&<p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">{modelStatus(m)}</p>}
            <div className="grid gap-3 xl:grid-cols-3">{modelGroups.map(g=><article key={g.id} className="rounded-lg border bg-background/50 p-3 space-y-3">
              <div className="flex justify-between gap-2 items-start"><h4 className="text-sm font-medium">{categoryName(g.category)}</h4><span className={cn("text-xs rounded-full px-2 py-1",g.legs.length?"bg-emerald-500/10 text-emerald-600 dark:text-emerald-400":"bg-muted text-muted-foreground")}>{g.frozen?"Recorded":g.legs.length?g.legs.length+" matches":"Unavailable"}</span></div>
              <div className="text-xs text-muted-foreground">{ensemble?.historyAsOf?"Prior recorded parlays":"Recent recorded parlays"}: <WL won={historyById.get(g.id)?.won??0} lost={historyById.get(g.id)?.lost??0}/>{(historyById.get(g.id)?.void??0)>0&&<> · {historyById.get(g.id)?.void} void</>}{(historyById.get(g.id)?.ungraded??0)>0&&<> · {historyById.get(g.id)?.ungraded} ungraded</>}</div>
              {g.legs.length?<>
                <div><div className="text-xs text-muted-foreground">{g.frozen?"Recorded combined odds":"Combined observed odds"}</div><div className="text-2xl font-semibold tabular-nums">{g.combinedOdds?.toFixed(2)}</div></div>
                {g.frozen&&<div className="text-xs text-muted-foreground space-y-1"><p>Parlay result: {g.frozen.grade}</p><LegResults legs={g.frozen.legs}/></div>}
                <div className="divide-y border-t">{g.legs.map(l=><div key={l.matchId} className="py-2 space-y-1"><div className="flex items-start justify-between gap-2"><strong className="text-sm font-medium break-words">{l.match}</strong><span className="font-mono text-sm tabular-nums shrink-0">{l.odds.toFixed(2)}</span></div><p className="text-xs text-muted-foreground"><span className="text-foreground">{legLabel(l)}</span></p><p className="text-xs text-muted-foreground">{l.book??"Provider not recorded"}{g.frozen&&<> · {g.frozen.legs.find(x=>x.matchId===l.matchId)?.grade}{g.frozen.legs.find(x=>x.matchId===l.matchId)?.score?" · FT "+g.frozen.legs.find(x=>x.matchId===l.matchId)?.score:""}</>}</p>{!g.frozen&&<details className="text-xs"><summary className="cursor-pointer text-muted-foreground">Compare model votes</summary><ModelMarks leg={l} ensemble={ensemble}/></details>}</div>)}</div>
              </>:<p className="text-sm text-muted-foreground">{!isConsensus&&reviews===0?"Waiting for model reviews.":"Not enough distinct reviewed matches with verified prices for this combination."}{g.unpriced>0&&<span className="block mt-1 text-xs">{g.unpriced} selections without a verified market price.</span>}</p>}
            </article>)}</div>
          </section>;
        })}
      </section>}
      {view==="engine"&&<section className="space-y-3"><h3 className="font-semibold">Original engine combinations</h3><p className="text-sm text-muted-foreground">Legacy selections using recorded form, head-to-head and observed market prices. Win-chance estimates are not guarantees; previous results are reconstructed, not frozen.</p>{note&&<p className="text-xs text-muted-foreground">{note}</p>}{parlays.length?<ParlayGrid parlays={parlays} record={record} ensemble={ensemble}/>:<p className="rounded-xl border p-6 text-sm text-muted-foreground">No engine combinations for this date.</p>}</section>}
      {view==="gemini"&&<section className="space-y-3"><h3 className="font-semibold">Gemini independent analysis</h3>{gemini?<><p className="text-sm text-muted-foreground">{gemini.analysed}/{gemini.eligible} priced matches analysed. Gemini probabilities are estimates, not guaranteed outcomes. {gemini.note??""}</p>{gemini.run&&<p className="text-xs text-muted-foreground">{runText(gemini.run)}</p>}{gemini.parlays.length?<ParlayGrid parlays={gemini.parlays} record={gemini.record} ai ensemble={ensemble}/>:<p className="rounded-xl border p-6 text-sm text-muted-foreground">No Gemini combinations available.</p>}{gemini.multi&&<details className="rounded-xl border p-3"><summary className="cursor-pointer text-sm font-medium">Legacy BTTS + Win multi</summary><div className="mt-3">{gemini.multi.parlay?<MultiCard p={gemini.multi.parlay} record={gemini.multi.record} ensemble={ensemble}/>:<p className="text-xs text-muted-foreground">{gemini.multi.note??"No verified multi available."}</p>}</div></details>}</>:<p className="text-sm text-muted-foreground">Gemini analysis unavailable.</p>}</section>}
      {view==="history"&&<section className="space-y-5">
        <div><h3 className="font-semibold">Recorded combinations · selected date</h3><p className="text-xs text-muted-foreground mt-1">Prices and selections saved before kick-off. Ungraded does not mean lost.</p></div>
        {ensemble?.frozenGroups?.length?ensemble.frozenGroups.map(g=><details key={g.id+g.capturedAt} className="rounded-xl border p-3 text-sm"><summary className="cursor-pointer font-medium">{g.name} · {g.grade} · {g.combinedOdds.toFixed(2)} · <LegResults legs={g.legs}/></summary><p className="text-xs text-muted-foreground my-2">Captured {new Date(g.capturedAt).toLocaleString("en-GB",{timeZone:"Europe/Brussels"})} (Brussels) · integrity {g.integrity}</p>{g.legs.map(l=><div key={l.matchId} className="border-t py-2"><strong className="font-medium">{l.match}</strong><p className="text-xs text-muted-foreground">{legLabel(l)} · {l.odds.toFixed(2)} ({l.book??"Provider not recorded"}) · {l.grade}{l.score?" · FT "+l.score:""}</p></div>)}</details>):<p className="text-sm text-muted-foreground">No recorded combinations for this date.</p>}
        <div className="space-y-2"><h3 className="font-semibold">{ensemble?.historyAsOf?"All recorded parlay results · before "+ensemble.historyAsOf:"Parlay results · previous 14 days"}</h3>{ensemble?.historyTraining&&<p className="text-xs text-muted-foreground">Learning: {ensemble.historyTraining.uniqueGradedLegs} unique verified priced picks; {ensemble.historyTraining.activeMarkets} model/market groups with enough samples (20+) for a bounded adjustment. No fabricated or replayed results used.</p>}{track.length?<div className="overflow-x-auto rounded-xl border"><table className="w-full text-sm"><thead className="bg-muted/40 text-left text-xs text-muted-foreground"><tr><th className="p-3">Combination</th><th className="p-3">W / L</th><th className="p-3">Void</th><th className="p-3">Ungraded</th></tr></thead><tbody>{track.map(r=><tr key={r.id??r.name} className="border-t"><td className="p-3">{r.name}</td><td className="p-3"><WL won={r.won} lost={r.lost}/></td><td className="p-3 tabular-nums">{r.void}</td><td className="p-3 tabular-nums">{r.ungraded}</td></tr>)}</tbody></table></div>:<p className="text-sm text-muted-foreground">No historical combinations recorded yet.</p>}</div>
        <div className="space-y-2"><h3 className="font-semibold">Individual model results · previous 14 days</h3><p className="text-xs text-muted-foreground">Accuracy includes graded pre-match picks only; sample sizes are shown.</p>{ensemble?.performance?.map(r=><details key={r.model} className="rounded-lg border p-3 text-sm"><summary className="cursor-pointer">{modelName(r.model)} · {r.accuracy===null?"No graded picks":(r.accuracy*100).toFixed(1)+"%"} · {r.won}W / {r.lost}L · {r.void} void · {r.ungraded} ungraded</summary>{Object.entries(r.markets).map(([m,c])=><div key={m} className="text-xs text-muted-foreground mt-1">{m}: {c.won}W / {c.lost}L · {c.void} void · {c.ungraded} ungraded</div>)}</details>)}</div>
      </section>}
    </div>
  );
}
