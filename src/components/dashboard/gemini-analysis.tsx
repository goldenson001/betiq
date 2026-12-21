"use client";

import { useCallback, useEffect, useState } from "react";
import { Sparkles, RefreshCw, ExternalLink } from "lucide-react";
import { cn } from "@/lib/utils";
import { marketLabel, selectionLabel } from "@/lib/dashboard/format";

type Pick = {
  market: string; selection: string; probability: number; confidence: "high" | "medium" | "low";
  reason: string; odds: number | null; oddsSource: string; edge: number | null;
  ownProbability?: number | null;
  bookmakerProbability?: number | null;
  /** Gemini's probability after learning from its own past mistakes (null = not enough history yet). */
  calibrated?: number | null;
};
type Analysis = {
  generatedAt: string; model: string; summary: string; keyFactors: string[]; picks: Pick[];
  bestBet: { market: string; selection: string; reason: string } | null;
  avoid: string[]; riskNote: string; sources: { title: string; url: string }[];
  sites?: { site: string; winner: "1" | "X" | "2" | null; btts: "yes" | "no" | null; bttsPercent: number | null }[];
};
type Resp = { ok: boolean; configured?: boolean; status?: string; analysis?: Analysis | null; error?: string };

const CONF: Record<Pick["confidence"], string> = {
  high: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  medium: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  low: "bg-muted text-muted-foreground",
};

