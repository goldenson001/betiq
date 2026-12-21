/**
 * GET /api/performance
 * Performance of the predictions, computed LIVE from graded picks.
 * Query: days=30 (lookback in days; the dashboard asks for 90)
 *
 * Previously this read the nightly PerformanceSnapshot rows. Those went stale
 * when the site was down, counted markets that can't be graded (HT/FT with
 * no half-time score, corners, cards, Win+BTTS) as 0% losses, and returned
 * the OLDEST snapshots instead of the latest. Now every number comes from
 * the graded predictions themselves:
 *   - win rate      — all graded picks (picks that can't be graded skipped)
 *   - ROI (flat 1u) — only picks with a real bookmaker price (see lib/odds/real-odds)
 *   - staking ROI   — the site's value bets, staked at the recommended stake
 *   - parlays       — the same daily parlays shown on the Parlays tab
 *   - calibration   — Brier score of the engine's probabilities
 * Duplicate fixtures (same game from two sources) are counted once.
 * Falls back to the stored snapshots when no graded picks exist yet.
 * Response shape is unchanged.
 */

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { brusselsDateString } from "@/lib/time/brussels";
import { oddsView } from "@/lib/odds/real-odds";
import { dedupeForDisplay } from "@/lib/dedupe-view";
import { buildDailyParlays, type DPMatch } from "@/lib/daily-parlays/builder";
import { loadAnalyses } from "@/lib/ai/analyses-store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Pick = {
  market: string;
  selection: string;
  probability: number;
  bookOdds: number | null;
  edge: number | null;
  bestBook: string | null;
  coverage: string;
  correct: boolean | null;
  isValueBet: boolean;
  recommendedStake: number | null;
  clv: number | null;
};

