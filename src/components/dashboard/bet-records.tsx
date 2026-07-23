"use client";

/**
 * BetRecords
 * ─────────────────────────────────────────────────────────────────────────────
 * Owner-private "Keep Records + Periodic Review" view (the user explicitly
 * asked for this). Surfaces the stake ledger across multiple segment
 * dimensions so the operator can spot strengths and weaknesses:
 *
 *   - By Market  → "we win on 1X2 but lose on corners_ou"
 *   - By League  → "we're profitable on EPL but bleeding on Brasileirão"
 *   - By Tier    → "safest parlays print money, mega-odds lose money"
 *   - By Month   → "March was great, April was a disaster"
 *
 * Data source: GET /api/stakes?segment=<dimension>&startDate=...&endDate=...
 *
 * Each segment row shows: totalStakes, winRate, totalStaked, totalProfit,
 * realizedRoi, meanCombinedOdds. Strengths (positive ROI + ≥5 settled stakes)
 * are highlighted in green; weaknesses (negative ROI + ≥5 settled) in red.
 *
 * A date-range filter lets the operator slice any window. A CSV export button
 * is included so records can be pulled into a spreadsheet for deeper review.
 */

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  TrendingUp,
  TrendingDown,
  Download,
  BookOpen,
  Calendar,
  Trophy,
  Target,
  BarChart3,
} from "lucide-react";

type Segment = "market" | "league" | "tier" | "month";

interface SegmentRow {
  segment: string;
  totalStakes: number;
  settledStakes: number;
  wonStakes: number;
  lostStakes: number;
  voidStakes: number;
  winRate: number;
  totalStaked: number;
  totalReturned: number;
  totalProfit: number;
  realizedRoi: number;
  meanCombinedOdds: number;
}

interface SegmentResponse {
  mode: "segment";
  dimension: Segment;
  startDate: string | null;
  endDate: string | null;
  segments: SegmentRow[];
}

const SEGMENT_OPTIONS: Array<{ value: Segment; label: string; icon: typeof BookOpen }> = [
  { value: "market", label: "By Market", icon: Target },
  { value: "league", label: "By League", icon: Trophy },
  { value: "tier", label: "By Tier", icon: BarChart3 },
  { value: "month", label: "By Month", icon: Calendar },
];

function formatPct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

