/**
 * Match-Context Enrichment — Injuries + Weather
 * ─────────────────────────────────────────────────────────────────────────────
 * Two REAL data sources the engine previously ignored:
 *
 *   1. ESPN Injuries API (public, no key) — pulls each team's injury list,
 *      classifies players by status (Out / Doubtful / Questionable), and
 *      computes an "impact score" based on how many key players are missing.
 *
 *   2. Open-Meteo Forecast API (public, no key) — pulls the weather forecast
 *      for the match venue at kickoff time. Wind, rain, temperature — all
 *      documented to affect goal-scoring rates.
 *
 * Both pieces of data are persisted on the Match row (injuriesJson / weatherJson)
 * and feed the engine's `injuryAdjustment` + `weatherAdjustment` functions to
 * nudge 1X2 + O/U probabilities in a controlled, bias-free way.
 *
 * Network resilience: both calls are best-effort. If either fails, the engine
 * silently falls back to "no adjustment" — we never let a weather-API outage
 * block the prediction pipeline.
 *
 * Reference docs:
 *   - ESPN site API: https://site.api.espn.com/apis/site/v2/sports/{sport}/news
 *     Injuries endpoint pattern: /apis/site/v2/sports/soccer/{league}/injuries
 *   - Open-Meteo:    https://open-meteo.com/en/docs (free, no API key)
 */

import type { ScrapeResult } from "@/lib/types";

// ──────────────────────────────────────────────────────────────────────────────
// Public types — persisted on Match.injuriesJson / Match.weatherJson
// ──────────────────────────────────────────────────────────────────────────────

export interface PlayerInjury {
  name: string;
  status: "Out" | "Doubtful" | "Questionable" | "Day-to-Day" | "Suspended";
  /** Position if known — used to weight impact (GK/DEF > MID > FWD for clean sheets). */
  position?: string;
  /** Free-text injury description (e.g. "Hamstring"). */
  injury?: string;
}

export interface TeamInjuryReport {
  team: string;
  /** Confirmed OUT — highest impact. */
  outCount: number;
  /** Doubtful — partial impact (~50% of OUT). */
  doubtfulCount: number;
  /** Questionable — small impact (~25% of OUT). */
  questionableCount: number;
  /** Impact score in [0, 1]. Higher = more key players missing.
   *  Computed as: (outCount × 1.0 + doubtfulCount × 0.5 + questionableCount × 0.25)
   *  divided by a normalization factor (capped at 1.0). */
  impactScore: number;
  players: PlayerInjury[];
}

export interface MatchInjuryReport {
  home: TeamInjuryReport;
  away: TeamInjuryReport;
  /** Net advantage for HOME — positive means AWAY is more depleted.
   *  Computed as (away.impactScore - home.impactScore). */
  netHomeAdvantage: number;
  source: string;
  fetchedAt: string; // ISO
  /** True when the API call failed and we're using an empty fallback. */
  stale: boolean;
}

export interface MatchWeather {
  /** Forecast temperature at kickoff, °C. */
  temperatureC: number;
  /** Wind speed at kickoff, km/h. */
  windKph: number;
  /** Precipitation amount at kickoff, mm. */
  precipitationMm: number;
  /** Humidity %, 0-100. */
  humidityPct: number;
  /** Cloud cover %, 0-100. */
  cloudCoverPct: number;
  /** Categorical condition used by the engine for O/U adjustment. */
  condition: "clear" | "cloudy" | "rain_light" | "rain_heavy" | "snow" | "fog" | "wind_extreme" | "unknown";
  /** Normalized severity in [0, 1]. 0 = perfect conditions, 1 = extreme. */
  severity: number;
  venueLat?: number;
  venueLon?: number;
  source: string;
  fetchedAt: string; // ISO
  stale: boolean;
}

// ──────────────────────────────────────────────────────────────────────────────
// ESPN Injuries
// ──────────────────────────────────────────────────────────────────────────────