const shiftDate = (date: string, days: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const days = Math.min(365, Math.max(1, parseInt(searchParams.get("days") ?? "30", 10) || 30));

  try {
    const today = brusselsDateString();
    const cutoff = shiftDate(today, -days);

    const matches = await db.match.findMany({
      where: { matchDate: { gte: cutoff, lte: today }, status: "finished", resultProcessed:true },
      select: {
        id: true, matchDate: true, kickoffUtc: true, kickoffBrussels: true, createdAt: true,
        homeTeam: true, awayTeam: true, status: true, homeScore: true, awayScore: true,
        htHomeScore: true, htAwayScore:true, corners: true, cards: true, leagueId: true, homeForm: true, awayForm: true,
        oddsJson: true, bestBookOddsJson: true, h2hJson: true,
        league: { select: { name: true } },
        predictions: {
          where: { evaluated: true, correct: { not: null }, coverage: { not: "stub" } },
          select: {
            market: true, selection: true, probability: true, bookOdds: true, edge: true,
            bestBook: true, coverage: true, correct: true, isValueBet: true,
            recommendedStake: true, clv: true,
          },
        },
      },
      orderBy: { kickoffUtc: "asc" },
    });

    // Gemini analyses = the news signal of the parlay cross-check (same as the Parlays tab).
    const analyses = await loadAnalyses(matches.map(m => m.id));

    // One copy per fixture, per day.
    const byDate = new Map<string, typeof matches>();
    for (const m of matches) {
      if (!byDate.has(m.matchDate)) byDate.set(m.matchDate, []);
      byDate.get(m.matchDate)!.push(m);
    }

    const snapshots: Array<Record<string, unknown>> = [];
    const marketAgg: Record<string, { total: number; correct: number }> = {};
    let tot = 0, cor = 0, roiN = 0, roiProfit = 0, kStake = 0, kProfit = 0, brierSum = 0;
    let parlaysMade = 0, parlaysWon = 0;
    const clvs: number[] = [];
    let streakWin = 0, streakLose = 0;

    for (const date of [...byDate.keys()].sort()) {
      const kept = dedupeForDisplay(byDate.get(date)!).kept;
      let dTot = 0, dCor = 0, dRoiN = 0, dRoiProfit = 0, dKStake = 0, dKProfit = 0, dBrier = 0;
      const dClv: number[] = [];
      const mb: Record<string, { total: number; correct: number }> = {};

      for (const m of kept) {
        for (const p of m.predictions as Pick[]) {
          // Not really gradable → skip (recorded as losses in the past).
          if ((p.market === "htft" && (m.htHomeScore === null || m.htAwayScore === null))
            || (p.market === "corners_ou" && m.corners === null)
            || (p.market === "cards_ou" && m.cards === null)) continue;
          const y = p.correct ? 1 : 0;
          dTot++; dCor += y;
          dBrier += (p.probability - y) ** 2;
          (mb[p.market] ??= { total: 0, correct: 0 }).total++;
          mb[p.market].correct += y;

          const o = oddsView(p, m);
          if (o.oddsSource !== "estimated" && o.bookOdds && o.bookOdds > 1) {
            dRoiN++;
            dRoiProfit += y ? o.bookOdds - 1 : -1;
            if (p.isValueBet) {
              const stake = p.recommendedStake && p.recommendedStake > 0 ? p.recommendedStake : 0.01;
              dKStake += stake;
              dKProfit += stake * (y ? o.bookOdds - 1 : -1);
            }
          }
          if (p.clv !== null && p.clv !== undefined && Number.isFinite(p.clv)) dClv.push(p.clv);
        }
      }
      if (dTot === 0) continue;

      // Daily parlays exactly as the Parlays tab builds them (without the learning model).
      const dp = buildDailyParlays(date, kept.map(m => ({
        ...m,
        predictions: (m.predictions as Pick[]).filter(p => ["1x2", "double_chance", "ou25"].includes(p.market)),
      })) as unknown as DPMatch[], undefined, { news: analyses }).parlays.filter(p => p.status !== "pending");
      const pWon = dp.filter(p => p.status === "won");
      const pProfit = dp.reduce((s, p) => s + (p.status === "won" ? p.combinedOdds - 1 : -1), 0);

      const dayWin = dCor / dTot >= 0.5;
      streakWin = dayWin ? streakWin + 1 : 0;
      streakLose = dayWin ? 0 : streakLose + 1;

      snapshots.push({
        date,
        totalPredictions: dTot,
        correctPredictions: dCor,
        winRate: dCor / dTot,
        roi: dRoiN ? dRoiProfit / dRoiN : 0,
        pricedBets: dRoiN,
        pricedProfit: dRoiProfit,
        parlaysMade: dp.length,
        parlaysWon: pWon.length,
        parlayRoi: dp.length ? pProfit / dp.length : 0,
        parlayProfit: pProfit,
        winStreak: streakWin,
        loseStreak: streakLose,
        avgClv: dClv.length ? dClv.reduce((a, b) => a + b, 0) / dClv.length : 0,
        kellyRoi: dKStake ? dKProfit / dKStake : 0,
        calibrationError: dBrier / dTot,
        marketBreakdown: mb,
      });

      tot += dTot; cor += dCor; roiN += dRoiN; roiProfit += dRoiProfit;
      kStake += dKStake; kProfit += dKProfit; brierSum += dBrier;
      parlaysMade += dp.length; parlaysWon += pWon.length;
      clvs.push(...dClv);
      for (const [k, v] of Object.entries(mb)) {
        (marketAgg[k] ??= { total: 0, correct: 0 }).total += v.total;
        marketAgg[k].correct += v.correct;
      }
    }

    if (snapshots.length === 0) return legacySnapshots(days);

    const sources = await db.source.findMany({ orderBy: { weight: "desc" } });
    return NextResponse.json({
      ok: true,
      live: true,
      days,
      snapshots,
      sources: sources.map(sourceView),
      aggregates: {
        totalPredictions: tot,
        totalCorrect: cor,
        aggregateWinRate: tot ? cor / tot : 0,
        aggregateRoi: roiN ? roiProfit / roiN : 0,
        pricedBets: roiN,
        parlaysMade,
        parlaysWon,
        parlayWinRate: parlaysMade ? parlaysWon / parlaysMade : 0,
        aggregateClv: clvs.length ? clvs.reduce((a, b) => a + b, 0) / clvs.length : undefined,
        aggregateKellyRoi: kStake ? kProfit / kStake : undefined,
        aggregateBrier: tot ? brierSum / tot : undefined,
      },
      marketAgg,
    });
  } catch (err) {
    console.warn("[performance] live computation failed, using snapshots:", err);
    return legacySnapshots(days);
  }
}

