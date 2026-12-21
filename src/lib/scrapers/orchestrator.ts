/**
 * Scraper orchestrator — fetches REAL fixtures from reliable JSON APIs only.
 * ─────────────────────────────────────────────────────────────────────────────
 * Three production-grade sources, all real JSON APIs (no HTML scraping):
 *
 *   1. ESPN Soccer API (site.api.espn.com) — free, no key. Source of truth
 *      for fixtures + team metadata + H2H + form + DraftKings odds snapshot.
 *   2. The Odds API (the-odds-api.com) — paid/free tier, needs THE_ODDS_API_KEY.
 *      Aggregates 10+ bookmakers per match — best for line shopping & vig-free
 *      implied probabilities. Gracefully no-ops when key is unset.
 *   3. football-data.org — free tier, needs FOOTBALL_DATA_API_TOKEN. Covers
 *      top-5 European leagues + UCL. Real fixtures + (paid tier) odds.
 *      Gracefully no-ops when token is unset.
 *
 * The 10 legacy HTML scrapers (predictz, windrawwin, statarea, forebet,
 * betexplorer, soccervista, adibet, vitibet, soccerstats, flashscore) were
 * REMOVED because they all hit Cloudflare-protected sites and consistently
 * returned 0 matches in production — they only added noise to the dashboard
 * and wasted fetch budget. Their source files are kept in /lib/scrapers/ for
 * reference, but they are no longer imported or executed. Their Source DB
 * rows are auto-disabled by ensureSources() so /api/sources/status stays clean.
 *
 * All matches stored have a real externalId derived from real fixtures.
 * No synthetic fallback data is ever written to the database.
 */

import { db } from "@/lib/db";
import type { ScrapeResult, ScrapedMatchData, NormalizedMatch } from "@/lib/types";
import { scrapeEspn, ESPN_LEAGUE_COUNT } from "./espn";
import { scrapeFootballData } from "./football-data";
import { scrapeTheOddsApi } from "./the-odds-api";
// ── NEW: 5 truly-free no-auth sources (Task D) ──────────────────────────────
import { scrapeOpenFootball } from "./openfootball";
import { scrapeOpenLigaDb } from "./openligadb";
import { dedupeMatches, type DedupeResult } from "./dedupe";
import { sourceAllowed, forecastAllowed } from "./free-data-policy";

interface SourceDef {
  name: string;
  displayName: string;
  url: string;
  /** When true, this source provides match fixtures (not just predictions). */
  providesFixtures: boolean;
  scrape: (date?: string) => Promise<ScrapeResult>;
}

// The production-grade sources. Each is a real JSON API — no HTML scraping,
// no Cloudflare battles, no anti-bot whack-a-mole. This is the clean-source
// policy: if a source can't be reached via a stable JSON API, it doesn't run.
//
// Source priorities + weights:
//   - ESPN (0.7) — canonical fixtures + DraftKings odds + H2H + form
//   - the-odds-api (0.6) — best live odds data, multi-book aggregation
//   - football-data.org (0.5) — reliable API, top-5 leagues + UCL
//   - understat (0.5) — gold-standard xG + per-match forecast (Task D)
//   - clubelo (0.0 — TeamRating sync only, no RawPredictions)
//   - openfootball (0.3) — fixtures fallback when ESPN rate-limits
//   - openligadb (0.3) — German fixtures + goal events (MatchGoalEvent)
const SOURCES: SourceDef[] = [
  {
    name: "espn",
    displayName: "ESPN",
    url: "https://site.api.espn.com/apis/site/v2/sports/soccer",
    providesFixtures: true,
    scrape: scrapeEspn,
  },
  {
    name: "the_odds_api",
    displayName: "The Odds API",
    url: "https://the-odds-api.com",
    providesFixtures: true, // Real fixtures + multi-book odds
    scrape: scrapeTheOddsApi,
  },
  {
    name: "football_data",
    displayName: "football-data.org",
    url: "https://www.football-data.org",
    providesFixtures: true, // Real fixtures from JSON API
    scrape: scrapeFootballData,
  },
  // ── NEW (Task D): 4 truly-free no-auth sources ────────────────────────────
  // understat.com and ClubElo were removed: both failed on every run
  // ("fetch failed" / "No understat matches") and contributed 0 predictions.
  // Their Source rows are disabled automatically by ensureSources() below.
  {
    name: "openfootball",
    displayName: "openfootball/football.json",
    url: "https://github.com/openfootball/football.json",
    providesFixtures: true, // Zero-fragility fixtures fallback
    scrape: scrapeOpenFootball,
  },
  {
    name: "openligadb",
    displayName: "OpenLigaDB",
    url: "https://api.openligadb.de",
    providesFixtures: true, // German fixtures + goal events
    scrape: scrapeOpenLigaDb,
  },
];

