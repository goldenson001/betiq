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
          Every Gemini analysis is frozen at kick-off and graded against the real result, next to our own engine on the same matches.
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
      </CardContent>
    </Card>
  );
}