/** Gemini AI analysis for one match (lib/ai/match-analysis). */
export function GeminiAnalysis({ matchId }: { matchId: string }) {
  const [data, setData] = useState<Resp | null>(null);
  const [busy, setBusy] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => { fetch("/api/owner/session").then(r => r.json()).then(d => setIsOwner(d.isOwner === true)).catch(() => setIsOwner(false)); }, []);

  const load = useCallback(async (generate = false, refresh = false) => {
    setBusy(generate);
    try {
      const r = await fetch(`/api/ai/match/${matchId}${generate ? `?generate=1${refresh ? "&refresh=1" : ""}` : ""}`, { method: generate ? "POST" : "GET" });
      setData(await r.json());
    } catch {
      setData({ ok: false, error: "Could not reach the AI analyst." });
    } finally {
      setBusy(false);
    }
  }, [matchId]);

  useEffect(() => { load(false); }, [load]);

  const a = data?.analysis;
  return (
    <div className="rounded-md border border-violet-500/30 bg-violet-500/5 p-3 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider flex items-center gap-1.5 text-violet-600 dark:text-violet-300">
          <Sparkles className="h-3.5 w-3.5" /> Gemini AI analysis
        </h3>
        {isOwner && a && data?.status !== "locked" && (
          <button
            type="button"
            onClick={() => load(true, true)}
            disabled={busy}
            className="text-[10px] text-muted-foreground hover:text-foreground flex items-center gap-1 disabled:opacity-50"
            title="Re-run with the latest news (at most every 30 minutes)"
          >
            <RefreshCw className={cn("h-3 w-3", busy && "animate-spin")} /> Update
          </button>
        )}
      </div>

      {!data && <div className="text-xs text-muted-foreground">Loading…</div>}
      {data && !data.ok && <div className="text-xs text-rose-500">{data.error}</div>}
      {data?.ok && !a && data.configured === false && (
        <div className="text-xs text-muted-foreground">Gemini isn&apos;t connected yet (GEMINI_API_KEY missing on Vercel).</div>
      )}
      {data?.ok && !a && data.configured !== false && (
        data.status === "locked" || !isOwner ? (
          <div className="text-xs text-muted-foreground">No saved analysis is available.</div>
        ) : (
          <button
            type="button"
            onClick={() => load(true)}
            disabled={busy}
            className="w-full text-xs font-semibold rounded-md border border-violet-500/40 py-2 hover:bg-violet-500/10 disabled:opacity-60 flex items-center justify-center gap-1.5"
          >
            <Sparkles className={cn("h-3.5 w-3.5", busy && "animate-pulse")} />
            {busy ? "Gemini is checking the latest news…" : "Analyse this match with Gemini"}
          </button>
        )
      )}

      {a && (
        <>
          <p className="text-sm leading-relaxed">{a.summary}</p>
          {a.keyFactors.length > 0 && (
            <ul className="text-xs text-muted-foreground list-disc pl-4 space-y-0.5">
              {a.keyFactors.map((f, i) => <li key={i}>{f}</li>)}
            </ul>
          )}

          {a.bestBet && (
            <div className="rounded-md border border-emerald-500/40 bg-emerald-500/5 px-3 py-2">
              <div className="text-[10px] uppercase tracking-wider text-emerald-600 dark:text-emerald-400 font-semibold">Gemini best bet</div>
              <div className="text-sm font-semibold">
                {marketLabel(a.bestBet.market)}: {selectionLabel(a.bestBet.market, a.bestBet.selection)}
              </div>
              <div className="text-xs text-muted-foreground">{a.bestBet.reason}</div>
            </div>
          )}

          {a.picks.length > 0 && (
            <div className="space-y-1">
              {a.picks.map((p) => (
                <div key={p.market} className="flex items-start gap-2 rounded-md border border-border/50 px-2 py-1.5">
                  <div className="flex-1 min-w-0">
                    <div className="text-[10px] uppercase tracking-wide text-muted-foreground flex items-center gap-1.5">
                      {marketLabel(p.market)}
                      <span className={cn("text-[9px] font-semibold px-1 rounded", CONF[p.confidence])}>{p.confidence}</span>
                    </div>
                    <div className="text-xs sm:text-sm font-semibold">{selectionLabel(p.market, p.selection)}</div>
                    {p.reason && <div className="text-[11px] text-muted-foreground">{p.reason}</div>}
                    {p.bookmakerProbability !== null && p.bookmakerProbability !== undefined && (
                      <div className="text-[10px] text-muted-foreground mt-0.5">
                        {p.ownProbability ? <>Own view {Math.round(p.ownProbability * 100)}% · </> : null}
                        Bookmaker {Math.round(p.bookmakerProbability * 100)}% · Final {Math.round(p.probability * 100)}%
                        {" "}
                        <span className={p.probability >= p.bookmakerProbability ? "text-emerald-500" : "text-rose-500"}>
                          ({p.probability >= p.bookmakerProbability ? "+" : ""}{Math.round((p.probability - p.bookmakerProbability) * 100)} pts vs bookmaker)
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Odds</div>
                    <div className="text-xs font-mono font-semibold">{p.odds ? p.odds.toFixed(2) : "—"}</div>
                  </div>
                  <div className="text-right shrink-0 w-10">
                    <div className="text-[9px] uppercase tracking-wider text-violet-500">Gemini</div>
                    <div className="text-sm font-bold tabular-nums">{Math.round(p.probability * 100)}%</div>
                    {p.calibrated !== null && p.calibrated !== undefined && Math.abs(p.calibrated - p.probability) >= 0.01 && (
                      <div className="text-[10px] tabular-nums text-violet-500" title="After learning from Gemini's own past mistakes">
                        → {Math.round(p.calibrated * 100)}%
                      </div>
                    )}
                    {p.edge !== null && (
                      <div className={cn("text-[10px] tabular-nums", p.edge > 0 ? "text-emerald-500" : "text-rose-500")}>
                        {p.edge > 0 ? "+" : ""}{(p.edge * 100).toFixed(1)}%
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {a.sites && a.sites.length > 0 && (
            <div className="rounded-md border border-border/50 px-2 py-1.5">
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1">What the prediction sites say</div>
              <div className="grid grid-cols-3 gap-x-2 gap-y-0.5 text-xs">
                <span className="text-[10px] text-muted-foreground">Site</span>
                <span className="text-[10px] text-muted-foreground">Winner</span>
                <span className="text-[10px] text-muted-foreground">BTTS</span>
                {a.sites.map(s => (
                  <span key={s.site} className="contents">
                    <span className="font-medium">{s.site}</span>
                    <span>{s.winner ?? "—"}</span>
                    <span>{s.btts ? `${s.btts}${s.bttsPercent ? ` (${s.bttsPercent}%)` : ""}` : "—"}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {a.avoid.length > 0 && (
            <div className="text-xs"><span className="font-semibold text-rose-500">Avoid: </span>{a.avoid.join(" · ")}</div>
          )}
          {a.riskNote && <div className="text-[11px] text-muted-foreground italic">{a.riskNote}</div>}

          {a.sources.length > 0 && (
            <div className="flex flex-wrap gap-x-3 gap-y-1">
              {a.sources.map((s, i) => (
                <a key={i} href={s.url} target="_blank" rel="noopener noreferrer"
                   className="text-[10px] text-sky-600 dark:text-sky-400 hover:underline inline-flex items-center gap-0.5 max-w-[45%] truncate">
                  <ExternalLink className="h-2.5 w-2.5 shrink-0" />{s.title || "source"}
                </a>
              ))}
            </div>
          )}
          <div className="text-[10px] text-muted-foreground">
            {a.model} · {new Date(a.generatedAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
            {data?.status === "locked" && " · frozen at kick-off"} · AI estimates, not guarantees.
          </div>
        </>
      )}
    </div>
  );
}