export async function ensureSources(): Promise<void> {
  // ── 1. Upsert active sources ───────────────────────────────────────────────
  for (const s of SOURCES) {
    const existing = await db.source.findUnique({ where: { name: s.name } });
    // Starting weights (calibrated to each source's signal quality):
    //   - ESPN:              0.7 (canonical fixtures + odds + H2H + form)
    //   - the-odds-api:      0.6 (best odds data, multi-book aggregation)
    //   - football-data.org: 0.5 (reliable API, real fixtures, top-5 leagues + UCL)
    //   - understat:         0.5 (gold-standard xG + per-match forecast)
    //   - openfootball:      0.3 (fixtures fallback only — no odds/predictions)
    //   - openligadb:        0.3 (German fixtures only — limited coverage)
    //   - clubelo:           0.3 (TeamRating sync only — no RawPredictions)
    const startingWeight =
      s.name === "espn" ? 0.7 :
      s.name === "the_odds_api" ? 0.6 :
      s.name === "football_data" ? 0.5 :
      s.name === "understat" ? 0.5 :
      s.name === "clubelo" ? 0.3 :
      s.name === "openfootball" ? 0.3 :
      s.name === "openligadb" ? 0.3 :
      0.3;
    if (!existing) {
      await db.source.create({
        data: {
          name: s.name,
          displayName: s.displayName,
          url: s.url,
          weight: startingWeight,
          enabled: sourceAllowed(s.name),
        },
      });
    } else {
      // Bump weights on existing installs for the reliable API-based sources,
      // and re-enable in case it was previously disabled.
      const updates: { weight?: number; enabled?: boolean } = { enabled: sourceAllowed(s.name) };
      if (s.name === "espn" && existing.weight < 0.6) updates.weight = 0.7;
      if (s.name === "the_odds_api" && existing.weight < 0.5) updates.weight = 0.6;
      if (s.name === "football_data" && existing.weight < 0.4) updates.weight = 0.5;
      if (s.name === "understat" && existing.weight < 0.4) updates.weight = 0.5;
      await db.source.update({ where: { id: existing.id }, data: updates });
    }
  }

  // ── 2. Disable orphaned sources (legacy HTML scrapers we removed) ──────────
  // These Source rows still exist in the DB from before the cleanup. We mark
  // them enabled=false so /api/sources/status can filter them out and the
  // dashboard doesn't show 10 perpetually-failing sources. We DON'T delete
  // the rows — their RawPredictions / ScrapeLogs are audit history.
  const allSources = await db.source.findMany({ select: { id: true, name: true, enabled: true } });
  const activeNames = new Set(SOURCES.map((s) => s.name));
  for (const src of allSources) {
    if (!activeNames.has(src.name) && src.enabled) {
      await db.source.update({
        where: { id: src.id },
        data: { enabled: false },
      });
    }
  }
}

export async function ensureLeague(name: string, country: string) {
  const existing = await db.league.findUnique({ where: { name } });
  if (existing) return existing;
  return db.league.create({ data: { name, country } });
}

/**
 * Run all scrapers in parallel. ESPN is the source of truth for fixtures.
 * The prediction sites are best-effort — if they fail, we still get matches
 * from ESPN with full bookmaker odds and metadata.
 */
