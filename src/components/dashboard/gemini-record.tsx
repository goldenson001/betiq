"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Sparkles } from "lucide-react";
import { marketLabel } from "@/lib/dashboard/format";

type T = { picks: number; won: number; hitRate: number; brier: number | null };
type Resp = {
  ok: boolean; configured: boolean; analysesTotal: number; matchesGraded: number;
  gemini: T; engine: T;
  bestBets: { bets: number; won: number; staked: number; profit: number; roi: number | null };
  byMarket: Record<string, { gemini: T; engine: T }>;
  learning?: { trainedAt: string; samples: number; activeCorrections: string[]; lessons: string[]; mistakes: string[];
    siteStats?: { site: string; winnerN: number; winnerHit: number; bttsN: number; bttsHit: number }[] } | null;
};
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Gemini's graded track record vs the site's own engine (/api/ai/record). */
export function GeminiRecord() {
  const [d, setD] = useState<Resp | null>(null);
  useEffect(() => { fetch("/api/ai/record").then(r => r.json()).then(setD).catch(() => setD(null)); }, []);
  if (!d?.ok) return null;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-violet-500" /> Gemini AI track record
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Gemini works independently of our engine. Every analysis is frozen at kick-off and graded against the real result; the engine's record on the same matches is shown only for comparison.
          {!d.configured && " Gemini isn't connected yet (GEMINI_API_KEY missing on Vercel)."}
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        {d.matchesGraded === 0 ? (
          <div className="text-sm text-muted-foreground">
            {d.analysesTotal > 0
              ? `${d.analysesTotal} match${d.analysesTotal === 1 ? "" : "es"} analysed — results appear here once they've been played.`
              : "No matches analysed yet."}
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-md border border-border/50 py-2">
                <div className="text-lg font-bold tabular-nums">{pct(d.gemini.hitRate)}</div>
                <div className="text-[10px] text-muted-foreground uppercase">Gemini hit rate ({d.gemini.won}/{d.gemini.picks})</div>
              </div>
              <div className="rounded-md border border-border/50 py-2">
                <div className="text-lg font-bold tabular-nums">{pct(d.engine.hitRate)}</div>
                <div className="text-[10px] text-muted-foreground uppercase">Engine, same matches ({d.engine.won}/{d.engine.picks})</div>
              </div>
              <div className="rounded-md border border-border/50 py-2">
                <div className="text-lg font-bold tabular-nums">{d.bestBets.won}/{d.bestBets.bets}</div>
                <div className="text-[10px] text-muted-foreground uppercase">
                  Best bets won{d.bestBets.roi !== null ? ` · ROI ${(d.bestBets.roi * 100).toFixed(1)}%` : ""}
                </div>
              </div>
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[10px] uppercase text-muted-foreground text-left">
                  <th className="py-1">Market</th><th className="py-1 text-right">Gemini</th><th className="py-1 text-right">Engine</th>
                </tr>
              </thead>
              <tbody>
                {Object.entries(d.byMarket).map(([m, v]) => (
                  <tr key={m} className="border-t border-border/40">
                    <td className="py-1.5">{marketLabel(m)}</td>
                    <td className="py-1.5 text-right tabular-nums">{pct(v.gemini.hitRate)} <span className="text-muted-foreground">({v.gemini.picks})</span></td>
                    <td className="py-1.5 text-right tabular-nums">{v.engine.picks ? pct(v.engine.hitRate) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-[11px] text-muted-foreground">
              Calibration (Brier, lower is better): Gemini {d.gemini.brier?.toFixed(3) ?? "—"} · engine {d.engine.brier?.toFixed(3) ?? "—"}.
            </p>
          </>
        )}
        {d.learning && (
          <div className="rounded-md border border-violet-500/30 bg-violet-500/5 p-3 space-y-1.5">
            <div className="text-xs font-semibold">What Gemini has learned from its mistakes</div>
            <div className="text-[11px] text-muted-foreground">
              {d.learning.samples} graded picks · retrained {new Date(d.learning.trainedAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
              {" · "}corrections active: {d.learning.activeCorrections.length ? d.learning.activeCorrections.map(marketLabel).join(", ") : "none yet (needs ~40 graded picks per market)"}
            </div>
            {d.learning.lessons.length > 0 ? (
              <ul className="text-xs list-disc pl-4 space-y-0.5">
                {d.learning.lessons.map((l, i) => <li key={i}>{l}</li>)}
              </ul>
            ) : (
              <div className="text-xs text-muted-foreground">No clear biases found yet — lessons appear once enough picks are graded.</div>
            )}
            {d.learning.mistakes.length > 0 && (
              <details className="text-[11px] text-muted-foreground">
                <summary className="cursor-pointer">Recent confident misses it is told about</summary>
                <ul className="list-disc pl-4 mt-1 space-y-0.5">{d.learning.mistakes.map((m, i) => <li key={i}>{m}</li>)}</ul>
              </details>
            )}
            {d.learning.siteStats && d.learning.siteStats.length > 0 && (
              <div className="text-xs">
                <div className="font-semibold mt-1">Prediction sites — graded on real results</div>
                <table className="w-full mt-0.5">
                  <thead><tr className="text-[10px] uppercase text-muted-foreground text-left">
                    <th className="py-0.5">Site</th><th className="py-0.5 text-right">Winner right</th><th className="py-0.5 text-right">BTTS right</th>
                  </tr></thead>
                  <tbody>
                    {d.learning.siteStats.map(s => (
                      <tr key={s.site} className="border-t border-border/40">
                        <td className="py-1">{s.site}</td>
                        <td className="py-1 text-right tabular-nums">{s.winnerN ? `${Math.round(100 * s.winnerHit / s.winnerN)}% (${s.winnerN})` : "—"}</td>
                        <td className="py-1 text-right tabular-nums">{s.bttsN ? `${Math.round(100 * s.bttsHit / s.bttsN)}% (${s.bttsN})` : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="text-[10px] text-muted-foreground">
              These lessons go into Gemini&apos;s instructions every day, and its parlays use its probabilities after this correction.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