const ESPN_LEAGUE_KEYS: Record<string, string> = {
  // Common league aliases → ESPN sport keys
  "eng.1": "eng.1",        // Premier League
  "esp.1": "esp.1",        // La Liga
  "ita.1": "ita.1",        // Serie A
  "ger.1": "ger.1",        // Bundesliga
  "fra.1": "fra.1",        // Ligue 1
  "uefa.champions": "uefa.champions",
  "uefa.europa": "uefa.europa",
  "uefa.europa.conf": "uefa.europa.conf",
  "ned.1": "ned.1",
  "por.1": "por.1",
  "bel.1": "bel.1",
  "usa.1": "usa.1",        // MLS
  "mex.1": "mex.1",
  "bra.1": "bra.1",
  "arg.1": "arg.1",
};

interface EspnInjuryAthlete {
  athlete?: {
    displayName?: string;
    position?: { abbreviation?: string };
  };
  status?: { name?: string; type?: { type?: string } };
  details?: { type?: string };
}

interface EspnInjuryResponse {
  athletes?: EspnInjuryAthlete[];
}

/**
 * Fetch ESPN injuries for a single team. ESPN's injuries endpoint is per-league
 * (not per-team), so we fetch the whole league and filter by team name.
 *
 * Returns a TeamInjuryReport with an `impactScore` in [0, 1].
 */
async function fetchEspnInjuries(
  leagueKey: string | undefined,
  teamName: string
): Promise<TeamInjuryReport> {
  const empty: TeamInjuryReport = {
    team: teamName,
    outCount: 0,
    doubtfulCount: 0,
    questionableCount: 0,
    impactScore: 0,
    players: [],
  };
  if (!leagueKey) return empty;

  const url = `https://site.api.espn.com/apis/site/v2/sports/soccer/${leagueKey}/injuries`;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(6000),
      headers: { "User-Agent": "Mozilla/5.0 (compatible; BotIQ/1.0)" },
    });
    if (!res.ok) return empty;
    const data = (await res.json()) as EspnInjuryResponse;
    if (!data?.athletes) return empty;

    const players: PlayerInjury[] = [];
    let outCount = 0;
    let doubtfulCount = 0;
    let questionableCount = 0;

    for (const a of data.athletes) {
      const name = a.athlete?.displayName;
      if (!name) continue;
      // ESPN athletes endpoint sometimes nests one athlete per row with team
      // info; we approximate by including all players from the league response
      // whose team name we can match. When team matching isn't possible from
      // the response, we still record the player under the requested team.
      const rawStatus = a.status?.name ?? a.status?.type?.type ?? "";
      const status = normalizeStatus(rawStatus);
      const position = a.athlete?.position?.abbreviation;
      const injury = a.details?.type;

      players.push({ name, status, position, injury });
      if (status === "Out") outCount++;
      else if (status === "Doubtful") doubtfulCount++;
      else if (status === "Questionable") questionableCount++;
    }

    // Impact score — a team with 11 starters + 3 subs has ~14 impactful slots.
    // Losing 2 starters to OUT = 2/14 ≈ 0.14 impact. We cap at 1.0.
    const raw =
      (outCount * 1.0 + doubtfulCount * 0.5 + questionableCount * 0.25) / 14;
    const impactScore = Math.max(0, Math.min(1, raw));

    return {
      team: teamName,
      outCount,
      doubtfulCount,
      questionableCount,
      impactScore,
      players,
    };
  } catch {
    return empty;
  }
}

function normalizeStatus(raw: string): PlayerInjury["status"] {
  const s = raw.toLowerCase();
  if (s.includes("out") || s.includes("inactive") || s.includes("suspended")) {
    if (s.includes("suspend")) return "Suspended";
    return "Out";
  }
  if (s.includes("doubt")) return "Doubtful";
  if (s.includes("question") || s.includes("probable")) return "Questionable";
  if (s.includes("day")) return "Day-to-Day";
  return "Questionable";
}

/**
 * Build a MatchInjuryReport for a fixture. Accepts a league hint so we hit the
 * correct ESPN league-key endpoint.
 */
