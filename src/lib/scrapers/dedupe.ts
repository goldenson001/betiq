/**
 * Match deduplication
 * ───────────────────
 * Merges duplicate Match rows that refer to the SAME real-world fixture.
 *
 * WHY THIS EXISTS
 * Different scrapers used to build `externalId` with different formats
 * (ESPN: `date:manchestercity:arsenal`, the-odds-api: `date:manchester-city:arsenal`,
 * football-data: `date:manchester-city-fc:arsenal`). That produced 2-3 Match
 * rows per fixture, which surfaced as 2-3 prediction cards on the dashboard —
 * only one of which (ESPN's) carried H2H data. The scraper format bug is now
 * fixed (all sources use normalizeTeam() + makeExternalId()), but EXISTING
 * duplicate rows in the DB still need to be merged. This module does that
 * merge, idempotently, and is also wired into the pipeline so any future
 * stray duplicates are auto-cleaned.
 *
 * MERGE STRATEGY
 * 1. Group matches by (matchDate, normalizeTeam(homeTeam), normalizeTeam(awayTeam)).
 * 2. For groups with >1 row, pick a CANONICAL match:
 *      - prefer the one with h2hJson (ESPN-backed, richest signal)
 *      - then the one with bestBookOddsJson (multi-book line-shopping data)
 *      - then earliest createdAt (most senior record)
 * 3. For each DUPLICATE in the group:
 *      - Move its RawPredictions to canonical, BUT skip any whose sourceId
 *        already has a prediction on canonical (no double-counting sources).
 *      - Move its Predictions to canonical, BUT skip any (market, selection)
 *        that already exists on canonical (canonical's prediction wins ties).
 *      - Rewrite Parlay.legsJson: replace dup.id with canonical.id so parlay
 *        evaluation still finds the right match.
 *      - Delete the duplicate Match (cascade-deletes any orphaned children).
 *
 * This is SAFE to run repeatedly — when there are no duplicates it's a no-op.
 */

import { db } from "@/lib/db";
import { normalizeTeam } from "./normalize";

export interface DedupeResult {
  groupsChecked: number;
  duplicatesFound: number;
  matchesDeleted: number;
  rawPredictionsMoved: number;
  rawPredictionsSkipped: number;
  predictionsMoved: number;
  predictionsSkipped: number;
  parlaysRewritten: number;
}

/**
 * Merge duplicate Match rows. Idempotent.
 *
 * @param opts.limitToRecentDays  When set (default 30), only inspect matches
 *                                from the last N days — keeps the scan cheap
 *                                on large DBs. Pass 0 to scan ALL matches.
 */
