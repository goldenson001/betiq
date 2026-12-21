/**
 * Match-Context Enrichment Runner
 * ─────────────────────────────────────────────────────────────────────────────
 * Runs AFTER the scrapers but BEFORE the prediction engine. For each match on
 * today's slate that doesn't yet have enrichment data, fetch:
 *
 *   1. Injuries report  — ESPN injuries API (per-team player lists)
 *   2. Weather forecast  — Open-Meteo (per-venue forecast at kickoff)
 *   3. Best-book odds    — extracted from the-odds-api raw prediction payload
 *                          (which already aggregates 10+ sportsbooks and picks
 *                          the best price per outcome)
 *
 * All three pieces of data are persisted on the Match row and read by the
 * engine via MatchContext. The fetch is best-effort — failures are recorded
 * but don't block the pipeline.
 *
 * Concurrency-limited to avoid hammering external APIs (4 matches in flight
 * at a time). Idempotent — matches that already have enrichment data are
 * skipped (re-running the pipeline doesn't re-fetch).
 */

import { db } from "@/lib/db";
import {
  fetchMatchInjuryReport,
  fetchMatchWeather,
  serializeInjuryReport,
  serializeWeather,
  serializeBestBookOdds,
  type BestBookOdds,
} from "@/lib/scrapers/match-context";

const MAX_CONCURRENCY = 4;

export interface EnrichmentResult {
  date: string;
  matchesProcessed: number;
  injuriesFetched: number;
  weatherFetched: number;
  bestBookOddsSet: number;
  errors: string[];
  startedAt: Date;
  finishedAt: Date;
}

/**
 * Enrich all of today's matches with injuries + weather + best-book odds.
 *
 * Idempotent: matches that already have injuriesJson AND weatherJson AND
 * bestBookOddsJson are skipped. Pass `force: true` to re-fetch everything.
 */
export async function enrichMatchContext(
  dateStr: string,
  options?: { force?: boolean }
): Promise<EnrichmentResult> {
  const startedAt = new Date();
  const force = options?.force === true;
  const errors: string[] = [];

  // Load all matches for the date — include league for country + raw predictions
  // so we can extract the-odds-api best-book data without a second query.
  const matches = await db.match.findMany({
    where: { matchDate: dateStr },
    include: {
      league: true,
      rawPredictions: { include: { source: true } },
    },
  });

  let injuriesFetched = 0;
  let weatherFetched = 0;
  let bestBookOddsSet = 0;
  let matchesProcessed = 0;

  // Process in bounded-concurrency batches
  for (let i = 0; i < matches.length; i += MAX_CONCURRENCY) {
    const batch = matches.slice(i, i + MAX_CONCURRENCY);
    await Promise.allSettled(
      batch.map(async (match) => {
        try {
          matchesProcessed++;

          // ── Determine what needs fetching ────────────────────────────────
          const hasInjuries = !force && !!match.injuriesJson;
          const hasWeather = !force && !!match.weatherJson;
          const hasBestBook = !force && !!match.bestBookOddsJson && match.bestBookOddsJson.includes('"__observedOddsV2":true');

          // ── 1. Best-book odds (cheap — extracted from existing raw payload)
          // ─────────────────────────────────────────────────────────────────
          if (!hasBestBook) {
            const bestBook = extractBestBookOddsFromRaw(match.rawPredictions);
            if (bestBook && Object.keys(bestBook).length > 0) {
              await db.match.update({
                where: { id: match.id },
                data: { bestBookOddsJson: serializeBestBookOdds(bestBook) },
              });
              bestBookOddsSet++;
            }
          }

          // ── 2. Injuries (ESPN API call) ──────────────────────────────────
          let injuriesJson = match.injuriesJson;
          if (!hasInjuries) {
            try {
              const report = await fetchMatchInjuryReport({
                homeTeam: match.homeTeam,
                awayTeam: match.awayTeam,
                leagueName: match.league?.name,
              });
              injuriesJson = serializeInjuryReport(report);
              injuriesFetched++;
            } catch (err) {
              errors.push(`injuries ${match.homeTeam} vs ${match.awayTeam}: ${String(err)}`);
            }
          }

          // ── 3. Weather (Open-Meteo API call) ─────────────────────────────
          let weatherJson = match.weatherJson;
          if (!hasWeather) {
            try {
              const weather = await fetchMatchWeather({
                kickoffUtc: match.kickoffUtc,
                country: match.league?.country,
              });
              weatherJson = serializeWeather(weather);
              weatherFetched++;
            } catch (err) {
              errors.push(`weather ${match.homeTeam} vs ${match.awayTeam}: ${String(err)}`);
            }
          }

          // ── Persist (only if something changed) ──────────────────────────
          if (injuriesJson !== match.injuriesJson || weatherJson !== match.weatherJson) {
            await db.match.update({
              where: { id: match.id },
              data: {
                ...(injuriesJson !== match.injuriesJson ? { injuriesJson } : {}),
                ...(weatherJson !== match.weatherJson ? { weatherJson } : {}),
              },
            });
          }
        } catch (err) {
          errors.push(`${match.homeTeam} vs ${match.awayTeam}: ${String(err)}`);
        }
      })
    );
  }

  return {
    date: dateStr,
    matchesProcessed,
    injuriesFetched,
    weatherFetched,
    bestBookOddsSet,
    errors,
    startedAt,
    finishedAt: new Date(),
  };
}

/**
 * Walk through a match's raw predictions and extract the best price per
 * outcome from the-odds-api payloads (which already aggregate 10+ books).
 *
 * The the-odds-api scraper stores its raw payload under `raw: { source:
 * "the_odds_api", bookCount, ... }` and writes per-outcome best prices into
 * the prediction's `odds` field (home / draw / away / over25 / under25).
 *
 * We pick the MAX price across all sources that expose odds — true line
 * shopping across whatever data we have.
 */
function extractBestBookOddsFromRaw(
  rawPredictions: Array<{
    source: { name: string };
    payloadJson: string;
  }>
): BestBookOdds | null {
  const best: BestBookOdds = {};
  const keys: Array<keyof BestBookOdds> = [
    "home", "draw", "away",
    "over25", "under25",
    "over15", "under15",
    "over35", "under35",
    "bttsYes", "bttsNo",
  ];

  for (const rp of rawPredictions) {
    let payload: { odds?: Record<string, number | undefined>; raw?: { source?: string; bookCount?: number; observedOddsV2?: boolean } };
    try {
      payload = JSON.parse(rp.payloadJson) as typeof payload;
    } catch {
      continue;
    }
    if (!payload?.odds || payload.raw?.observedOddsV2 !== true) continue;
    const sourceName = rp.source.name;
    const isOddsApi = payload.raw?.source === "the_odds_api";
    const bookLabel = isOddsApi ? "the-odds-api (best of 10+ books)" : sourceName;

    for (const key of keys) {
      const price = payload.odds[key];
      if (typeof price !== "number" || price <= 1.0) continue;
      const existing = best[key];
      if (!existing || price > existing.price) {
        best[key] = { price, book: bookLabel };
      }
    }
  }

  return Object.keys(best).length > 0 ? best : null;
}