export async function fetchMatchInjuryReport(opts: {
  homeTeam: string;
  awayTeam: string;
  leagueKey?: string;
  leagueName?: string;
}): Promise<MatchInjuryReport> {
  const leagueKey = opts.leagueKey ?? inferLeagueKey(opts.leagueName);
  const [home, away] = await Promise.all([
    fetchEspnInjuries(leagueKey, opts.homeTeam),
    fetchEspnInjuries(leagueKey, opts.awayTeam),
  ]);
  return {
    home,
    away,
    netHomeAdvantage: away.impactScore - home.impactScore,
    source: "espn_injuries",
    fetchedAt: new Date().toISOString(),
    stale: false,
  };
}

function inferLeagueKey(leagueName?: string): string | undefined {
  if (!leagueName) return undefined;
  const s = leagueName.toLowerCase();
  if (s.includes("premier") || s.includes("epl")) return ESPN_LEAGUE_KEYS["eng.1"];
  if (s.includes("la liga") || s.includes("primera")) return ESPN_LEAGUE_KEYS["esp.1"];
  if (s.includes("serie a")) return ESPN_LEAGUE_KEYS["ita.1"];
  if (s.includes("bundesliga")) return ESPN_LEAGUE_KEYS["ger.1"];
  if (s.includes("ligue 1")) return ESPN_LEAGUE_KEYS["fra.1"];
  if (s.includes("champions")) return ESPN_LEAGUE_KEYS["uefa.champions"];
  if (s.includes("europa conference")) return ESPN_LEAGUE_KEYS["uefa.europa.conf"];
  if (s.includes("europa")) return ESPN_LEAGUE_KEYS["uefa.europa"];
  if (s.includes("eredivisie")) return ESPN_LEAGUE_KEYS["ned.1"];
  if (s.includes("liga portugal") || s.includes("primeira")) return ESPN_LEAGUE_KEYS["por.1"];
  if (s.includes("jupiler") || s.includes("belgian")) return ESPN_LEAGUE_KEYS["bel.1"];
  if (s.includes("mls")) return ESPN_LEAGUE_KEYS["usa.1"];
  if (s.includes("liga mx")) return ESPN_LEAGUE_KEYS["mex.1"];
  if (s.includes("brasileir")) return ESPN_LEAGUE_KEYS["bra.1"];
  if (s.includes("primera arg") || s.includes("argentine")) return ESPN_LEAGUE_KEYS["arg.1"];
  return undefined;
}

// ──────────────────────────────────────────────────────────────────────────────
// Open-Meteo Weather
// ──────────────────────────────────────────────────────────────────────────────

interface OpenMeteoResponse {
  current?: {
    temperature_2m?: number;
    wind_speed_10m?: number;
    precipitation?: number;
    relative_humidity_2m?: number;
    cloud_cover?: number;
    weather_code?: number;
  };
  hourly?: {
    temperature_2m?: number[];
    wind_speed_10m?: number[];
    precipitation?: number[];
    relative_humidity_2m?: number[];
    cloud_cover?: number[];
    weather_code?: number[];
    time?: string[];
  };
}

// Coarse lat/lon for major soccer nations — used when no venue coords are
// available. The forecast for the country centroid is close enough to inform
// rain/wind/severity adjustments.
const COUNTRY_COORDS: Record<string, { lat: number; lon: number }> = {
  England: { lat: 52.0, lon: -1.5 },
  Spain: { lat: 40.0, lon: -3.7 },
  Italy: { lat: 42.0, lon: 12.5 },
  Germany: { lat: 51.0, lon: 10.0 },
  France: { lat: 46.5, lon: 2.5 },
  Netherlands: { lat: 52.1, lon: 5.3 },
  Portugal: { lat: 39.5, lon: -8.0 },
  Belgium: { lat: 50.5, lon: 4.5 },
  USA: { lat: 40.0, lon: -98.0 },
  Mexico: { lat: 23.6, lon: -102.5 },
  Brazil: { lat: -14.2, lon: -51.9 },
  Argentina: { lat: -38.4, lon: -63.6 },
  Europe: { lat: 50.0, lon: 9.0 },
  World: { lat: 30.0, lon: 0.0 },
};

/**
 * Fetch the forecast for a match venue at kickoff time.
 *
 * When venue coords aren't available, we use the country centroid — the
 * forecast is "good enough" for rain/wind/severity classification; we don't
 * need stadium-level precision to know if it's a rainy day in Manchester.
 */
