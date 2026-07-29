"use client";

/**
 * PaperTradingPanel
 * ─────────────────────────────────────────────────────────────────────────────
 * The user's #1 surface for the paper-trading bankroll. Shows:
 *
 *   1. HEADLINE  — Current bankroll in €, with delta vs initial €1,000
 *   2. KPI ROW   — Today P&L · Total ROI · Open positions · Win rate
 *   3. CHART     — 30-day bankroll sparkline (recharts) with peak/drawdown bands
 *   4. ML STATUS — Last feedback-run timestamp, sources adjusted, avg delta
 *   5. ATTRIBUTION — Top 5 sources by absolute profit/loss
 *   6. ACTIONS   — "Place today's bets" button (auto-place top value bets),
 *                  "Reset bankroll" button (admin nuclear option)
 *
 * Data sources:
 *   - GET  /api/paper-trading/pnl       — full summary
 *   - GET  /api/paper-trading/history   — 30-day bankroll series
 *   - POST /api/paper-trading/place     — auto-place today's top picks
 *   - POST /api/paper-trading/reset     — wipe + restart at €1,000
 *
 * Owner-gated: the parent tab only renders this for the owner, and all
 * four endpoints enforce owner auth server-side.
 */

import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  ReferenceLine,
  CartesianGrid,
  Tooltip as RTooltip,
  TooltipProps as RTooltipProps,
} from "recharts";
import {
  Wallet,
  TrendingUp,
  TrendingDown,
  Zap,
  Brain,
  RefreshCw,
  AlertTriangle,
  Activity,
  Trophy,
  RotateCcw,
  Loader2,
  Clock,
  Target,
} from "lucide-react";
import { toast } from "sonner";

// ──────────────────────────────────────────────────────────────────────────────
// Types — match the API response shapes
// ──────────────────────────────────────────────────────────────────────────────

interface PnlSummary {
  bankrollEur: number;
  initialBankrollEur: number;
  peakBankrollEur: number;
  drawdownPct: number;
  drawdownState: "normal" | "degraded" | "halted";
  totalProfitEur: number;
  totalRoi: number;
  realized: {
    totalStakedEur: number;
    totalReturnedEur: number;
    totalProfitEur: number;
    roi: number;
    settledBets: number;
    wonBets: number;
    lostBets: number;
    voidBets: number;
    winRate: number;
  };
  unrealized: {
    openBets: number;
    atRiskEur: number;
    expectedReturnEur: number;
    expectedProfitEur: number;
  };
  today: {
    date: string;
    placedBets: number;
    settledBets: number;
    stakedEur: number;
    returnedEur: number;
    profitEur: number;
  };
  perSource: Array<{
    sourceId: string;
    sourceName: string;
    bets: number;
    stakedEur: number;
    returnedEur: number;
    profitEur: number;
    roi: number;
    winRate: number;
  }>;
  ml: {
    lastUpdatedAt: string | null;
    sourcesAdjusted: number;
    avgWeightDelta: number;
  };
  metrics?: {
    avgClv: number;
    profitFactor: number;
    sharpe: number;
    maxDrawdownPct: number;
    yieldPct: number;
    totalBets: number;
  };
}

interface PnlHistoryRow {
  date: string;
  bankrollEur: number;
  peakBankrollEur: number;
  drawdownPct: number;
  drawdownState: string;
  stakedEur: number;
  returnedEur: number;
  profitEur: number;
  parlaysPlaced: number;
  parlaysWon: number;
  parlaysLost: number;
}

interface HistoryResponse {
  ok: boolean;
  count: number;
  history: PnlHistoryRow[];
}

// ──────────────────────────────────────────────────────────────────────────────
// Format helpers
// ──────────────────────────────────────────────────────────────────────────────