export async function runAllScrapers(
  targetDate?: string,
  options?: { force?: boolean }
): Promise<{
  startedAt: Date;
  finishedAt: Date;
  matchesStored: number;
  predictionsStored: number;
  results: ScrapeResult[];
  dedupe?: DedupeResult;
}> {
  await ensureSources();
  const startedAt = new Date();
  const force = options?.force === true;

  // Run all scrapers in parallel
  const activeSources = SOURCES.filter((s) => sourceAllowed(s.name));
  const results = await Promise.allSettled(activeSources.map((s) => s.scrape(targetDate)));
  const scrapeResults: ScrapeResult[] = results.map((r, i) =>
    r.status === "fulfilled"
      ? r.value
      : {
          source: activeSources[i].name,
          matches: [],
          startedAt,
          finishedAt: new Date(),
          error: String(r.reason),
        }
  );

  // Persist scrape logs
  for (const sr of scrapeResults) {
    await db.scrapeLog.create({
      data: {
        source: sr.source,
        startedAt: sr.startedAt,
        finishedAt: sr.finishedAt,
        matchesFound: sr.matches.length,
        predictionsExtracted: sr.error ? 0 : sr.matches.filter(item => forecastAllowed(sr.source, item.match.kickoffUtc, sr.finishedAt, item.prediction.raw, !!item.prediction["1x2"])).length,
        status: sr.error ? "failed" : "success",
        error: sr.error,
      },
    });
  }

  let matchesStored = 0;
  let predictionsStored = 0;

  // ─── Phase 1: store all matches from fixture-providing sources (ESPN first) ───
  // ESPN is canonical for fixtures. Run it first so match rows exist before
  // we attach predictions from the other sources.
  const fixtureResults = scrapeResults
    .filter((sr) => SOURCES.find((s) => s.name === sr.source)?.providesFixtures)
    .sort((a, b) => {
      // ESPN first
      if (a.source === "espn") return -1;
      if (b.source === "espn") return 1;
      return 0;
    });

  const matchIdByExternalId = new Map<string, string>();

  for (const sr of fixtureResults) {
    const source = await db.source.findUnique({ where: { name: sr.source } });
    if (!source || sr.error) continue;
    await db.source.update({
      where: { id: source.id },
      data: { lastScrapedAt: new Date() },
    });

    for (const item of sr.matches) {
      const m = item.match;
      const capturedAt = sr.finishedAt;
      const eligible = forecastAllowed(sr.source, m.kickoffUtc, capturedAt, item.prediction.raw, !!item.prediction["1x2"]);
      const observedOdds = eligible && item.prediction.odds ? JSON.stringify({ ...item.prediction.odds, __observedOddsV2: true, __source: sr.source, __capturedAt: capturedAt.toISOString() }) : null;
      const league = await ensureLeague(m.leagueName, m.country);

      // Extract H2H + form from ESPN's raw payload (other sources don't have it)
      const rawPayload = item.prediction.raw as Record<string, unknown> | undefined;
      const h2h = rawPayload?.h2h as unknown;
      const h2hJson = h2h ? JSON.stringify(h2h) : null;
      const homeForm = (rawPayload?.homeForm as string | undefined) ?? null;
      const awayForm = (rawPayload?.awayForm as string | undefined) ?? null;

      const match = await db.match.upsert({
        where: { externalId: m.externalId },
        create: {
          externalId: m.externalId,
          matchDate: m.matchDate,
          kickoffUtc: m.kickoffUtc,
          kickoffBrussels: m.kickoffBrussels,
          leagueId: league.id,
          homeTeam: m.homeTeam,
          awayTeam: m.awayTeam,
          status: "scheduled",
          // Persist bookmaker odds snapshot from ESPN (best-effort)
          oddsJson: observedOdds,
          // Persist H2H + form from ESPN (only set when present, never overwrite with null)
          h2hJson,
          homeForm,
          awayForm,
        },
        update: {
          // Fixture-only fallback feeds must not replace a canonical kickoff or league.
          ...(sr.source === "espn" ? { kickoffUtc: m.kickoffUtc, kickoffBrussels: m.kickoffBrussels, leagueId: league.id } : {}),
          ...(observedOdds ? { oddsJson: observedOdds } : {}),
          // Update H2H + form when ESPN provides fresh data (don't null-out existing)
          ...(h2hJson ? { h2hJson } : {}),
          ...(homeForm ? { homeForm } : {}),
          ...(awayForm ? { awayForm } : {}),
        },
      });
      matchIdByExternalId.set(m.externalId, match.id);
      matchesStored++;

      // Store ESPN's per-source prediction (with REAL bookmaker odds).
      // ── Immutability guard ─────────────────────────────────────────────────
      // Once a raw prediction is stored, it must NOT be overwritten by
      // subsequent scrapes — the user may have already seen and acted on the
      // originally-displayed pick, and the feedback loop evaluates the
      // originally-stored pick, not whatever the source says 6 hours later.
      // Default (force=false): create-only; skip if exists. Force=true:
      // overwrite payloadJson + predicted1X2/etc., preserving
      // evaluated/correct (legacy behavior, admin-only).
      if (!eligible) continue;
      const payloadJson = JSON.stringify({ ...item.prediction, raw: { ...item.prediction.raw, observedOddsV2: !!observedOdds, capturedAt: capturedAt.toISOString() } });
      const existingRaw = await db.rawPrediction.findFirst({
        where: { matchId: match.id, sourceId: source.id },
      });
      if (existingRaw && !force) {
        // Already stored — leave the original pick intact.
        continue;
      }
      if (existingRaw && force) {
        await db.rawPrediction.update({
          where: { id: existingRaw.id },
          data: {
            payloadJson,
            predicted1X2: item.prediction["1x2"] ?? null,
            predictedScore: item.prediction.correctScore ?? null,
            predictedBTTS: item.prediction.btts ?? null,
            predictedOU25: item.prediction.ou25 ?? null,
          },
        });
      } else {
        await db.rawPrediction.create({
          data: {
            matchId: match.id,
            sourceId: source.id,
            payloadJson,
            predicted1X2: item.prediction["1x2"] ?? null,
            predictedScore: item.prediction.correctScore ?? null,
            predictedBTTS: item.prediction.btts ?? null,
            predictedOU25: item.prediction.ou25 ?? null,
          },
        });
        predictionsStored++;
      }
    }
  }

  // ─── Phase 2: attach picks from prediction-only sources ────────────────────
  // These don't create new matches; they only add RawPredictions for matches
  // that already exist (matched by externalId).
  const predictionOnlyResults = scrapeResults.filter(
    (sr) => !SOURCES.find((s) => s.name === sr.source)?.providesFixtures
  );

  for (const sr of predictionOnlyResults) {
    const source = await db.source.findUnique({ where: { name: sr.source } });
    if (!source || sr.error) continue;
    await db.source.update({
      where: { id: source.id },
      data: { lastScrapedAt: new Date() },
    });

    for (const item of sr.matches) {
      if (!forecastAllowed(sr.source, item.match.kickoffUtc, sr.finishedAt, item.prediction.raw, !!item.prediction["1x2"])) continue;
      const matchId = matchIdByExternalId.get(item.match.externalId);
      if (!matchId) continue; // skip — match not in today's ESPN fixtures

      const payloadJson = JSON.stringify(item.prediction);
      const existingRaw = await db.rawPrediction.findFirst({
        where: { matchId, sourceId: source.id },
      });
      // ── Immutability guard (same as Phase 1) ───────────────────────────────
      // Once stored, a raw prediction is frozen — its originally-displayed pick
      // is what the feedback loop evaluates. Skip if exists (default) or
      // overwrite payload + pick fields (force=true, admin-only).
      if (existingRaw && !force) {
        continue;
      }
      if (existingRaw && force) {
        await db.rawPrediction.update({
          where: { id: existingRaw.id },
          data: {
            payloadJson,
            predicted1X2: item.prediction["1x2"] ?? null,
            predictedScore: item.prediction.correctScore ?? null,
            predictedBTTS: item.prediction.btts ?? null,
            predictedOU25: item.prediction.ou25 ?? null,
          },
        });
      } else {
        await db.rawPrediction.create({
          data: {
            matchId,
            sourceId: source.id,
            payloadJson,
            predicted1X2: item.prediction["1x2"] ?? null,
            predictedScore: item.prediction.correctScore ?? null,
            predictedBTTS: item.prediction.btts ?? null,
            predictedOU25: item.prediction.ou25 ?? null,
          },
        });
        predictionsStored++;
      }
    }
  }

  // ─── Phase 3: dedupe matches ────────────────────────────────────────────────
  // All sources now use the same canonical externalId format (normalizeTeam +
  // makeExternalId), so NEW scrapes won't create duplicates. But EXISTING
  // duplicate rows (from before the fix, or from any future source-name drift)
  // must be merged so the dashboard shows ONE card per fixture. This is
  // idempotent — a fast no-op when there are no duplicates.
  let dedupe: DedupeResult | undefined;
  try {
    dedupe = await dedupeMatches();
  } catch (err) {
    // Dedupe failure must NOT fail the whole pipeline — log and continue.
    console.error("[dedupe] failed:", err);
  }

  return {
    startedAt,
    finishedAt: new Date(),
    matchesStored,
    predictionsStored,
    results: scrapeResults,
    dedupe,
  };
}

/**
 * Public helper for tests / manual triggers — returns the count of ESPN
 * leagues we cover.
 */
export function getEspnLeagueCount(): number {
  return ESPN_LEAGUE_COUNT;
}