export async function dedupeMatches(opts?: {
  limitToRecentDays?: number;
}): Promise<DedupeResult> {
  const recentDays = opts?.limitToRecentDays ?? 30;

  // ── 1. Load candidate matches ──────────────────────────────────────────────
  // We only need to inspect matches that COULD be duplicates — i.e. share a
  // date with at least one other match. Fetching everything is fine for modest
  // DBs; for large ones, filter to recent dates.
  const where: { matchDate?: { gte: string } } = {};
  if (recentDays > 0) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - recentDays);
    where.matchDate = { gte: cutoff.toISOString().slice(0, 10) };
  }

  const matches = await db.match.findMany({
    where,
    select: {
      id: true,
      externalId: true,
      matchDate: true,
      homeTeam: true,
      awayTeam: true,
      h2hJson: true,
      bestBookOddsJson: true,
      injuriesJson: true,
      weatherJson: true,
      createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  // ── 2. Group by normalized (date, home, away) ──────────────────────────────
  const groups = new Map<string, typeof matches>();
  for (const m of matches) {
    const h = normalizeTeam(m.homeTeam);
    const a = normalizeTeam(m.awayTeam);
    const key = `${m.matchDate}:${h.toLowerCase()}:${a.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(m);
  }

  const result: DedupeResult = {
    groupsChecked: groups.size,
    duplicatesFound: 0,
    matchesDeleted: 0,
    rawPredictionsMoved: 0,
    rawPredictionsSkipped: 0,
    predictionsMoved: 0,
    predictionsSkipped: 0,
    parlaysRewritten: 0,
  };

  // ── 3. Process each group with >1 entry ────────────────────────────────────
  for (const [, group] of groups) {
    if (group.length <= 1) continue;

    // Pick canonical: prefer h2hJson → bestBookOddsJson → injuriesJson → earliest createdAt
    const canonical = [...group].sort((a, b) => {
      const score = (m: (typeof matches)[number]) =>
        (m.h2hJson ? 4 : 0) +
        (m.bestBookOddsJson ? 2 : 0) +
        (m.injuriesJson ? 1 : 0) +
        (m.weatherJson ? 1 : 0);
      const sa = score(a);
      const sb = score(b);
      if (sa !== sb) return sb - sa;
      // Tie-break: earliest createdAt wins (most senior record)
      return a.createdAt.getTime() - b.createdAt.getTime();
    })[0];

    const duplicates = group.filter((m) => m.id !== canonical.id);
    result.duplicatesFound += duplicates.length;

    // Pre-load canonical's existing children so we can skip-conflict cheaply
    const canonicalRaw = await db.rawPrediction.findMany({
      where: { matchId: canonical.id },
      select: { id: true, sourceId: true },
    });
    const canonicalSourceIds = new Set(canonicalRaw.map((r) => r.sourceId));

    const canonicalPreds = await db.prediction.findMany({
      where: { matchId: canonical.id },
      select: { id: true, market: true, selection: true },
    });
    const canonicalPredKeys = new Set(
      canonicalPreds.map((p) => `${p.market}::${p.selection}`)
    );

    // If canonical has no H2H but a duplicate does, copy it over (defensive —
    // the canonical-picker should already prefer H2H-bearing rows, but this
    // guards against any edge case where the H2H row lost the tiebreak).
    if (!canonical.h2hJson) {
      for (const dup of duplicates) {
        if (dup.h2hJson) {
          await db.match.update({
            where: { id: canonical.id },
            data: {
              h2hJson: dup.h2hJson,
              ...(dup.homeForm && !canonical.h2hJson ? { homeForm: dup.homeForm } : {}),
              ...(dup.awayForm ? { awayForm: dup.awayForm } : {}),
            },
          });
          break;
        }
      }
    }
    // Same for bestBookOddsJson — multi-book line-shopping data is valuable
    if (!canonical.bestBookOddsJson) {
      for (const dup of duplicates) {
        if (dup.bestBookOddsJson) {
          await db.match.update({
            where: { id: canonical.id },
            data: { bestBookOddsJson: dup.bestBookOddsJson },
          });
          break;
        }
      }
    }

    // ── Process each duplicate ──────────────────────────────────────────────
    for (const dup of duplicates) {
      // (a) Move RawPredictions (skip same-source conflicts)
      const dupRaw = await db.rawPrediction.findMany({
        where: { matchId: dup.id },
        select: { id: true, sourceId: true },
      });
      for (const rp of dupRaw) {
        if (canonicalSourceIds.has(rp.sourceId)) {
          result.rawPredictionsSkipped++;
          continue;
        }
        await db.rawPrediction.update({
          where: { id: rp.id },
          data: { matchId: canonical.id },
        });
        canonicalSourceIds.add(rp.sourceId);
        result.rawPredictionsMoved++;
      }

      // (b) Move Predictions (skip same market+selection conflicts)
      const dupPreds = await db.prediction.findMany({
        where: { matchId: dup.id },
        select: { id: true, market: true, selection: true },
      });
      for (const p of dupPreds) {
        const key = `${p.market}::${p.selection}`;
        if (canonicalPredKeys.has(key)) {
          result.predictionsSkipped++;
          continue;
        }
        await db.prediction.update({
          where: { id: p.id },
          data: { matchId: canonical.id },
        });
        canonicalPredKeys.add(key);
        result.predictionsMoved++;
      }

      // (c) Rewrite Parlay.legsJson — swap dup.id → canonical.id
      // legsJson is a JSON string; we parse, walk, and replace any matchId
      // field whose value === dup.id. Safer than a raw string replace.
      const parlays = await db.parlay.findMany({
        where: { legsJson: { contains: dup.id } },
        select: { id: true, legsJson: true },
      });
      for (const par of parlays) {
        try {
          const legs = JSON.parse(par.legsJson);
          let changed = false;
          const walk = (node: unknown): unknown => {
            if (Array.isArray(node)) return node.map(walk);
            if (node && typeof node === "object") {
              const obj = node as Record<string, unknown>;
              if (obj.matchId === dup.id) {
                obj.matchId = canonical.id;
                changed = true;
              }
              if (obj.match && typeof obj.match === "object" && (obj.match as { id?: unknown }).id === dup.id) {
                (obj.match as { id: string }).id = canonical.id;
                changed = true;
              }
              for (const k of Object.keys(obj)) {
                if (k === "matchId" || k === "match") continue; // already handled
                obj[k] = walk(obj[k]);
              }
              return obj;
            }
            return node;
          };
          const updated = walk(legs);
          if (changed) {
            await db.parlay.update({
              where: { id: par.id },
              data: { legsJson: JSON.stringify(updated) },
            });
            result.parlaysRewritten++;
          }
        } catch {
          // legsJson not valid JSON or unexpected shape — skip; the parlay
          // will be rebuilt on the next pipeline run anyway.
        }
      }

      // (d) Delete the duplicate match. Cascade-deletes any RawPredictions /
      // Predictions that we didn't move (because they conflicted).
      await db.match.delete({ where: { id: dup.id } });
      result.matchesDeleted++;
    }
  }

  return result;
}
