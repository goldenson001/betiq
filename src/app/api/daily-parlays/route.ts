import {cloudIntegrationStatus} from "@/lib/ai/preview-cloud-refresh";
import {localModels} from "@/lib/ai/ensemble";
import {loadParlayHistory,loadArchivedParlays} from "@/lib/ai/parlay-history-store";
import {previewSyncAllowed} from "@/lib/preview-sync-policy";
import {geminiConfigured} from "@/lib/ai/gemini";
import {workerConfigured,WORKER_HEARTBEAT_KEY,readWorkerHeartbeat} from "@/lib/ai/preview-worker-policy";
/**
 * GET /api/daily-parlays?date=YYYY-MM-DD
 * Daily parlays built from the picks most likely to win (see
 * lib/daily-parlays/builder.ts) plus their record over the previous 14 days.
 * Also returns Gemini's parlays for the same date, built with the same
 * builder and rules from Gemini's picks (lib/ai/gemini-parlays.ts), with
 * their own 14-day record.
 * Read-only — nothing is written to the database.
 */

import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { brusselsDateString } from "@/lib/time/brussels";
import { buildDailyParlays, type DPMatch } from "@/lib/daily-parlays/builder";
import { dedupeForDisplay } from "@/lib/dedupe-view";
import { getOutcomeModel } from "@/lib/learning/outcome-model";
import { buildGeminiParlays } from "@/lib/ai/gemini-parlays";
import { getGeminiModel } from "@/lib/ai/gemini-learning";
import { loadAnalyses } from "@/lib/ai/analyses-store";
import { buildBttsWinMulti } from "@/lib/ai/btts-win-multi";
import {loadEnsemble} from "@/lib/ai/ensemble-store";
import {modelPerformance,frozenPerformance,frozenAudit} from "@/lib/ai/ensemble-performance";
import {buildModelParlays} from "@/lib/ai/ensemble-parlays";
import {COMPETITION_PREFIX} from "@/lib/ai/competition-store";
import {validDate} from "@/lib/admin/job-policy";
import { AI_STATUS_KEY } from "@/lib/ai/match-analysis";



export const dynamic = "force-dynamic";
export const maxDuration = 60;

const HISTORY_DAYS = 14;

function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const SELECT = {
  id: true, matchDate: true, kickoffUtc: true, kickoffBrussels: true,
  homeTeam: true, awayTeam: true, status: true, homeScore: true, awayScore: true, htHomeScore:true, htAwayScore:true, corners:true, cards:true, resultProcessed:true,
  oddsJson: true, bestBookOddsJson: true, h2hJson: true, createdAt: true, leagueId: true,
  homeForm: true, awayForm: true,
  league: { select: { name: true } },
  predictions: {
    where: { market: { in: ["1x2", "double_chance", "ou25", "ou15", "ou35", "btts", "dnb", "asian_handicap", "htft", "correct_score", "win_btts", "corners_ou", "cards_ou", "bet_builder"] } },
    select: { market: true, selection: true, probability: true, coverage: true },
  },
} as const;

