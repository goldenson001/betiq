"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { CheckCircle2, XCircle, Clock, Trophy, Info, Sparkles } from "lucide-react";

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
type FrozenGroup={id:string;name:string;date:string|null;capturedAt:string;combinedOdds:number;grade:"won"|"lost"|"void"|"ungraded";integrity:"verified"|"unverified";legs:{matchId:string;match:string;market:string;selection:string;odds:number;book:string|null;score:string|null;grade:string}[]};
type Ensemble = {frozenGroups?:FrozenGroup[];models:string[];byMatch:ModelVotes;frozenRecord?:{name:string;won:number;lost:number;void:number;ungraded:number}[];performance?:{model:string;won:number;lost:number;void:number;ungraded:number;accuracy:number|null;markets:Record<string,{won:number;lost:number;void:number;ungraded:number}>}[];groups:{id:string;model:string;category:string;unpriced:number;name:string;combinedOdds:number|null;legs:{matchId:string;match:string;market:string;selection:string;odds:number;book:string|null;votes:Record<string,string>}[]}[]};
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
  const [categoryFilter,setCategoryFilter]=useState("all");
  const [showEmpty,setShowEmpty]=useState(true);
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
  const groups=ensemble?.groups??[];
  const categories=[...new Set(groups.map(g=>g.category))];
  const filtered=groups.filter(g=>(modelFilter==="all"||g.model===modelFilter)&&(categoryFilter==="all"||g.category===categoryFilter)&&(showEmpty||g.legs.length>0));
  return (
    <div className="space-y-3">
      <div className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground flex gap-2">
        <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
        <div>
          Legacy engine combinations use recorded form, head-to-head and available AI opinions. Free-tier combinations use complete observed 1X2 or goal-total quotes, including single-provider prices; no inferred double-chance quotes. The AI does not have live news access. Win-chance estimates are not guarantees; previous-day legacy records are reconstructed, not frozen pre-match selections.
          {note ? <span className="block mt-1 text-amber-600 dark:text-amber-400">{note}</span> : null}
        </div>
      </div>

      {parlays.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground">
          {note ?? "No parlays for this date."}
        </CardContent></Card>
      ) : (
        <ParlayGrid parlays={parlays} record={record} ensemble={ensemble} />
      )}

      {ensemble && <section className="space-y-2 border rounded-lg p-3">
        <h3 className="text-sm font-semibold">Multi-model parlays</h3>
        <p className="text-xs text-muted-foreground">Live groups below may change as fixtures start; frozen selections are recorded separately. Upcoming matches only; actual recorded odds, one match per combination. Statistical models use the same free data but distinct methods (market, form and head-to-head); they are not external AI. Each consensus requires engine agreement plus at least two models in its respective category. Votes are not calibrated probabilities. No weak filler or estimated price.</p>
        {ensemble.models.length===0 ? <p className="text-xs text-muted-foreground">No model reviews configured.</p> : <><div className="flex flex-wrap gap-3 items-center text-xs"><label>Model <select className="ml-1 border rounded bg-background p-1" value={modelFilter} onChange={e=>setModelFilter(e.target.value)}><option value="all">All models</option>{[...ensemble.models,"consensus",...(ensemble.models.some(m=>m.startsWith("stats:"))?["stats-consensus"]:[])].map(m=><option key={m} value={m}>{m}</option>)}</select></label><label>Market group <select className="ml-1 border rounded bg-background p-1" value={categoryFilter} onChange={e=>setCategoryFilter(e.target.value)}><option value="all">All markets</option>{categories.map(c=><option key={c} value={c}>{c}</option>)}</select></label><label className="flex gap-1 items-center"><input type="checkbox" checked={showEmpty} onChange={e=>setShowEmpty(e.target.checked)}/>Include unavailable groups</label><span className="text-muted-foreground">{filtered.filter(g=>g.legs.length>0).length}/{filtered.length} groups available</span></div>{filtered.length===0&&<p className="text-xs text-muted-foreground">No groups match these filters.</p>}<div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{filtered.map(g=><div key={g.id} className="rounded border p-2 text-xs space-y-2"><h4 className="font-semibold">{g.name}</h4>{!g.model.endsWith("consensus")&&<p className="text-muted-foreground">{Object.values(ensemble.byMatch).filter(m=>m[g.model]).length} reviews stored</p>}{g.legs.length ? <><div>Product of observed prices: {g.combinedOdds?.toFixed(2)}</div>{g.legs.map(l=><div key={l.matchId} className="rounded border p-2"><strong>{l.match}</strong><div>{l.market} · {l.selection} · {l.odds.toFixed(2)} ({l.book??"provider"})</div><ModelMarks leg={l} ensemble={ensemble}/></div>)}</> : <p className="text-muted-foreground">Not enough eligible reviewed matches. {g.unpriced>0?g.unpriced+" model selections have no observed price.":""}</p>}</div>)}</div></>}
        {ensemble.performance?.length ? <div className="space-y-2 border-t pt-2"><h4 className="text-xs font-semibold">Model results · previous 14 days</h4><p className="text-xs text-muted-foreground">Only stored pre-match votes and processed finished results; void and ungraded excluded from accuracy. Not a simulated backtest.</p>{ensemble.performance.map(r=><details key={r.model} className="rounded border p-2 text-xs"><summary className="cursor-pointer">{r.model}: {r.accuracy===null?"No graded picks":(r.accuracy*100).toFixed(1)+"%"} · {r.won}W {r.lost}L · {r.void} void · {r.ungraded} ungraded</summary>{Object.entries(r.markets).map(([m,c])=><div key={m}>{m}: {c.won}W {c.lost}L · {c.void} void · {c.ungraded} ungraded</div>)}</details>)}</div>:null}
        <div className="space-y-2 border-t pt-2 text-xs">
          <h4 className="font-semibold">Frozen combinations · selected date</h4>
          <p className="text-muted-foreground">Original recorded legs, prices and capture time. Results are evaluated only after confirmed processing; ungraded does not mean lost. A group can be lost when a verified leg loses. This is a tracking record, not a live quote.</p>
          {ensemble.frozenGroups?.length ? ensemble.frozenGroups.map(g=><details key={g.id+g.capturedAt} className="rounded border p-2"><summary className="cursor-pointer font-medium">{g.name} · {g.grade} · recorded odds {g.combinedOdds.toFixed(2)}</summary><div className="text-muted-foreground my-1">Captured {new Date(g.capturedAt).toLocaleString("en-GB",{timeZone:"Europe/Brussels"})} (Brussels) · snapshot integrity {g.integrity}</div>{g.legs.map(l=><div key={l.matchId} className="border-t py-1"><strong>{l.match}</strong><div>{l.market} · {l.selection} · {l.odds.toFixed(2)} ({l.book??"provider not recorded"}) · {l.grade}{l.score?" · FT "+l.score:""}</div></div>)}</details>):<p className="text-muted-foreground">No eligible pre-match combinations have been frozen for this date.</p>}
        </div>
        <div className="space-y-1 border-t pt-2 text-xs"><h4 className="font-semibold">Frozen parlay results · previous 14 days</h4>{ensemble.frozenRecord?.length?ensemble.frozenRecord.map(r=><div key={r.name}>{r.name}: {r.won}W {r.lost}L · {r.void} void · {r.ungraded} ungraded</div>):<p className="text-muted-foreground">No frozen historical combinations recorded yet.</p>}</div>
      </section>}
      {/* Gemini AI parlays — same builder and rules, Gemini's picks */}
      {gemini && (
        <div className="space-y-3 pt-4">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-violet-500" />
            <h3 className="text-sm font-semibold">Gemini AI parlays</h3>
            <span className="text-[11px] text-muted-foreground">
              {gemini.analysed}/{gemini.eligible} priced matches analysed
            </span>
          </div>
          <div className="rounded-lg border border-violet-500/30 bg-violet-500/5 px-3 py-2 text-xs text-muted-foreground flex gap-2">
            <Info className="h-3.5 w-3.5 mt-0.5 shrink-0 text-violet-500" />
            <div>
              Made by Gemini on its own every day, independently of our engine: Gemini never sees the engine&apos;s
              picks and chooses its matches itself. Same safety frame as above (same markets, real bookmaker odds only,
              one match per parlay), but the <b>win chance is Gemini&apos;s own probability</b>, corrected by what it has
              learned from its past mistakes. Gemini sees the bookmaker&apos;s probabilities and compares them with its
              own view first; a pick only enters its parlays when Gemini rates it at least as likely as the bookmaker
              (shown as <b>G</b> Gemini vs <b>B</b> bookmaker). <b>Engine agrees</b> is shown only for comparison — it plays no part in the choice.
              {gemini.learned ? <span className="block mt-1">{gemini.learned} of today&apos;s Gemini picks are corrected by its own learning.</span> : null}
              {gemini.note ? <span className="block mt-1 text-amber-600 dark:text-amber-400">{gemini.note}</span> : null}
              {gemini.run ? <span className="block mt-1">{runText(gemini.run)}</span> : null}
            </div>
          </div>
          {gemini.parlays.length === 0 ? (
            <Card><CardContent className="py-8 text-center text-sm text-muted-foreground">
              {gemini.note ?? "No Gemini parlays for this date."}
            </CardContent></Card>
          ) : (
            <ParlayGrid parlays={gemini.parlays} record={gemini.record} ai ensemble={ensemble} />
          )}

          {/* Gemini BTTS + Win multi — 4–6 legs backed by the prediction sites */}
          {gemini.multi && (
            <div className="space-y-2 pt-2">
              <div className="text-xs text-muted-foreground">
                <b>Legacy BTTS + Win multi</b>: unavailable without independently verified site votes. Use the explicitly priced multi-model market groups above for comparison.
              </div>
              {gemini.multi.parlay ? (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  <MultiCard p={gemini.multi.parlay} record={gemini.multi.record} ensemble={ensemble} />
                </div>
              ) : (
                <Card><CardContent className="py-6 text-center text-sm text-muted-foreground">
                  {gemini.multi.note ?? "No BTTS + Win multi for this date."}
                </CardContent></Card>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
