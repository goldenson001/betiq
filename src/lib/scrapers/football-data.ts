/**
 * football-data.org scraper — FREE API tier (10 req/min, no charge).
 * ────────────────────────────────────────────────────────────────────
 * Provides real fixtures + bookmaker odds for the top 5 European leagues
 * (Premier League, La Liga, Serie A, Bundesliga, Ligue 1) plus Champions
 * League. This is a real JSON API — no HTML scraping, no Cloudflare, no
 * anti-bot blocks. The most reliable "other source" we can add.
 *
 * Authentication: API token via FOOTBALL_DATA_API_TOKEN env var.
 *   - Sign up at https://www.football-data.org/client/register (free)
 *   - Set FOOTBALL_DATA_API_TOKEN in your .env / Vercel env vars
 *   - If no token is set, this scraper gracefully returns empty (no error)
 *
 * Free tier covers the current season's matches for the listed competitions.
 * Odds are NOT available in the free tier (requires paid), but we still get
 * real fixtures + statuses + scores, which lets us cross-validate ESPN's
 * fixture list and add a second source of truth for "this match exists."
 *
 * Mapping competition → football-data.org code:
 *   PL  = 2021  (Premier League)
 *   PD  = 2014  (La Liga)
 *   SA  = 2019  (Serie A)
 *   BL1 = 2002  (Bundesliga)
 *   FL1 = 2015  (Ligue 1)
 *   CL  = 2001  (Champions League)
 */

import type { ScrapeResult, ScrapedMatchData } from "@/lib/types";
import { emptyScrapeResult } from "./base";
import { brusselsDateString } from "@/lib/time/brussels";
import { validPrice } from "./free-data-policy";
import { normalizeTeam, makeExternalId } from "./normalize";

const SOURCE = "football_data";
const API_BASE = "https://api.football-data.org/v4";

const COMPETITIONS = [
  { code: "PL",  name: "Premier League", country: "England",   fdCode: "PL"  },
  { code: "PD",  name: "La Liga",        country: "Spain",     fdCode: "PD"  },
  { code: "SA",  name: "Serie A",        country: "Italy",     fdCode: "SA"  },
  { code: "BL1", name: "Bundesliga",     country: "Germany",   fdCode: "BL1" },
  { code: "FL1", name: "Ligue 1",        country: "France",    fdCode: "FL1" },
  { code: "CL",  name: "Champions League", country: "Europe",  fdCode: "CL"  },
  { code: "PPL", name: "Primeira Liga", country: "Portugal", fdCode: "PPL" },
  { code: "DED", name: "Eredivisie", country: "Netherlands", fdCode: "DED" },
  { code: "ELC", name: "Championship", country: "England", fdCode: "ELC" },
  { code: "BSA", name: "Serie A Brazil", country: "Brazil", fdCode: "BSA" },
  { code: "WC", name: "FIFA World Cup", country: "World", fdCode: "WC" },
  { code: "EC", name: "European Championship", country: "Europe", fdCode: "EC" },
];

interface FdMatch {
  id: number;
  competition?: {code?: string};
  utcDate: string; // ISO 8601
  status: string;  // "SCHEDULED", "IN_PLAY", "FINISHED", etc.
  matchday?: number;
  homeTeam: { name: string; shortName?: string; tla?: string };
  awayTeam: { name: string; shortName?: string; tla?: string };
  score?: {
    fullTime?: { home?: number | null; away?: number | null };
    halfTime?: { home?: number | null; away?: number | null };
  };
  odds?: {
    homeWin?: number;
    draw?: number;
    awayWin?: number;
  }[];
}

interface FdCompetitionMatchesResponse {
  matches: FdMatch[];
  resultSet?: { count?: number };
}

/**
 * Scrape football-data.org for fixtures on a given date.
 * Returns matches with raw 1X2 picks derived from bookmaker odds (when
 * available in paid tier) or from team strength heuristics (free tier).
 */
