"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Brain } from "lucide-react";
import { cn } from "@/lib/utils";

type MarketRow = {
  market: string;
  label: string;
  picks: number;
  hitRate: number;
  claimed: number;
  brierRaw: number;
  brierLearned: number;
  improvement: number;
  holdoutPicks: number;
  active: boolean;
  trust: "high" | "medium" | "low" | "learning";
  leaguesAdjusted: number;
  overconfident: { band: string; n: number; claimed: number; actual: number }[];
};

type Resp = {
  ok: boolean;
  message?: string;
  trainedAt?: string;
  samples?: number;
  skipped?: number;
  halfLifeDays?: number;
  activeMarkets?: number;
  markets?: MarketRow[];
};

const pct = (x: number) => `${Math.round(x * 100)}%`;

const TRUST: Record<MarketRow["trust"], string> = {
  high: "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
  medium: "bg-sky-500/15 text-sky-600 dark:text-sky-400",
  low: "bg-rose-500/15 text-rose-600 dark:text-rose-400",
  learning: "bg-muted text-muted-foreground",
};

/**
 * Self-learning model panel — what the site has learned from past picks.
 * Data from /api/learning (lib/learning/outcome-model).
 */
export function LearningPanel() {
  const [data, setData] = useState<Resp | null>(null);
  useEffect(() => {
    fetch("/api/learning")
      .then(r => r.json())
      .then(setData)
      .catch(() => setData({ ok: false, message: "Could not load the learning model." }));
  }, []);

  const mistakes = (data?.markets ?? []).flatMap(m => m.overconfident.map(o => ({ ...o, label: m.label })))
    .sort((a, b) => (b.claimed - b.actual) - (a.claimed - a.actual))
    .slice(0, 5);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          <Brain className="h-4 w-4 text-violet-500" />
          Self-learning model
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          Learns from every settled pick how much each market's predictions can be trusted, and corrects them.
          A correction is only switched on when it predicted unseen recent results better than the raw engine.
          Retrained every night after results come in; recent results count more.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        {!data && <div className="text-sm text-muted-foreground">Loading…</div>}
        {data && !data.ok && <div className="text-sm text-muted-foreground">{data.message}</div>}
        {data?.ok && (
          <>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-md border border-border/50 py-2">
                <div className="text-lg font-bold tabular-nums">{data.samples?.toLocaleString()}</div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wide">settled picks learned from</div>
              </div>
              <div className="rounded-md border border-border/50 py-2">
                <div className="text-lg font-bold tabular-nums">{data.activeMarkets}/{data.markets?.length}</div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wide">markets corrected</div>
              </div>
              <div className="rounded-md border border-border/50 py-2">
                <div className="text-sm font-bold tabular-nums">
                  {data.trainedAt ? new Date(data.trainedAt).toLocaleString([], { dateStyle: "short", timeStyle: "short" }) : "—"}
                </div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wide">last trained</div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[10px] uppercase tracking-wide text-muted-foreground text-left">
                    <th className="py-1 pr-2">Market</th>
                    <th className="py-1 px-2 text-right">Picks</th>
                    <th className="py-1 px-2 text-right" title="Average win chance the engine claimed">Claimed</th>
                    <th className="py-1 px-2 text-right" title="Share of picks that actually won">Won</th>
                    <th className="py-1 px-2 text-right" title="Prediction error on unseen recent picks (Brier, lower is better): engine → after learning">Error on new picks</th>
                    <th className="py-1 pl-2 text-right">Trust</th>
                  </tr>
                </thead>
                <tbody>
                  {data.markets?.map(m => (
                    <tr key={m.market} className="border-t border-border/40">
                      <td className="py-1.5 pr-2 font-medium">
                        {m.label}
                        {m.active && <span className="ml-1 text-[9px] font-bold text-violet-500">AI ON</span>}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums">{m.picks}</td>
                      <td className="py-1.5 px-2 text-right tabular-nums">{pct(m.claimed)}</td>
                      <td className={cn("py-1.5 px-2 text-right tabular-nums font-semibold",
                        m.hitRate < m.claimed - 0.05 ? "text-rose-500" : m.hitRate > m.claimed + 0.05 ? "text-emerald-500" : "")}>
                        {pct(m.hitRate)}
                      </td>
                      <td className="py-1.5 px-2 text-right tabular-nums">
                        {m.holdoutPicks > 0 ? (
                          <>
                            {m.brierRaw.toFixed(3)} → <span className={m.active ? "text-emerald-500 font-semibold" : ""}>{m.brierLearned.toFixed(3)}</span>
                            {m.active && <span className="text-[10px] text-emerald-500 ml-1">−{m.improvement}%</span>}
                          </>
                        ) : <span className="text-muted-foreground">needs more picks</span>}
                      </td>
                      <td className="py-1.5 pl-2 text-right">
                        <span className={cn("text-[10px] font-semibold uppercase px-1.5 py-0.5 rounded", TRUST[m.trust])}>{m.trust}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {mistakes.length > 0 && (
              <div>
                <div className="text-xs font-semibold mb-1">Biggest past mistakes it now corrects</div>
                <ul className="space-y-1">
                  {mistakes.map((o, i) => (
                    <li key={i} className="text-xs text-muted-foreground">
                      <span className="text-foreground font-medium">{o.label}</span>, picks rated {o.band}: claimed {pct(o.claimed)},
                      won <span className="text-rose-500 font-semibold">{pct(o.actual)}</span> ({o.n} picks)
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-[11px] text-muted-foreground">
              On match cards, the <span className="text-violet-500 font-semibold">AI</span> column is the corrected win chance.
              AI VALUE = still good value after correction; AI CAUTION = the engine has been over-confident on picks like this.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