function formatMoney(n: number): string {
  const sign = n < 0 ? "-" : "";
  return `${sign}${Math.abs(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Classify a segment row as strength / weakness / neutral based on sample
 * size + ROI. We require ≥5 settled stakes before flagging — otherwise the
 * noise from one lucky/unlucky result dominates.
 */
function classifyRow(row: SegmentRow): "strength" | "weakness" | "neutral" {
  if (row.settledStakes < 5) return "neutral";
  if (row.realizedRoi >= 0.05) return "strength";  // +5% ROI
  if (row.realizedRoi <= -0.10) return "weakness"; // -10% ROI
  return "neutral";
}

export function BetRecords() {
  const [segment, setSegment] = useState<Segment>("market");
  // Default to last 90 days so the operator sees meaningful data on first load
  const today = new Date();
  const ninetyAgo = new Date(today.getTime() - 90 * 24 * 60 * 60 * 1000);
  const [startDate, setStartDate] = useState(ninetyAgo.toISOString().slice(0, 10));
  const [endDate, setEndDate] = useState(today.toISOString().slice(0, 10));

  const query = useQuery({
    queryKey: ["bet-records", segment, startDate, endDate],
    queryFn: async () => {
      const params = new URLSearchParams({
        segment,
        startDate,
        endDate,
      });
      const res = await fetch(`/api/stakes?${params.toString()}`);
      if (!res.ok) throw new Error(`Failed: ${res.status}`);
      return (await res.json()) as SegmentResponse;
    },
    staleTime: 60_000,
  });

  const rows = query.data?.segments ?? [];

  // Aggregate totals across all segments for the headline summary
  const totals = rows.reduce(
    (acc, r) => {
      acc.totalStakes += r.totalStakes;
      acc.settledStakes += r.settledStakes;
      acc.wonStakes += r.wonStakes;
      acc.lostStakes += r.lostStakes;
      acc.totalStaked += r.totalStaked;
      acc.totalReturned += r.totalReturned;
      acc.totalProfit += r.totalProfit;
      return acc;
    },
    { totalStakes: 0, settledStakes: 0, wonStakes: 0, lostStakes: 0, totalStaked: 0, totalReturned: 0, totalProfit: 0 }
  );
  const overallWinRate = totals.settledStakes > 0 ? totals.wonStakes / totals.settledStakes : 0;
  const overallRoi = totals.totalStaked > 0 ? totals.totalProfit / totals.totalStaked : 0;

  // Identify strengths + weaknesses for the "Insights" panel
  const strengths = rows
    .filter((r) => classifyRow(r) === "strength")
    .sort((a, b) => b.realizedRoi - a.realizedRoi);
  const weaknesses = rows
    .filter((r) => classifyRow(r) === "weakness")
    .sort((a, b) => a.realizedRoi - b.realizedRoi);

  // CSV export — let the operator pull records into a spreadsheet
  function exportCsv() {
    if (rows.length === 0) return;
    const header = "Segment,TotalStakes,SettledStakes,WonStakes,LostStakes,VoidStakes,WinRate,TotalStaked,TotalReturned,TotalProfit,RealizedRoi,MeanCombinedOdds";
    const lines = rows.map((r) =>
      [
        `"${r.segment}"`,
        r.totalStakes,
        r.settledStakes,
        r.wonStakes,
        r.lostStakes,
        r.voidStakes,
        r.winRate.toFixed(4),
        r.totalStaked.toFixed(2),
        r.totalReturned.toFixed(2),
        r.totalProfit.toFixed(2),
        r.realizedRoi.toFixed(4),
        r.meanCombinedOdds.toFixed(3),
      ].join(",")
    );
    const csv = [header, ...lines].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `bet-records-${segment}-${startDate}-to-${endDate}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-4">
      {/* Filters */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <BookOpen className="h-4 w-4" />
            Bet Records Review
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Segment by</label>
              <Select value={segment} onValueChange={(v) => setSegment(v as Segment)}>
                <SelectTrigger className="h-9">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SEGMENT_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      <span className="flex items-center gap-2">
                        <opt.icon className="h-3.5 w-3.5" />
                        {opt.label}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">Start date</label>
              <Input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="h-9"
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">End date</label>
              <Input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="h-9"
              />
            </div>
          </div>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <p className="text-xs text-muted-foreground">
              Showing {rows.length} {segment} segments · {totals.settledStakes} settled stakes · {formatPct(overallWinRate)} win rate · {formatPct(overallRoi)} ROI
            </p>
            <Button variant="outline" size="sm" onClick={exportCsv} disabled={rows.length === 0}>
              <Download className="h-3.5 w-3.5 mr-1.5" />
              Export CSV
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* Strengths / Weaknesses insights */}
      {(strengths.length > 0 || weaknesses.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {strengths.length > 0 && (
            <Card className="border-emerald-400/40 bg-emerald-500/5">
              <CardContent className="p-3 sm:p-4">
                <div className="flex items-center gap-2 mb-2">
                  <TrendingUp className="h-4 w-4 text-emerald-600 dark:text-emerald-300" />
                  <h4 className="text-sm font-semibold text-emerald-900 dark:text-emerald-100">
                    Strengths (≥5 stakes, ROI ≥ +5%)
                  </h4>
                </div>
                <ul className="space-y-1.5 text-xs">
                  {strengths.slice(0, 5).map((s) => (
                    <li key={s.segment} className="flex items-center justify-between gap-2">
                      <span className="font-medium truncate">{s.segment}</span>
                      <span className="text-emerald-700 dark:text-emerald-300 font-mono">
                        +{formatPct(s.realizedRoi)} ROI · {s.settledStakes} settled · {formatPct(s.winRate)} win
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
          {weaknesses.length > 0 && (
            <Card className="border-rose-400/40 bg-rose-500/5">
              <CardContent className="p-3 sm:p-4">
                <div className="flex items-center gap-2 mb-2">
                  <TrendingDown className="h-4 w-4 text-rose-600 dark:text-rose-300" />
                  <h4 className="text-sm font-semibold text-rose-900 dark:text-rose-100">
                    Weaknesses (≥5 stakes, ROI ≤ −10%)
                  </h4>
                </div>
                <ul className="space-y-1.5 text-xs">
                  {weaknesses.slice(0, 5).map((w) => (
                    <li key={w.segment} className="flex items-center justify-between gap-2">
                      <span className="font-medium truncate">{w.segment}</span>
                      <span className="text-rose-700 dark:text-rose-300 font-mono">
                        {formatPct(w.realizedRoi)} ROI · {w.settledStakes} settled · {formatPct(w.winRate)} win
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}
        </div>
      )}

      {/* Segments table */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">
            {SEGMENT_OPTIONS.find((o) => o.value === segment)?.label} Breakdown
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {query.isLoading ? (
            <div className="p-6 text-center text-sm text-muted-foreground">
              Loading stake ledger…
            </div>
          ) : query.isError ? (
            <div className="p-6 text-center text-sm text-rose-600 dark:text-rose-400">
              Failed to load: {String(query.error)}
            </div>
          ) : rows.length === 0 ? (
            <div className="p-6 text-center text-sm text-muted-foreground">
              No settled stakes in this date range. Run the pipeline + feedback
              loop to populate the ledger.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs">Segment</TableHead>
                    <TableHead className="text-xs text-right">Stakes</TableHead>
                    <TableHead className="text-xs text-right">Settled</TableHead>
                    <TableHead className="text-xs text-right">Win Rate</TableHead>
                    <TableHead className="text-xs text-right">Staked</TableHead>
                    <TableHead className="text-xs text-right">Profit</TableHead>
                    <TableHead className="text-xs text-right">ROI</TableHead>
                    <TableHead className="text-xs text-right">Avg Odds</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((r) => {
                    const cls = classifyRow(r);
                    return (
                      <TableRow
                        key={r.segment}
                        className={
                          cls === "strength"
                            ? "bg-emerald-500/5 hover:bg-emerald-500/10"
                            : cls === "weakness"
                            ? "bg-rose-500/5 hover:bg-rose-500/10"
                            : ""
                        }
                      >
                        <TableCell className="font-medium text-sm">
                          <div className="flex items-center gap-2">
                            <span className="truncate max-w-[200px]">{r.segment}</span>
                            {cls === "strength" && (
                              <Badge variant="outline" className="text-[10px] text-emerald-700 dark:text-emerald-300 border-emerald-400/50">
                                strength
                              </Badge>
                            )}
                            {cls === "weakness" && (
                              <Badge variant="outline" className="text-[10px] text-rose-700 dark:text-rose-300 border-rose-400/50">
                                weakness
                              </Badge>
                            )}
                          </div>
                        </TableCell>
                        <TableCell className="text-right text-sm font-mono">{r.totalStakes}</TableCell>
                        <TableCell className="text-right text-sm font-mono">{r.settledStakes}</TableCell>
                        <TableCell className="text-right text-sm font-mono">{formatPct(r.winRate)}</TableCell>
                        <TableCell className="text-right text-sm font-mono">{formatMoney(r.totalStaked)}</TableCell>
                        <TableCell className={`text-right text-sm font-mono ${r.totalProfit >= 0 ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"}`}>
                          {r.totalProfit >= 0 ? "+" : ""}{formatMoney(r.totalProfit)}
                        </TableCell>
                        <TableCell className={`text-right text-sm font-mono font-semibold ${r.realizedRoi >= 0 ? "text-emerald-700 dark:text-emerald-300" : "text-rose-700 dark:text-rose-300"}`}>
                          {r.realizedRoi >= 0 ? "+" : ""}{formatPct(r.realizedRoi)}
                        </TableCell>
                        <TableCell className="text-right text-sm font-mono text-muted-foreground">
                          {r.meanCombinedOdds.toFixed(2)}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="border-blue-400/30 bg-blue-500/5">
        <CardContent className="p-3 sm:p-4">
          <div className="flex items-start gap-2">
            <BarChart3 className="h-4 w-4 text-blue-600 dark:text-blue-300 mt-0.5 shrink-0" />
            <div className="text-xs text-blue-900 dark:text-blue-100 space-y-1.5">
              <p>
                <strong className="font-semibold">How to use this review.</strong>{" "}
                Switch the <em>Segment by</em> dropdown to slice the same data four
                ways: by market, league, tier, or month. Green rows are
                strengths (≥5 settled stakes and ROI ≥ +5%); red rows are
                weaknesses (≥5 settled stakes and ROI ≤ −10%).
              </p>
              <p>
                <strong className="font-semibold">Action protocol.</strong>{" "}
                If a market or league shows as a weakness for two consecutive
                months, exclude it from the safe-high-odds tier via the
                <code className="font-mono">MARKET_LEAGUE_MIN_CLV</code> env
                var. Strengths can be upweighted by raising the corresponding
                source&apos;s weight in the Source admin.
              </p>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