export async function scrapeFootballData(targetDate?: string): Promise<ScrapeResult> {
  const startedAt = new Date();
  const token = process.env.ENABLE_FREE_FOOTBALL_DATA === "1" ? process.env.FOOTBALL_DATA_API_TOKEN : undefined;
  if (!token) {
    return emptyScrapeResult(
      SOURCE,
      startedAt,
      "FOOTBALL_DATA_API_TOKEN env var not set — sign up at football-data.org/client/register (free)"
    );
  }

  const date = targetDate ?? new Date().toISOString().slice(0, 10);
  try {
    // Single request across subscribed competitions: no 12-call burst.
    const next=new Date(Date.parse(date+"T00:00:00Z")+86400000).toISOString().slice(0,10);
    const previous=new Date(Date.parse(date+"T00:00:00Z")-86400000).toISOString().slice(0,10);
    const res=await fetch(`${API_BASE}/matches?dateFrom=${previous}&dateTo=${next}`,{headers:{"X-Auth-Token":token},signal:AbortSignal.timeout(10000)});
    if(!res.ok)return emptyScrapeResult(SOURCE,startedAt,"Football-data HTTP "+res.status);
    const all=(await res.json()) as FdCompetitionMatchesResponse;
    if(!Array.isArray(all.matches))return emptyScrapeResult(SOURCE,startedAt,"Malformed football-data response");
    const matches:ScrapedMatchData[]=[];
    for(const comp of COMPETITIONS){
      const data={matches:all.matches.filter(m=>m.competition?.code===comp.fdCode)};
      for (const m of data.matches) {
        if (!m.homeTeam?.name || !m.awayTeam?.name) continue;
        // Skip matches that aren't scheduled/finished (postponed, cancelled)
        if (m.status === "POSTPONED" || m.status === "CANCELLED" || m.status === "AWARDED") continue;

        const kickoffUtc = new Date(m.utcDate);
        if(!Number.isFinite(+kickoffUtc)||brusselsDateString(kickoffUtc)!==date)continue;
        const kickoffBrussels = kickoffUtc.toLocaleTimeString("en-GB", {
          hour: "2-digit",
          minute: "2-digit",
          timeZone: "Europe/Brussels",
        });

        // ── DEDUP FIX: use the SAME canonical externalId format as ESPN ──────────
        // Previously this scraper built its own `${date}:${homeSlug}:${awaySlug}`
        // with dashes + a 30-char slice, and skipped normalizeTeam(). That
        // produced a different externalId than ESPN for the same fixture
        // (e.g. "manchester-city-fc" vs ESPN's "manchestercity"), creating a
        // DUPLICATE Match row in the DB — which surfaced as a second
        // prediction card on the dashboard (without H2H, since only ESPN
        // extracts H2H). Using normalizeTeam() + makeExternalId() guarantees
        // all sources produce identical externalIds for the same match.
        const homeNorm = normalizeTeam(m.homeTeam.name);
        const awayNorm = normalizeTeam(m.awayTeam.name);
        const externalId = makeExternalId(date, homeNorm, awayNorm);

        // Derive a forecast only from a complete observed market, never the final score.
        let pick1X2: "1" | "X" | "2" | undefined;
        let odds: { home?: number; draw?: number; away?: number } | undefined;
        let probabilities: { home?: number; draw?: number; away?: number } | undefined;

        if (m.odds && m.odds.length > 0 && [m.odds[0].homeWin, m.odds[0].draw, m.odds[0].awayWin].every(validPrice)) {
          // Paid tier: real bookmaker odds available
          const o = m.odds[0];
          odds = {
            home: o.homeWin,
            draw: o.draw,
            away: o.awayWin,
          };
          // Implied probabilities (with overround removal by normalization)
          const iHome = 1 / (o.homeWin ?? 2);
          const iDraw = 1 / (o.draw ?? 3);
          const iAway = 1 / (o.awayWin ?? 2);
          const sum = iHome + iDraw + iAway;
          probabilities = {
            home: iHome / sum,
            draw: iDraw / sum,
            away: iAway / sum,
          };
          // Pick = highest implied probability
          const maxOutcome = probabilitiesMax(probabilities);
          pick1X2 = maxOutcome === "home" ? "1" : maxOutcome === "away" ? "2" : "X";
        }

        matches.push({
          match: {
            externalId,
            matchDate: date,
            kickoffUtc,
            kickoffBrussels,
            leagueName: comp.name,
            country: comp.country,
            // Store normalized team names so the dashboard shows consistent
            // "Manchester City" instead of "Manchester City FC".
            homeTeam: homeNorm,
            awayTeam: awayNorm,
          },
          prediction: {
            "1x2": pick1X2,
            odds,
            probabilities,
            raw: {
              source: "football_data",
              competition: comp.fdCode,
              matchday: m.matchday,
              status: m.status,
              score: m.score,
            },
          },
        });
      }
    }

    return {
      source: SOURCE,
      matches,
      startedAt,
      finishedAt: new Date(),
    };
  } catch {
    return emptyScrapeResult(SOURCE, startedAt, "Football-data provider request failed");
  }
}

function probabilitiesMax(p: { home?: number; draw?: number; away?: number }): "home" | "draw" | "away" {
  const h = p.home ?? 0;
  const d = p.draw ?? 0;
  const a = p.away ?? 0;
  if (h >= d && h >= a) return "home";
  if (a >= h && a >= d) return "away";
  return "draw";
}
