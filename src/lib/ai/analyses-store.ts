import { db } from "@/lib/db";
import { AI_KEY_PREFIX, type MatchAnalysis } from "./match-analysis";

/** Stored Gemini analyses for these matches (frozen at kick-off), by match id. */
export async function loadAnalyses(ids: string[]): Promise<Map<string, MatchAnalysis>> {
  const out = new Map<string, MatchAnalysis>();
  if (ids.length === 0) return out;
  const rows = await db.modelState.findMany({
    where: { key: { in: ids.map(id => AI_KEY_PREFIX + id) } },
    select: { key: true, notes: true },
  });
  for (const r of rows) {
    try { if (r.notes) out.set(r.key.slice(AI_KEY_PREFIX.length), {...JSON.parse(r.notes),sites:[],sources:[]}); } catch { /* skip */ }
  }
  return out;
}