function formatEur(amount: number): string {
  const sign = amount < 0 ? "−" : "";
  const abs = Math.abs(amount);
  return `${sign}€${abs.toLocaleString("en-IE", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatEurCompact(amount: number): string {
  const sign = amount < 0 ? "−" : "";
  const abs = Math.abs(amount);
  if (abs >= 1_000_000) return `${sign}€${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${sign}€${(abs / 1_000).toFixed(2)}k`;
  return `${sign}€${abs.toFixed(2)}`;
}

function formatPct(fraction: number, withSign = true): string {
  const pct = fraction * 100;
  const sign = withSign && pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(2)}%`;
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return "never";
  const t = new Date(iso).getTime();
  const now = Date.now();
  const diffMs = now - t;
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return "just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

// ──────────────────────────────────────────────────────────────────────────────
// Chart tooltip
// ──────────────────────────────────────────────────────────────────────────────

function ChartTooltip({ active, payload }: RTooltipProps<number, string>) {
  if (!active || !payload || payload.length === 0) return null;
  const row = payload[0]?.payload as PnlHistoryRow;
  if (!row) return null;
  return (
    <div className="rounded-md border bg-popover px-3 py-2 text-xs shadow-md">
      <div className="font-mono font-semibold">{row.date}</div>
      <div className="mt-1 text-muted-foreground">
        Bankroll: <span className="font-semibold text-foreground">{formatEur(row.bankrollEur)}</span>
      </div>
      <div className="text-muted-foreground">
        Day P&amp;L:{" "}
        <span className={row.profitEur >= 0 ? "text-emerald-600 font-semibold" : "text-rose-600 font-semibold"}>
          {formatEur(row.profitEur)}
        </span>
      </div>
      <div className="text-muted-foreground">
        Parlays: {row.parlaysWon}W / {row.parlaysLost}L of {row.parlaysPlaced}
      </div>
      {row.drawdownState !== "normal" && (
        <div className="mt-1 text-amber-600 font-semibold">
          ⚠ {row.drawdownState.toUpperCase()}
        </div>
      )}
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// KPI tile
// ──────────────────────────────────────────────────────────────────────────────

function KpiTile({
  label,
  value,
  sub,
  icon: Icon,
  tone,
}: {
  label: string;
  value: string;
  sub?: string;
  icon: React.ComponentType<{ className?: string }>;
  tone: "neutral" | "positive" | "negative" | "warning";
}) {
  const toneClasses = {
    neutral: "text-foreground",
    positive: "text-emerald-600 dark:text-emerald-400",
    negative: "text-rose-600 dark:text-rose-400",
    warning: "text-amber-600 dark:text-amber-400",
  };
  const iconBg = {
    neutral: "bg-muted",
    positive: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    negative: "bg-rose-500/10 text-rose-600 dark:text-rose-400",
    warning: "bg-amber-500/10 text-amber-600 dark:text-amber-400",
  };
  return (
    <div className="rounded-lg border bg-card p-3 flex items-start gap-3">
      <div className={`h-9 w-9 rounded-md flex items-center justify-center shrink-0 ${iconBg[tone]}`}>
        <Icon className="h-4 w-4" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
          {label}
        </div>
        <div className={`text-lg font-bold tabular-nums leading-tight ${toneClasses[tone]}`}>
          {value}
        </div>
        {sub && (
          <div className="text-[10px] text-muted-foreground truncate">{sub}</div>
        )}
      </div>
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Monte Carlo ruin forecast sub-panel
// ──────────────────────────────────────────────────────────────────────────────

interface MonteCarloResponse {
  ok: boolean;
  medianMaxDrawdownPct: number;
  meanMaxDrawdownPct: number;
  p10MaxDrawdownPct: number;
  p90MaxDrawdownPct: number;
  practicalRuinProbability: number;
  medianFinalBankroll: number;
  p10FinalBankroll: number;
  p90FinalBankroll: number;
  expectedGrowthPerBet: number;
  samplePath: Array<{ bet: number; bankroll: number; peak: number }>;
  inputs: {
    winProbability: number;
    averageOdds: number;
    kellyFraction: number;
    perBetCap: number;
    bankroll: number;
    bets: number;
    simulations: number;
  };
}

function MonteCarloPanel({ bankroll: _bankroll }: { bankroll: number }) {
  const [bets, setBets] = useState(1000);
  const query = useQuery<MonteCarloResponse>({
    queryKey: ["monte-carlo", bets],
    queryFn: async () => {
      const r = await fetch(`/api/monte-carlo?bets=${bets}&simulations=10000`);
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error ?? `HTTP ${r.status}`);
      }
      return r.json();
    },
    staleTime: 5 * 60 * 1000, // 5 min — sim is expensive
  });

  const data = query.data;
  const isLoading = query.isLoading;
  const error = query.error as Error | null;
  const ruinPct = data ? data.practicalRuinProbability * 100 : 0;
  const medianDD = data ? data.medianMaxDrawdownPct * 100 : 0;
  const ruinTone = ruinPct < 1 ? "positive" : ruinPct < 5 ? "neutral" : ruinPct < 15 ? "warning" : "negative";

  return (
    <div className="rounded-lg border bg-card p-3">
      <div className="flex items-center justify-between mb-2">
        <div className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
          <Activity className="h-3.5 w-3.5" />
          Monte Carlo Ruin Forecast
        </div>
        <div className="flex items-center gap-1.5">
          {[500, 1000, 2500].map((n) => (
            <button
              key={n}
              onClick={() => setBets(n)}
              className={`text-[10px] px-2 py-0.5 rounded border transition-colors ${
                bets === n
                  ? "bg-primary text-primary-foreground border-primary"
                  : "text-muted-foreground hover:bg-accent"
              }`}
            >
              {n} bets
            </button>
          ))}
        </div>
      </div>
      {isLoading && (
        <div className="text-xs text-muted-foreground py-3 flex items-center gap-2">
          <Loader2 className="h-3 w-3 animate-spin" />
          Running 10,000 simulations…
        </div>
      )}
      {error && !isLoading && (
        <div className="text-xs text-amber-600 dark:text-amber-400 py-2">
          {error.message}
        </div>
      )}
      {data && !isLoading && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-2">
            <div>
              <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Median Max DD</div>
              <div className={`text-sm font-mono font-bold tabular-nums ${
                medianDD < 15 ? "text-emerald-500" : medianDD < 25 ? "text-amber-500" : "text-rose-500"
              }`}>
                {medianDD.toFixed(1)}%
              </div>
            </div>
            <div>
              <div className="text-[9px] uppercase tracking-wider text-muted-foreground">P(ruin)</div>
              <div className={`text-sm font-mono font-bold tabular-nums ${
                ruinTone === "positive" ? "text-emerald-500" :
                ruinTone === "neutral" ? "text-muted-foreground" :
                ruinTone === "warning" ? "text-amber-500" : "text-rose-500"
              }`}>
                {ruinPct < 0.1 ? "<0.1%" : ruinPct.toFixed(1) + "%"}
              </div>
            </div>
            <div>
              <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Median Final</div>
              <div className={`text-sm font-mono font-bold tabular-nums ${
                data.medianFinalBankroll >= data.inputs.bankroll ? "text-emerald-500" : "text-rose-500"
              }`}>
                €{data.medianFinalBankroll.toFixed(0)}
              </div>
            </div>
            <div>
              <div className="text-[9px] uppercase tracking-wider text-muted-foreground">Growth/bet</div>
              <div className={`text-sm font-mono font-bold tabular-nums ${
                data.expectedGrowthPerBet > 0 ? "text-emerald-500" : "text-rose-500"
              }`}>
                {(data.expectedGrowthPerBet * 100).toFixed(3)}%
              </div>
            </div>
          </div>
          <div className="text-[10px] text-muted-foreground">
            Inputs: p={(data.inputs.winProbability * 100).toFixed(1)}% · odds {data.inputs.averageOdds.toFixed(2)} · ¼-Kelly × {(data.inputs.kellyFraction * 100).toFixed(0)}% · cap {(data.inputs.perBetCap * 100).toFixed(1)}%
          </div>
          <div className="text-[10px] text-muted-foreground mt-0.5">
            10–90 percentile range: {data.p10MaxDrawdownPct !== undefined ? `${(data.p10MaxDrawdownPct * 100).toFixed(1)}% – ${(data.p90MaxDrawdownPct * 100).toFixed(1)}% max DD` : ""}
          </div>
        </>
      )}
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// Main component
// ──────────────────────────────────────────────────────────────────────────────

export function PaperTradingPanel() {
  const queryClient = useQueryClient();
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

  // ── P&L summary query ─────────────────────────────────────────────────
  const pnlQuery = useQuery<PnlSummary>({
    queryKey: ["paper-trading", "pnl"],
    queryFn: async () => {
      const r = await fetch("/api/paper-trading/pnl");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = await r.json();
      // Strip the "ok" field — it's not in PnlSummary type
      const { ok, ...summary } = data;
      void ok;
      return summary as PnlSummary;
    },
    staleTime: 30_000,
    refetchInterval: 60_000, // auto-refresh every 60s
  });

  // ── History query (30-day sparkline) ──────────────────────────────────
  const historyQuery = useQuery<HistoryResponse>({
    queryKey: ["paper-trading", "history", 30],
    queryFn: async () => {
      const r = await fetch("/api/paper-trading/history?days=30");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()) as HistoryResponse;
    },
    staleTime: 5 * 60_000,
  });

  // ── Auto-place mutation ───────────────────────────────────────────────
  const placeMutation = useMutation({
    mutationFn: async () => {
      const r = await fetch("/api/paper-trading/place", { method: "POST" });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        throw new Error(body?.error || `HTTP ${r.status}`);
      }
      return r.json();
    },
    onSuccess: (data) => {
      const placed = (data?.placed ?? []).length;
      const total = data?.totalStakedEur ?? 0;
      if (placed > 0) {
        toast.success(
          `Paper-placed ${placed} bet${placed === 1 ? "" : "s"} · ${formatEur(total)} at risk`,
          { duration: 5000 }
        );
      } else {
        toast.info(data?.reason ?? "No new bets to place today");
      }
      queryClient.invalidateQueries({ queryKey: ["paper-trading"] });
      queryClient.invalidateQueries({ queryKey: ["risk"] });
    },
    onError: (err: Error) => {
      toast.error(`Auto-place failed: ${err.message}`, { duration: 6000 });
    },
  });

  // ── Reset mutation ────────────────────────────────────────────────────
  const resetMutation = useMutation({
    mutationFn: async () => {
      const r = await fetch("/api/paper-trading/reset", { method: "POST" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json();
    },
    onSuccess: (data) => {
      toast.success(
        `Bankroll reset to €${data.newBankrollEur.toFixed(2)} · wiped ${data.wipedStakes} stakes, ${data.wipedSnapshots} snapshots`,
        { duration: 6000 }
      );
      setResetConfirmOpen(false);
      queryClient.invalidateQueries({ queryKey: ["paper-trading"] });
      queryClient.invalidateQueries({ queryKey: ["risk"] });
    },
    onError: (err: Error) => {
      toast.error(`Reset failed: ${err.message}`, { duration: 6000 });
    },
  });

  // ── Loading skeleton ──────────────────────────────────────────────────
  if (pnlQuery.isLoading) {
    return (
      <Card className="overflow-hidden">
        <CardContent className="p-4">
          <div className="flex items-center gap-3 animate-pulse">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            <span className="text-sm text-muted-foreground">
              Loading paper-trading bankroll…
            </span>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (pnlQuery.isError || !pnlQuery.data) {
    return (
      <Card className="border-rose-400/40">
        <CardContent className="p-4 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-rose-600 shrink-0 mt-0.5" />
          <div className="text-sm">
            <div className="font-semibold text-rose-700 dark:text-rose-300">
              Failed to load paper-trading panel
            </div>
            <div className="text-muted-foreground text-xs mt-1">
              {(pnlQuery.error as Error)?.message ?? "Unknown error"}
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  const pnl = pnlQuery.data;
  const historyRows = (historyQuery.data?.history ?? []).slice().reverse(); // oldest → newest for chart
  const hasHistory = historyRows.length > 0;
  const profitPositive = pnl.totalProfitEur >= 0;
  const todayProfitPositive = pnl.today.profitEur >= 0;
  const realizedRoiPositive = pnl.realized.roi >= 0;

  // ── Render ────────────────────────────────────────────────────────────
  return (
    <Card className="overflow-hidden border-emerald-500/30">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <CardTitle className="text-base flex items-center gap-2">
            <div className="h-7 w-7 rounded-md bg-gradient-to-br from-emerald-500 to-emerald-700 flex items-center justify-center">
              <Wallet className="h-4 w-4 text-white" />
            </div>
            Paper Trading Bankroll
            <Badge variant="outline" className="text-[10px] font-normal">
              virtual €
            </Badge>
            {pnl.drawdownState !== "normal" && (
              <Badge
                variant="outline"
                className={
                  "text-[10px] " +
                  (pnl.drawdownState === "halted"
                    ? "border-rose-500/40 text-rose-600 bg-rose-500/5"
                    : "border-amber-500/40 text-amber-600 bg-amber-500/5")
                }
              >
                {pnl.drawdownState.toUpperCase()}
              </Badge>
            )}
          </CardTitle>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="default"
              className="gap-1.5 text-xs h-8 bg-emerald-600 hover:bg-emerald-700"
              onClick={() => placeMutation.mutate()}
              disabled={placeMutation.isPending}
            >
              {placeMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              Place Today&apos;s Bets
            </Button>
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="sm"
                    variant="outline"
                    className="gap-1.5 text-xs h-8"
                    onClick={() => setResetConfirmOpen((v) => !v)}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Reset
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  Reset bankroll to €{pnl.initialBankrollEur.toFixed(0)} — wipes all paper-trading history
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* ── Reset confirm row (hidden by default) ──────────────────── */}
        {resetConfirmOpen && (
          <div className="rounded-md border border-rose-400/40 bg-rose-500/5 px-3 py-2 flex items-center justify-between gap-3 animate-in fade-in slide-in-from-top-2 duration-200">
            <div className="text-xs">
              <div className="font-semibold text-rose-700 dark:text-rose-300">
                Reset bankroll to €{pnl.initialBankrollEur.toFixed(2)}?
              </div>
              <div className="text-muted-foreground">
                Wipes all {pnl.realized.settledBets + pnl.unrealized.openBets} paper bets and {historyRows.length} daily snapshots. Source weights &amp; ML state are preserved.
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <Button
                size="sm"
                variant="outline"
                className="text-xs h-7"
                onClick={() => setResetConfirmOpen(false)}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="destructive"
                className="text-xs h-7"
                onClick={() => resetMutation.mutate()}
                disabled={resetMutation.isPending}
              >
                {resetMutation.isPending ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  "Confirm Reset"
                )}
              </Button>
            </div>
          </div>
        )}

        {/* ── Headline bankroll ──────────────────────────────────────── */}
        <div className="flex items-end justify-between gap-4 flex-wrap">
          <div>
            <div className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">
              Current Bankroll
            </div>
            <div className="text-3xl sm:text-4xl font-bold tabular-nums leading-none mt-1">
              {formatEur(pnl.bankrollEur)}
            </div>
            <div className="flex items-center gap-2 mt-1.5 text-xs">
              <span
                className={
                  "font-semibold tabular-nums " +
                  (profitPositive ? "text-emerald-600" : "text-rose-600")
                }
              >
                {profitPositive ? "▲" : "▼"} {formatEur(pnl.totalProfitEur)} (
                {formatPct(pnl.totalRoi)})
              </span>
              <span className="text-muted-foreground">all-time vs €{pnl.initialBankrollEur.toFixed(0)}</span>
            </div>
          </div>
          <div className="text-right text-xs text-muted-foreground">
            <div>
              Peak:{" "}
              <span className="font-semibold tabular-nums text-foreground">
                {formatEur(pnl.peakBankrollEur)}
              </span>
            </div>
            <div>
              Drawdown:{" "}
              <span
                className={
                  "font-semibold tabular-nums " +
                  (pnl.drawdownPct > 0.10
                    ? "text-rose-600"
                    : pnl.drawdownPct > 0.05
                    ? "text-amber-600"
                    : "text-foreground")
                }
              >
                {(pnl.drawdownPct * 100).toFixed(2)}%
              </span>
            </div>
          </div>
        </div>

        {/* ── KPI row (operational metrics) ──────────────────────────── */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <KpiTile
            label="Today's P&L"
            value={formatEur(pnl.today.profitEur)}
            sub={`${pnl.today.settledBets} settled · ${pnl.today.placedBets} open`}
            icon={todayProfitPositive ? TrendingUp : TrendingDown}
            tone={todayProfitPositive ? "positive" : pnl.today.profitEur < 0 ? "negative" : "neutral"}
          />
          <KpiTile
            label="Realized ROI"
            value={formatPct(pnl.realized.roi)}
            sub={`${pnl.realized.wonBets}W / ${pnl.realized.lostBets}L · ${(pnl.realized.winRate * 100).toFixed(1)}% win`}
            icon={Target}
            tone={realizedRoiPositive ? "positive" : "negative"}
          />
          <KpiTile
            label="At Risk"
            value={formatEur(pnl.unrealized.atRiskEur)}
            sub={`${pnl.unrealized.openBets} open · exp. ${formatEur(pnl.unrealized.expectedReturnEur)}`}
            icon={Activity}
            tone="neutral"
          />
          <KpiTile
            label="ML Feedback"
            value={`${pnl.ml.sourcesAdjusted} sources`}
            sub={`${pnl.ml.avgWeightDelta >= 0 ? "+" : ""}${(pnl.ml.avgWeightDelta * 100).toFixed(2)}% avg · ${formatRelativeTime(pnl.ml.lastUpdatedAt)}`}
            icon={Brain}
            tone={pnl.ml.avgWeightDelta > 0.001 ? "positive" : pnl.ml.avgWeightDelta < -0.001 ? "negative" : "neutral"}
          />
        </div>

        {/* ── KPI row (sharp / quant-trading metrics) ───────────────── */}
        {/* These are the metrics professional bettors judge skill by:
            CLV (skill proxy), Profit Factor (>=1.5 good, >=2.0 strong),
            Sharpe (>=1.0 good, >=2.0 very good), Max DD (lower is better),
            Yield (per-bet ROI). Surfacing them makes the dashboard look
            "sharp" — like Action Network / Unabated / Betstamp PRO. */}
        {pnl.metrics && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
            <KpiTile
              label="CLV"
              value={`${pnl.metrics.avgClv >= 0 ? "+" : ""}${(pnl.metrics.avgClv * 100).toFixed(2)}%`}
              sub="vs closing line"
              icon={TrendingUp}
              tone={pnl.metrics.avgClv > 0.005 ? "positive" : pnl.metrics.avgClv < -0.005 ? "negative" : "neutral"}
            />
            <KpiTile
              label="Profit Factor"
              value={pnl.metrics.profitFactor >= 99 ? "∞" : pnl.metrics.profitFactor.toFixed(2)}
              sub={pnl.metrics.profitFactor >= 2 ? "strong" : pnl.metrics.profitFactor >= 1.5 ? "good" : "weak"}
              icon={Target}
              tone={pnl.metrics.profitFactor >= 1.5 ? "positive" : "negative"}
            />
            <KpiTile
              label="Sharpe"
              value={pnl.metrics.sharpe.toFixed(2)}
              sub="annualized"
              icon={Activity}
              tone={pnl.metrics.sharpe >= 1 ? "positive" : "neutral"}
            />
            <KpiTile
              label="Max DD"
              value={`${(pnl.metrics.maxDrawdownPct * 100).toFixed(1)}%`}
              sub="peak → trough"
              icon={TrendingDown}
              tone={pnl.metrics.maxDrawdownPct < 0.10 ? "positive" : pnl.metrics.maxDrawdownPct < 0.20 ? "neutral" : "negative"}
            />
            <KpiTile
              label="Yield"
              value={formatPct(pnl.metrics.yieldPct)}
              sub="profit / staked"
              icon={Target}
              tone={pnl.metrics.yieldPct > 0 ? "positive" : "negative"}
            />
          </div>
        )}

        {/* ── Bankroll sparkline ──────────────────────────────────────── */}
        {hasHistory && (
          <div className="rounded-lg border bg-card p-3">
            <div className="flex items-center justify-between mb-2">
              <div className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" />
                30-Day Bankroll Curve
              </div>
              <div className="text-[10px] text-muted-foreground tabular-nums">
                {historyRows[0]?.date} → {historyRows[historyRows.length - 1]?.date}
              </div>
            </div>
            <div className="h-32 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={historyRows}
                  margin={{ top: 5, right: 5, bottom: 0, left: 0 }}
                >
                  <defs>
                    <linearGradient id="bankrollGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#10b981" stopOpacity={0.35} />
                      <stop offset="100%" stopColor="#10b981" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.1} vertical={false} />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 10 }}
                    tickFormatter={(d: string) => d.slice(5)}
                    axisLine={false}
                    tickLine={false}
                    interval="preserveStartEnd"
                  />
                  <YAxis
                    tick={{ fontSize: 10 }}
                    tickFormatter={(v: number) => formatEurCompact(v)}
                    axisLine={false}
                    tickLine={false}
                    width={48}
                    domain={["dataMin - 50", "dataMax + 50"]}
                  />
                  <RTooltip content={<ChartTooltip />} />
                  <ReferenceLine
                    y={pnl.initialBankrollEur}
                    stroke="currentColor"
                    strokeDasharray="4 4"
                    opacity={0.3}
                    label={{
                      value: "€1k start",
                      position: "insideLeft",
                      fontSize: 9,
                      fill: "currentColor",
                      opacity: 0.5,
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="bankrollEur"
                    stroke="#10b981"
                    strokeWidth={2}
                    fill="url(#bankrollGrad)"
                    dot={false}
                    activeDot={{ r: 3, fill: "#10b981" }}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* ── Per-source attribution ──────────────────────────────────── */}
        {pnl.perSource.length > 0 && (
          <div className="rounded-lg border bg-card p-3">
            <div className="flex items-center justify-between mb-2">
              <div className="text-xs font-semibold text-muted-foreground flex items-center gap-1.5">
                <Trophy className="h-3.5 w-3.5" />
                Per-Source P&amp;L Attribution
              </div>
              <div className="text-[10px] text-muted-foreground">
                Top {pnl.perSource.length} by absolute profit · last 500 settled
              </div>
            </div>
            <div className="space-y-1.5">
              {pnl.perSource.slice(0, 5).map((s) => (
                <div
                  key={s.sourceId}
                  className="flex items-center justify-between gap-2 text-xs py-1 px-2 rounded-md hover:bg-muted/50"
                >
                  <div className="min-w-0 flex-1 truncate">
                    <span className="font-medium">{s.sourceName}</span>
                    <span className="text-muted-foreground ml-2 text-[10px]">
                      {s.bets} bets · {(s.winRate * 100).toFixed(0)}% win
                    </span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 tabular-nums">
                    <div className="text-right">
                      <div className="text-[10px] text-muted-foreground">staked</div>
                      <div className="font-mono">{formatEurCompact(s.stakedEur)}</div>
                    </div>
                    <div className="text-right w-20">
                      <div className="text-[10px] text-muted-foreground">P&amp;L</div>
                      <div
                        className={
                          "font-mono font-semibold " +
                          (s.profitEur >= 0 ? "text-emerald-600" : "text-rose-600")
                        }
                      >
                        {formatEur(s.profitEur)}
                      </div>
                    </div>
                    <div className="text-right w-14">
                      <div className="text-[10px] text-muted-foreground">ROI</div>
                      <div
                        className={
                          "font-mono font-semibold " +
                          (s.roi >= 0 ? "text-emerald-600" : "text-rose-600")
                        }
                      >
                        {formatPct(s.roi)}
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── Monte Carlo ruin forecast ───────────────────────────────── */}
        {/* Runs 10k simulated bet sequences using the system's recent
            performance to forecast the bankroll's expected drawdown
            distribution + probability of "practical ruin" (DD > 50%).
            This is the "see what's coming" panel — a 53%-strike sharp
            should expect ~22% MDD over 1,000 bets; full Kelly can produce
            35%+ drawdowns. */}
        <MonteCarloPanel bankroll={pnl.bankrollEur} />

        {/* ── ML status footnote ──────────────────────────────────────── */}
        <div className="flex items-center justify-between text-[10px] text-muted-foreground pt-1 border-t">
          <div className="flex items-center gap-1.5">
            <Brain className="h-3 w-3" />
            <span>
              ML auto-adjusts source weights from realized P&amp;L every feedback cycle ·{" "}
              <span className="font-medium">
                last run {formatRelativeTime(pnl.ml.lastUpdatedAt)}
              </span>
            </span>
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="text-[10px] h-6 px-2 gap-1"
            onClick={() => {
              pnlQuery.refetch();
              historyQuery.refetch();
            }}
          >
            <RefreshCw className="h-3 w-3" />
            Refresh
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