export async function GET(req: NextRequest) {
  const date = new URL(req.url).searchParams.get("date") ?? brusselsDateString();
  if(!validDate(date))return NextResponse.json({ok:false,error:"Invalid date"},{status:400});
  try {
    const today = (await db.match.findMany({
      where: { matchDate: date },
      select: SELECT,
      orderBy: { kickoffUtc: "asc" },
    })) as unknown as DPMatch[];
    const model = await getOutcomeModel();
    // One copy per fixture, so the same game can't appear twice in a parlay.
    const todayKept = dedupeForDisplay(today).kept;
    const now = new Date();
    const upcoming = date >= brusselsDateString(now) ? todayKept.filter(m => m.status === "scheduled" && +new Date(m.kickoffUtc) > +now) : todayKept;

    // Track record: rebuild the same parlays for the previous days (deterministic).
    const pastDates = Array.from({ length: HISTORY_DAYS }, (_, i) => shiftDate(date, -(i + 1)));
    const past = (await db.match.findMany({
      where: { matchDate: { in: pastDates } },
      select: SELECT,
    })) as unknown as DPMatch[];
    const byDate = new Map<string, DPMatch[]>();
    for (const m of past) {
      if (!byDate.has(m.matchDate)) byDate.set(m.matchDate, []);
      byDate.get(m.matchDate)!.push(m);
    }
    const record: Record<string, { won: number; lost: number; pending: number }> = {};
    const analyses = await loadAnalyses([...todayKept, ...past].map(m => m.id));
    // Engine parlays: every leg cross-checked (H2H → team strength + news from Gemini's analyses).
    // Backtest-led setup: win chance = bookmaker probability (no model blend),
    // best-of-many-bookmakers prices only, every leg cross-checked.
    const built = buildDailyParlays(date, upcoming, undefined, { news: analyses, bestPriceOnly: false });
    // Today: Gemini's probabilities after its own learned correction. Past days: raw (honest record).
    const gModel = await getGeminiModel();
    const gemini = buildGeminiParlays(date, upcoming, analyses, gModel);
    const geminiRecord: Record<string, { won: number; lost: number; pending: number }> = {};
    // Gemini BTTS + Win multi (4–6 legs) backed by the prediction sites.
    const multi = buildBttsWinMulti(date, todayKept, analyses, gModel);
    const multiRecord = { won: 0, lost: 0, pending: 0 };
    // Last Gemini run (for "why are matches missing?").
    const statusRow = await db.modelState.findUnique({ where: { key: AI_STATUS_KEY } });
    let geminiRun: Record<string, unknown> | null = null;
    try { geminiRun = statusRow?.notes ? JSON.parse(statusRow.notes) : null; } catch { geminiRun = null; }
    const days: { date: string; results: { name: string; status: string; combinedOdds: number }[] }[] = [];
    for (const d of pastDates) {
      const ms = byDate.get(d);
      if (!ms || ms.length === 0) continue;
      const kept = dedupeForDisplay(ms).kept;
      for (const p of buildGeminiParlays(d, kept, analyses).parlays) {
        geminiRecord[p.name] ??= { won: 0, lost: 0, pending: 0 };
        geminiRecord[p.name][p.status]++;
      }
      const pm = buildBttsWinMulti(d, kept, analyses, gModel).parlay;
      if (pm) multiRecord[pm.status]++;
      const { parlays } = buildDailyParlays(d, kept, undefined, { news: analyses, bestPriceOnly: false });
      if (parlays.length === 0) continue;
      days.push({ date: d, results: parlays.map(p => ({ name: p.name, status: p.status, combinedOdds: p.combinedOdds })) });
      for (const p of parlays) {
        record[p.name] ??= { won: 0, lost: 0, pending: 0 };
        record[p.name][p.status]++;
      }
    }

    const pastKept=[...byDate.values()].flatMap(ms=>dedupeForDisplay(ms).kept);
    const ensemble=await loadEnsemble([...todayKept,...pastKept]);
    const snapshots=await db.modelState.findMany({where:{OR:[{key:{in:[date,...pastDates].flatMap(d=>["ensemble:parlays:v1:"+d,"ensemble:stats-parlays:v1:"+d,"ensemble:worker-parlays:v1:"+d])}},...[date,...pastDates].map(d=>({key:{startsWith:COMPETITION_PREFIX,endsWith:":"+d}}))]},select:{key:true,notes:true}});
    const validSnapshots=snapshots.flatMap(r=>{try{
      const data=r.notes?JSON.parse(r.notes):null;
      return data&&data.date===r.key.slice(-10)?[data]:[];
    }catch{return [];} });
    const frozenRecord=frozenPerformance(validSnapshots.filter(s=>s.date!==date),past);
    const captured=frozenAudit(validSnapshots.filter(s=>s.date===date),today);
    const archived=await loadArchivedParlays(date);
    const frozenGroups=[...new Map([...captured,...archived].map(g=>[g.id,g])).values()];
    const performance=modelPerformance(pastKept,ensemble.models,ensemble.byMatch);
    const historical=await loadParlayHistory(brusselsDateString(now));
    const modelParlays=buildModelParlays(todayKept,ensemble.models,ensemble.byMatch,now,historical.fit);
    const aiStatus=previewSyncAllowed()?await (async()=>{
      const [row,budget,storedReviews,heartbeatRow]=await Promise.all([
        db.modelState.findUnique({where:{key:"previewGeminiRefresh:v1:"+brusselsDateString(now)},select:{notes:true}}),
        db.modelState.findUnique({where:{key:"previewProviderBudget:v1:gemini:"+now.toISOString().slice(0,10)},select:{value:true}}),
        db.modelState.count({where:{key:{startsWith:"ensemble:v2:ollama:"}}}),
        db.modelState.findUnique({where:{key:WORKER_HEARTBEAT_KEY},select:{value:true,notes:true}})
      ]);
      let httpStatus:number|null=null,reason:string|null=null;
      try{const r=JSON.parse(row?.notes??"null");if(Number.isInteger(r?.code)&&r.code>=100&&r.code<=599)httpStatus=r.code;if(["provider","configuration","transport","output","analysis"].includes(r?.reason))reason=r.reason;}catch{}
      const cloud=await cloudIntegrationStatus(date,now).catch(()=>[]);
      return {cloud,gemini:{configured:geminiConfigured(),quotaUsed:budget?.value??0,quotaLimit:4,httpStatus,reason},ollama:{configured:workerConfigured(),storedReviews,heartbeat:readWorkerHeartbeat(heartbeatRow,localModels())}};
    })():null;
    return NextResponse.json({
      ok: true, date, ensemble:{models:ensemble.models,byMatch:Object.fromEntries(todayKept.map(m=>[m.id,ensemble.byMatch[m.id]??{}])),groups:modelParlays,performance,frozenRecord,frozenGroups,aiStatus,lifetimeRecord:historical.report?.records??null,historyAsOf:historical.report?.day??null,historyTraining:historical.report?{uniqueGradedLegs:historical.report.uniqueGradedLegs,activeMarkets:historical.report.activeMarkets}:null}, ...built, record, history: days,
      gemini: { ...gemini, record: geminiRecord, run: geminiRun, multi: { ...multi, record: multiRecord } },
    });
  } catch {
    return NextResponse.json(
      { ok: false, error: "Unable to load daily parlay analysis" },
      { status: 500 },
    );
  }
}