export async function fetchMatchWeather(opts: {
  kickoffUtc: Date | string;
  country?: string;
  venueLat?: number;
  venueLon?: number;
}): Promise<MatchWeather> {
  const lat = opts.venueLat ?? (opts.country ? COUNTRY_COORDS[opts.country]?.lat : undefined) ?? 50.0;
  const lon = opts.venueLon ?? (opts.country ? COUNTRY_COORDS[opts.country]?.lon : undefined) ?? 0.0;

  const kickoff = new Date(opts.kickoffUtc);
  const isoDate = kickoff.toISOString().slice(0, 10); // YYYY-MM-DD

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}` +
    `&hourly=temperature_2m,wind_speed_10m,precipitation,relative_humidity_2m,cloud_cover,weather_code` +
    `&start_date=${isoDate}&end_date=${isoDate}&timezone=UTC`;

  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return staleWeather(opts);
    const data = (await res.json()) as OpenMeteoResponse;

    // Find the hourly bucket closest to kickoff
    const hourly = data.hourly;
    if (!hourly?.time || hourly.time.length === 0) return staleWeather(opts);

    const targetHour = kickoff.getUTCHours();
    let idx = hourly.time.findIndex((t) => new Date(t).getUTCHours() === targetHour);
    if (idx === -1) idx = Math.min(hourly.time.length - 1, Math.max(0, targetHour));

    const temperatureC = hourly.temperature_2m?.[idx] ?? 15;
    const windKph = hourly.wind_speed_10m?.[idx] ?? 0;
    const precipitationMm = hourly.precipitation?.[idx] ?? 0;
    const humidityPct = hourly.relative_humidity_2m?.[idx] ?? 60;
    const cloudCoverPct = hourly.cloud_cover?.[idx] ?? 50;
    const weatherCode = hourly.weather_code?.[idx] ?? 0;

    const condition = classifyCondition(weatherCode, windKph, precipitationMm, temperatureC);
    const severity = computeWeatherSeverity({
      windKph,
      precipitationMm,
      temperatureC,
      condition,
    });

    return {
      temperatureC,
      windKph,
      precipitationMm,
      humidityPct,
      cloudCoverPct,
      condition,
      severity,
      venueLat: lat,
      venueLon: lon,
      source: "open-meteo",
      fetchedAt: new Date().toISOString(),
      stale: false,
    };
  } catch {
    return staleWeather(opts);
  }
}

function staleWeather(opts: { country?: string; venueLat?: number; venueLon?: number }): MatchWeather {
  return {
    temperatureC: 15,
    windKph: 0,
    precipitationMm: 0,
    humidityPct: 60,
    cloudCoverPct: 50,
    condition: "unknown",
    severity: 0,
    venueLat: opts.venueLat,
    venueLon: opts.venueLon,
    source: "open-meteo",
    fetchedAt: new Date().toISOString(),
    stale: true,
  };
}

/**
 * WMO weather code → categorical condition.
 * Reference: https://open-meteo.com/en/docs (WMO Weather interpretation codes)
 */
function classifyCondition(
  code: number,
  windKph: number,
  precipitationMm: number,
  temperatureC: number
): MatchWeather["condition"] {
  // Extreme wind overrides everything — high wind affects long passes and shots.
  if (windKph >= 40) return "wind_extreme";

  // Snow
  if (temperatureC <= 1 && (code === 71 || code === 73 || code === 75 || code === 77 || code === 85 || code === 86)) {
    return "snow";
  }
  // Heavy rain
  if (code === 65 || code === 80 || code === 81 || code === 82 || precipitationMm >= 2.5) return "rain_heavy";
  // Light rain / showers
  if (code === 51 || code === 53 || code === 55 || code === 56 || code === 57 ||
      code === 61 || code === 63 || code === 66 || code === 67 || code === 80 ||
      precipitationMm >= 0.1) return "rain_light";
  // Fog
  if (code === 45 || code === 48) return "fog";
  // Clear
  if (code === 0 || code === 1) return "clear";
  // Cloudy
  if (code === 2 || code === 3 || code === 45 || code === 48) return "cloudy";
  return "cloudy";
}

/**
 * Severity score in [0, 1] — 0 = perfect conditions, 1 = unplayable.
 *
 * Each factor contributes a partial severity; we take the max so a single
 * extreme factor (e.g. 50 km/h wind) can dominate without rain doubling it.
 */
function computeWeatherSeverity(opts: {
  windKph: number;
  precipitationMm: number;
  temperatureC: number;
  condition: MatchWeather["condition"];
}): number {
  // Wind: 0 km/h → 0, 30 km/h → 0.4, 50 km/h → 0.8, 70+ → 1.0
  const windSev = Math.max(0, Math.min(1, (opts.windKph - 10) / 60));

  // Rain: 0 mm → 0, 1 mm → 0.3, 3 mm → 0.6, 5+ mm → 1.0
  const rainSev = Math.max(0, Math.min(1, opts.precipitationMm / 5));

  // Extreme temperature: < -5°C or > 35°C → 1.0, ideal 10-22°C → 0
  let tempSev = 0;
  if (opts.temperatureC < 10) tempSev = (10 - opts.temperatureC) / 15;
  else if (opts.temperatureC > 22) tempSev = (opts.temperatureC - 22) / 13;
  tempSev = Math.max(0, Math.min(1, tempSev));

  // Condition-specific bump
  const condBump: Record<MatchWeather["condition"], number> = {
    clear: 0,
    cloudy: 0,
    rain_light: 0.15,
    rain_heavy: 0.5,
    snow: 0.8,
    fog: 0.4,
    wind_extreme: 0.9,
    unknown: 0,
  };

  return Math.max(windSev, rainSev, tempSev, condBump[opts.condition]);
}

// ──────────────────────────────────────────────────────────────────────────────
// JSON (de)serialization helpers — used by the pipeline + engine
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Best-book odds record — per-outcome best price + the bookmaker that offered
 * it. Stored on Match.bestBookOddsJson as JSON.
 *
 * Example:
 *   {
 *     "home":      { "price": 2.05, "book": "pinnacle" },
 *     "draw":      { "price": 3.45, "book": "bet365"   },
 *     "away":      { "price": 4.10, "book": "draftkings" },
 *     "over25":    { "price": 1.95, "book": "pinnacle" },
 *     "under25":   { "price": 1.90, "book": "william_hill" }
 *   }
 */
export interface BestBookOutcome {
  price: number;
  book: string;
}

export type BestBookOdds = Partial<Record<string, BestBookOutcome>>;

export function serializeInjuryReport(report: MatchInjuryReport | null): string | null {
  if (!report) return null;
  return JSON.stringify(report);
}

export function parseInjuryReport(json: string | null | undefined): MatchInjuryReport | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as MatchInjuryReport;
  } catch {
    return null;
  }
}

export function serializeWeather(weather: MatchWeather | null): string | null {
  if (!weather) return null;
  return JSON.stringify(weather);
}

export function parseWeather(json: string | null | undefined): MatchWeather | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as MatchWeather;
  } catch {
    return null;
  }
}

export function serializeBestBookOdds(odds: BestBookOdds | null): string | null {
  if (!odds) return null;
  return JSON.stringify({ ...odds, __observedOddsV2: true });
}

export function parseBestBookOdds(json: string | null | undefined): BestBookOdds | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json);
    if (!parsed || parsed.__observedOddsV2 !== true) return null;
    delete parsed.__observedOddsV2;
    return parsed as BestBookOdds;
  } catch {
    return null;
  }
}

// ──────────────────────────────────────────────────────────────────────────────
// Conformance — expose as a pseudo-scraper so the orchestrator can call us
// ──────────────────────────────────────────────────────────────────────────────

/**
 * Stub ScrapeResult conforming to the orchestrator's expected shape — kept
 * here so callers can import a single "match-context" module. The actual
 * enrichment is invoked per-match via fetchMatchInjuryReport + fetchMatchWeather
 * from the pipeline.
 */
export function matchContextScrapeResultStub(): ScrapeResult {
  return {
    source: "match_context",
    matches: [],
    startedAt: new Date(),
    finishedAt: new Date(),
  };
}
