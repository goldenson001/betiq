"use client";

import { useQuery } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { TrendingUp, TrendingDown, Trophy, Brain } from "lucide-react";
import { cn } from "@/lib/utils";

interface TierRow {
  tier: string;
  label: string;
  total: number;
  won: number;
  lost: number;
  winRate: number;
  staked: number;
  returned: number;
  netPnl: number;
  roi: number;
}

interface HistoryResponse {
  ok: boolean;
  tiers: TierRow[];
  overall: {
    total: number;
    won: number;
    lost: number;
    winRate: number;
    staked: number;
    returned: number;
    netPnl: number;
    roi: number;
  };
}

/**
 * Parlay Performance Summary
 * ──────────────────────────
 * Surfaces the historical ROI per parlay tier so the user can see at a glance
 * which tiers are profitable and which are losing money. Mounted at the top
 * of the Parlays tab.
 *
 * The summary is read-only — it doesn't affect parlay building. It exists to
 * address the user's review: "going through all the past ML record i think
 * there should be something you should like to adjust most especially when it
 * comes to the parlays. The parlay record isn't looking ok at all."
 */
export function ParlayHistorySummary() {
  const q = useQuery<HistoryResponse>({
    queryKey: ["parlay-history"],
    queryFn: async () => {
      const r = await fetch("/api/parlays/history");
      if (!r.ok) throw new Error("Failed to load parlay history");
      return r.json() as Promise<HistoryResponse>;
    },
    staleTime: 60_000, // 1 min — historical data doesn't change fast
  });

  if (q.isLoading) {
    return (
      <Card>
        <CardContent className="py-4 text-center text-xs text-muted-foreground">
          Loading parlay history…
        </CardContent>
      </Card>
    );
  }
  if (q.isError || !q.data) {
    return (
      <Card>
        <CardContent className="py-4 text-center text-xs text-muted-foreground">
          Parlay history unavailable.
        </CardContent>
      </Card>
    );
  }
  if (q.data.overall.total === 0) {
    return (
      <Card>
        <CardContent className="py-4 text-center text-xs text-muted-foreground">
          No settled parlays yet — historical ROI will appear here once parlays
          start being evaluated.
        </CardContent>
      </Card>
    );
  }

  const o = q.data.overall;
  const profitable = o.netPnl >= 0;

  return (
    <Card className="border-blue-500/30 bg-blue-500/5">
      <CardContent className="py-3 space-y-3">
        {/* Header + overall summary */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-1.5">
            <Brain className="h-4 w-4 text-blue-500" />
            <h3 className="text-xs font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-300">
              Parlay Performance (all-time)
            </h3>
            <span className="text-[10px] text-blue-700/70 dark:text-blue-300/70">
              · {o.total} settled · {o.won}W / {o.lost}L
            </span>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <div>
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Win rate</span>
              <div className="font-mono font-bold">{(o.winRate * 100).toFixed(1)}%</div>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Net P&amp;L</span>
              <div
                className={cn(
                  "font-mono font-bold flex items-center gap-1",
                  profitable ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                )}
              >
                {profitable ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />}
                {profitable ? "+" : ""}
                {(o.netPnl * 100).toFixed(2)}%
              </div>
            </div>
            <div>
              <span className="text-[10px] uppercase tracking-wider text-muted-foreground">ROI</span>
              <div
                className={cn(
                  "font-mono font-bold",
                  o.roi >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                )}
              >
                {o.roi >= 0 ? "+" : ""}
                {(o.roi * 100).toFixed(1)}%
              </div>
            </div>
          </div>
        </div>

        {/* Per-tier breakdown — only render if we have at least 2 tiers */}
        {q.data.tiers.length >= 2 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 pt-2 border-t border-blue-500/20">
            {q.data.tiers.map((t) => {
              const tierProfit = t.netPnl >= 0;
              return (
                <div
                  key={t.tier}
                  className="rounded border border-border/40 bg-background/60 p-2 space-y-1"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[10px] font-semibold uppercase tracking-wider truncate" title={t.label}>
                      {t.label}
                    </span>
                    {t.total >= 5 && (
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[8px] h-3.5 px-1 font-mono font-bold",
                          tierProfit
                            ? "border-emerald-400 text-emerald-600 dark:text-emerald-300"
                            : "border-rose-400 text-rose-600 dark:text-rose-300"
                        )}
                      >
                        {t.roi >= 0 ? "+" : ""}
                        {(t.roi * 100).toFixed(0)}%
                      </Badge>
                    )}
                  </div>
                  <div className="text-[10px] text-muted-foreground font-mono">
                    {t.won}W / {t.lost}L · {(t.winRate * 100).toFixed(0)}% WR
                  </div>
                  <div
                    className={cn(
                      "text-[10px] font-mono font-semibold",
                      tierProfit ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                    )}
                  >
                    {tierProfit ? "+" : ""}
                    {(t.netPnl * 100).toFixed(2)}% P&amp;L
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Strategy note */}
        <div className="text-[10px] text-muted-foreground italic pt-1 flex items-center gap-1">
          <Trophy className="h-3 w-3 shrink-0" />
          <span>
            v3.1 strategy: 4 focused tiers (Safe Double, Value Double, Safe Treble, BTTS+Win Value)
            with aggressive probability haircut + A+ grade match overlap. Lottery tiers retired.
            BTTS+Win Value = 1 high-odds BTTS+Win leg + 1 safe anchor for capital-safe upside.
          </span>
        </div>
      </CardContent>
    </Card>
  );
}