function sourceView(s: {
  id: string; name: string; displayName: string; weight: number; accuracy: number;
  totalPredictions: number; correctPredictions: number; roi: number; enabled: boolean;
  lastScrapedAt: Date | null; calibrationA: number; calibrationB: number; calibrationN: number;
}) {
  return {
    id: s.id,
    name: s.name,
    displayName: s.displayName,
    weight: s.weight,
    accuracy: s.accuracy,
    totalPredictions: s.totalPredictions,
    correctPredictions: s.correctPredictions,
    roi: s.roi,
    enabled: s.enabled,
    lastScrapedAt: s.lastScrapedAt,
    calibrationA: s.calibrationA !== 1 ? s.calibrationA : undefined,
    calibrationB: s.calibrationB !== 0 ? s.calibrationB : undefined,
    calibrationN: s.calibrationN > 0 ? s.calibrationN : undefined,
  };
}

// ── Fallback: stored nightly snapshots (previous behaviour) ─────────────────
async function legacySnapshots(days: number) {

  // Latest `days` snapshots (was returning the OLDEST ones), oldest first.
  const snapshots = (await db.performanceSnapshot.findMany({
    orderBy: { date: "desc" },
    take: days,
  })).reverse();

  const sources = await db.source.findMany({
    orderBy: { weight: "desc" },
  });

  // Compute aggregate stats
  const totalPredictions = snapshots.reduce((s, x) => s + x.totalPredictions, 0);
  const totalCorrect = snapshots.reduce((s, x) => s + x.correctPredictions, 0);
  const aggregateWinRate = totalPredictions > 0 ? totalCorrect / totalPredictions : 0;
  const aggregateRoi = snapshots.length > 0
    ? snapshots.reduce((s, x) => s + x.roi, 0) / snapshots.length
    : 0;
  const parlaysMade = snapshots.reduce((s, x) => s + x.parlaysMade, 0);
  const parlaysWon = snapshots.reduce((s, x) => s + x.parlaysWon, 0);

  // Advanced ML metrics (averaged across snapshots that have them)
  const clvSnapshots = snapshots.filter((s) => s.avgClv !== 0);
  const aggregateClv = clvSnapshots.length > 0
    ? clvSnapshots.reduce((s, x) => s + (x.avgClv ?? 0), 0) / clvSnapshots.length
    : undefined;
  const kellySnapshots = snapshots.filter((s) => s.kellyRoi !== 0);
  const aggregateKellyRoi = kellySnapshots.length > 0
    ? kellySnapshots.reduce((s, x) => s + (x.kellyRoi ?? 0), 0) / kellySnapshots.length
    : undefined;
  const brierSnapshots = snapshots.filter((s) => s.calibrationError !== 0);
  const aggregateBrier = brierSnapshots.length > 0
    ? brierSnapshots.reduce((s, x) => s + (x.calibrationError ?? 0), 0) / brierSnapshots.length
    : undefined;

  // Parse per-market breakdown aggregated across all snapshots
  const marketAgg: Record<string, { total: number; correct: number }> = {};
  for (const s of snapshots) {
    if (!s.marketBreakdownJson) continue;
    try {
      const obj = JSON.parse(s.marketBreakdownJson) as Record<string, { total: number; correct: number }>;
      for (const [k, v] of Object.entries(obj)) {
        const e = marketAgg[k] ?? { total: 0, correct: 0 };
        e.total += v.total;
        e.correct += v.correct;
        marketAgg[k] = e;
      }
    } catch { /* ignore */ }
  }

  return NextResponse.json({
    ok: true,
    live:false,
    snapshots: snapshots.map((s) => ({
      ...s,
      marketBreakdown: s.marketBreakdownJson ? JSON.parse(s.marketBreakdownJson) : {},
    })),
    sources: sources.map((s) => ({
      id: s.id,
      name: s.name,
      displayName: s.displayName,
      weight: s.weight,
      accuracy: s.accuracy,
      totalPredictions: s.totalPredictions,
      correctPredictions: s.correctPredictions,
      roi: s.roi,
      enabled: s.enabled,
      lastScrapedAt: s.lastScrapedAt,
      // Platt calibration params (omitted if never fitted)
      calibrationA: s.calibrationA !== 1 ? s.calibrationA : undefined,
      calibrationB: s.calibrationB !== 0 ? s.calibrationB : undefined,
      calibrationN: s.calibrationN > 0 ? s.calibrationN : undefined,
    })),
    aggregates: {
      totalPredictions,
      totalCorrect,
      aggregateWinRate,
      aggregateRoi,
      parlaysMade,
      parlaysWon,
      parlayWinRate: parlaysMade > 0 ? parlaysWon / parlaysMade : 0,
      aggregateClv,
      aggregateKellyRoi,
      aggregateBrier,
    },
    marketAgg,
  });
}
