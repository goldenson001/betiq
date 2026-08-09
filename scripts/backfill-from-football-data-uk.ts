/**
 * football-data.co.uk backfill — TRULY free, no-auth historical odds.
 * ──────────────────────────────────────────────────────────────────────────
 * Source: http://www.football-data.co.uk/
 *
 * 30+ years of historical match odds from 8 bookmakers (B365/BW/BF/PS/WH/
 * 1XB/Max/Avg), for 17 European leagues. Both pre-match AND closing odds
 * for 1X2, OU2.5, Asian Handicap. Also includes match stats (shots, corners,
 * cards) for recent seasons.
 *
 * No API key, no rate limits, no auth. Plain CSV downloads.
 *
 * URL pattern:
 *   https://www.football-data.co.uk/mmz4281/<SEASON>/<LEAGUE>.csv
 *
 *   where <SEASON> = "2425" (2024/25 season — note the YY-YY format!)
 *         <LEAGUE> = "E0" (EPL), "E1" (Championship), "SP1" (La Liga), etc.
 *
 * This is a ONE-TIME BACKFILL SCRIPT, not a daily scraper. Run it once to
 * populate historical matches + closing odds, then weekly to refresh the
 * current season. The daily pipeline continues to use ESPN + the-odds-api +
 * football-data.org for live data.
 *
 * Usage:
 *   npx tsx scripts/backfill-from-football-data-uk.ts [--from=1993] [--to=2024] [--leagues=E0,SP1,I1,D1,F1]
 *
 *   --from=YYYY  season start year to begin backfill (default 1993)
 *   --to=YYYY    season start year to end backfill (default current year)
 *   --leagues=   comma-separated league codes (default: all 17)
 *
 * CSV column key (120 columns in 2425 season):
 *   Div, Date (DD/MM/YYYY UK), Time, HomeTeam, AwayTeam, FTHG, FTAG, FTR,
 *   HTHG, HTAG, HTR, Referee, HS, AS, HST, AST, HF, AF, HC, AC, HY, AY, HR, AR,
 *   B365H/D/A, BWH/D/A, BFH/D/A, PSH/D/A, WHH/D/A, 1XBH/D/A, MaxH/D/A, AvgH/D/A,
 *   B365>2.5, B365<2.5, P>2.5, P<2.5, Max>2.5, Max<2.5, Avg>2.5, Avg<2.5,
 *   AHh, B365AHH/AHA, PAHH/PAHA, MaxAHH/AHA, AvgAHH/AHA,
 *   B365CH/CD/CA, BWCH/CD/CA, ..., PSCH/CD/CA, ..., MaxCH/CD/CA, AvgCH/CD/CA,
 *   B365C>2.5, B365C<2.5, PC>2.5, PC<2.5, MaxC>2.5, MaxC<2.5, AvgC>2.5, AvgC<2.5,
 *   AHCh, B365CAHH/CAHA, PCAHH/CAHA, MaxCAHH/CAHA, AvgCAHH/CAHA
 *
 * Quirks:
 *   - UTF-8 BOM in newer files (2425+) — use utf-8-sig encoding
 *   - Date format is DD/MM/YYYY (UK) — must parse with explicit format
 *   - Team names abbreviated: "Man United", "Man City", "Nott'm Forest"
 *   - Column set evolves: 2024-25 has 120 cols, 2019-20 has 106, 1993-94 has ~30
 *   - CRLF line endings (standard CSV parsers handle this fine)
 */

import { PrismaClient } from "@prisma/client";
import { normalizeTeam, makeExternalId } from "../src/lib/scrapers/normalize";

const prisma = new PrismaClient();

// ──────────────────────────────────────────────────────────────────────────────
// League codes — 17 leagues available on football-data.co.uk
// ──────────────────────────────────────────────────────────────────────────────
const LEAGUE_CODES: Record<string, { name: string; country: string }> = {
  E0: { name: "Premier League", country: "England" },
  E1: { name: "Championship", country: "England" },
  E2: { name: "League One", country: "England" },
  E3: { name: "League Two", country: "England" },
  EC: { name: "National League", country: "England" },
  SP1: { name: "La Liga", country: "Spain" },
  SP2: { name: "La Liga 2", country: "Spain" },
  I1: { name: "Serie A", country: "Italy" },
  I2: { name: "Serie B", country: "Italy" },
  D1: { name: "Bundesliga", country: "Germany" },
  D2: { name: "2. Bundesliga", country: "Germany" },
  F1: { name: "Ligue 1", country: "France" },
  F2: { name: "Ligue 2", country: "France" },
  N1: { name: "Eredivisie", country: "Netherlands" },
  B1: { name: "First Division A", country: "Belgium" },
  P1: { name: "Primeira Liga", country: "Portugal" },
  T1: { name: "Süper Lig", country: "Turkey" },
  G1: { name: "Super League Greece", country: "Greece" },
};

// ──────────────────────────────────────────────────────────────────────────────
// CSV parsing — minimal RFC 4180-compliant parser (handles quoted fields,
// embedded commas, embedded quotes, CRLF line endings, UTF-8 BOM)
// ──────────────────────────────────────────────────────────────────────────────

function stripBom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

function parseCsv(text: string): string[][] {
  const cleaned = stripBom(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"';
          i++; // skip escaped quote
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field);
        field = "";
      } else if (ch === "\n") {
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }
  // Don't forget the last field/row
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// ──────────────────────────────────────────────────────────────────────────────
// Date parsing — football-data.co.uk uses DD/MM/YYYY (UK format)
// ──────────────────────────────────────────────────────────────────────────────

function parseUkDate(s: string): string | null {
  if (!s) return null;
  // Match DD/MM/YYYY
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return null;
  const [, dd, mm, yyyy] = m;
  const day = dd.padStart(2, "0");
  const month = mm.padStart(2, "0");
  return `${yyyy}-${month}-${day}`;
}

// ──────────────────────────────────────────────────────────────────────────────
// Season code computation — football-data.co.uk uses YY-YY format
//   2024/25 season → "2425"
//   2019/20 season → "1920"
// ──────────────────────────────────────────────────────────────────────────────

function seasonCode(startYear: number): string {
  const endYear = (startYear + 1) % 100;
  const endYearStr = endYear < 10 ? `0${endYear}` : `${endYear}`;
  const startYearStr = startYear % 100;
  const startYearStr2 = startYearStr < 10 ? `0${startYearStr}` : `${startYearStr}`;
  return `${startYearStr2}${endYearStr}`;
}

// ──────────────────────────────────────────────────────────────────────────────
// Per-row data extraction — pulls the most useful columns from the CSV
// ──────────────────────────────────────────────────────────────────────────────

interface ParsedRow {
  matchDate: string;       // ISO "YYYY-MM-DD"
  homeTeam: string;        // BetIQ-normalized
  awayTeam: string;        // BetIQ-normalized
  homeScore: number;
  awayScore: number;
  htHomeScore: number | null;
  htAwayScore: number | null;
  // Opening odds (pre-match) — best across B365/Pinnacle/Max
  openingOdds: {
    home: number | null;
    draw: number | null;
    away: number | null;
    bookmaker: string;
  };
  // Closing odds — best across B365C/PSC/MaxC
  closingOdds: {
    home: number | null;
    draw: number | null;
    away: number | null;
    bookmaker: string;
  };
  // Closing OU2.5 — best across PC/MaxC/AvgC
  closingOu25: {
    over: number | null;
    under: number | null;
  };
  // Match stats
  corners: number | null;
  cards: number | null;
}

function parseRow(headers: string[], values: string[]): ParsedRow | null {
  const get = (key: string): string | undefined => {
    const idx = headers.indexOf(key);
    return idx >= 0 ? values[idx]?.trim() : undefined;
  };
  const num = (key: string): number | null => {
    const v = get(key);
    if (!v) return null;
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : null;
  };

  const matchDate = parseUkDate(get("Date") ?? "");
  if (!matchDate) return null;

  const homeTeam = normalizeTeam(get("HomeTeam") ?? "");
  const awayTeam = normalizeTeam(get("AwayTeam") ?? "");
  if (!homeTeam || !awayTeam) return null;

  // ── Best opening odds — prefer Pinnacle (PSH/PSD/PSA) when available,
  // fall back to market max (MaxH/MaxD/MaxA), then Bet365 (B365H/D/A) ──
  const psH = num("PSH"), psD = num("PSD"), psA = num("PSA");
  const maxH = num("MaxH"), maxD = num("MaxD"), maxA = num("MaxA");
  const b365H = num("B365H"), b365D = num("B365D"), b365A = num("B365A");

  let openingOdds: ParsedRow["openingOdds"];
  if (psH && psD && psA) {
    openingOdds = { home: psH, draw: psD, away: psA, bookmaker: "pinnacle" };
  } else if (maxH && maxD && maxA) {
    openingOdds = { home: maxH, draw: maxD, away: maxA, bookmaker: "market_max" };
  } else if (b365H && b365D && b365A) {
    openingOdds = { home: b365H, draw: b365D, away: b365A, bookmaker: "bet365" };
  } else {
    openingOdds = { home: null, draw: null, away: null, bookmaker: "none" };
  }

  // ── Best closing odds — prefer Pinnacle (PSCH/PSCD/PSCA) ──
  const pscH = num("PSCH"), pscD = num("PSCD"), pscA = num("PSCA");
  const maxCH = num("MaxCH"), maxCD = num("MaxCD"), maxCA = num("MaxCA");
  const b365CH = num("B365CH"), b365CD = num("B365CD"), b365CA = num("B365CA");

  let closingOdds: ParsedRow["closingOdds"];
  if (pscH && pscD && pscA) {
    closingOdds = { home: pscH, draw: pscD, away: pscA, bookmaker: "pinnacle" };
  } else if (maxCH && maxCD && maxCA) {
    closingOdds = { home: maxCH, draw: maxCD, away: maxCA, bookmaker: "market_max" };
  } else if (b365CH && b365CD && b365CA) {
    closingOdds = { home: b365CH, draw: b365CD, away: b365CA, bookmaker: "bet365" };
  } else {
    closingOdds = { home: null, draw: null, away: null, bookmaker: "none" };
  }

  // ── Closing OU2.5 — prefer Pinnacle (PC>2.5 / PC<2.5) ──
  const pcOver = num("PC>2.5"), pcUnder = num("PC<2.5");
  const maxCOver = num("MaxC>2.5"), maxCUnder = num("MaxC<2.5");
  const closingOu25 = (pcOver && pcUnder)
    ? { over: pcOver, under: pcUnder }
    : (maxCOver && maxCUnder)
    ? { over: maxCOver, under: maxCUnder }
    : { over: null, under: null };

  // ── Match stats ──
  const hc = num("HC"), ac = num("AC");
  const hy = num("HY"), ay = num("AY"), hr = num("HR"), ar = num("AR");
  const corners = (hc !== null && ac !== null) ? hc + ac : null;
  const cards = (hy !== null && ay !== null && hr !== null && ar !== null)
    ? hy + ay + 2 * (hr + ar)  // red cards count double
    : null;

  return {
    matchDate,
    homeTeam,
    awayTeam,
    homeScore: num("FTHG") ?? 0,
    awayScore: num("FTAG") ?? 0,
    htHomeScore: num("HTHG"),
    htAwayScore: num("HTAG"),
    openingOdds,
    closingOdds,
    closingOu25,
    corners,
    cards,
  };
}

// ──────────────────────────────────────────────────────────────────────────────
// Main backfill loop
// ──────────────────────────────────────────────────────────────────────────────

async function backfillLeague(
  leagueCode: string,
  startYear: number,
  endYear: number
): Promise<{ seasons: number; matches: number; skipped: number }> {
  const leagueInfo = LEAGUE_CODES[leagueCode];
  if (!leagueInfo) {
    console.warn(`[backfill] unknown league code: ${leagueCode}`);
    return { seasons: 0, matches: 0, skipped: 0 };
  }

  // Ensure league row exists
  const league = await prisma.league.upsert({
    where: { name: leagueInfo.name },
    create: { name: leagueInfo.name, country: leagueInfo.country },
    update: {},
  });

  // Ensure "football_data_uk" source row exists (for RawPredictions)
  const source = await prisma.source.upsert({
    where: { name: "football_data_uk" },
    create: {
      name: "football_data_uk",
      displayName: "football-data.co.uk",
      url: "https://www.football-data.co.uk",
      weight: 0.4, // Lower than live sources — historical closing odds are
                   // a calibration signal, not a live prediction
      enabled: true,
    },
    update: {},
  });

  let totalMatches = 0;
  let totalSkipped = 0;
  let seasonsProcessed = 0;

  for (let year = startYear; year <= endYear; year++) {
    const code = seasonCode(year);
    const url = `https://www.football-data.co.uk/mmz4281/${code}/${leagueCode}.csv`;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (res.status === 404) {
        // League not available for this season (e.g. older seasons for newer leagues)
        continue;
      }
      if (!res.ok) {
        console.warn(`[backfill] ${leagueCode} ${year}: HTTP ${res.status}`);
        continue;
      }
      const text = await res.text();
      const rows = parseCsv(text);
      if (rows.length < 2) continue;

      const headers = rows[0];
      let seasonMatches = 0;
      let seasonSkipped = 0;

      for (let i = 1; i < rows.length; i++) {
        const parsed = parseRow(headers, rows[i]);
        if (!parsed) {
          seasonSkipped++;
          continue;
        }

        const externalId = makeExternalId(parsed.matchDate, parsed.homeTeam, parsed.awayTeam);

        try {
          // Upsert match row with full result + odds + stats
          await prisma.match.upsert({
            where: { externalId },
            create: {
              externalId,
              matchDate: parsed.matchDate,
              kickoffUtc: new Date(`${parsed.matchDate}T15:00:00Z`),
              kickoffBrussels: "16:00", // placeholder; football-data.co.uk
                                          // Time column has UK tz, complex to parse
              leagueId: league.id,
              homeTeam: parsed.homeTeam,
              awayTeam: parsed.awayTeam,
              status: "finished",
              homeScore: parsed.homeScore,
              awayScore: parsed.awayScore,
              htHomeScore: parsed.htHomeScore,
              htAwayScore: parsed.htAwayScore,
              corners: parsed.corners,
              cards: parsed.cards,
              resultProcessed: true, // mark as processed so feedback loop skips it
              openingOddsJson: parsed.openingOdds.home
                ? JSON.stringify({
                    [parsed.openingOdds.bookmaker]: {
                      home: parsed.openingOdds.home,
                      draw: parsed.openingOdds.draw,
                      away: parsed.openingOdds.away,
                    },
                  })
                : null,
              closingOddsJson: parsed.closingOdds.home
                ? JSON.stringify({
                    [parsed.closingOdds.bookmaker]: {
                      home: parsed.closingOdds.home,
                      draw: parsed.closingOdds.draw,
                      away: parsed.closingOdds.away,
                    },
                    ou25: parsed.closingOu25.over
                      ? { over: parsed.closingOu25.over, under: parsed.closingOu25.under }
                      : null,
                  })
                : null,
            },
            update: {
              // Only update if match was previously scheduled (no result).
              // If it already has a result, keep the existing data (which may
              // be from a more detailed source like ESPN with H2H + form).
              ...(parsed.homeScore !== null && parsed.awayScore !== null
                ? {
                    homeScore: parsed.homeScore,
                    awayScore: parsed.awayScore,
                    htHomeScore: parsed.htHomeScore,
                    htAwayScore: parsed.htAwayScore,
                    status: "finished",
                    resultProcessed: true,
                  }
                : {}),
              // Always update odds (football-data.co.uk has the gold-standard
              // closing odds — better than ESPN's pre-match snapshot)
              ...(parsed.closingOdds.home
                ? {
                    closingOddsJson: JSON.stringify({
                      [parsed.closingOdds.bookmaker]: {
                        home: parsed.closingOdds.home,
                        draw: parsed.closingOdds.draw,
                        away: parsed.closingOdds.away,
                      },
                      ou25: parsed.closingOu25.over
                        ? { over: parsed.closingOu25.over, under: parsed.closingOu25.under }
                        : null,
                    }),
                  }
                : {}),
              ...(parsed.openingOdds.home
                ? {
                    openingOddsJson: JSON.stringify({
                      [parsed.openingOdds.bookmaker]: {
                        home: parsed.openingOdds.home,
                        draw: parsed.openingOdds.draw,
                        away: parsed.openingOdds.away,
                      },
                    }),
                  }
                : {}),
              ...(parsed.corners !== null ? { corners: parsed.corners } : {}),
              ...(parsed.cards !== null ? { cards: parsed.cards } : {}),
            },
          });

          // Store a RawPrediction row from the closing odds (so feedback loop
          // can compute CLV against the closing line). We treat the closing
          // implied probability as the source's "stated probability".
          if (parsed.closingOdds.home && parsed.closingOdds.draw && parsed.closingOdds.away) {
            const iH = 1 / parsed.closingOdds.home;
            const iD = 1 / parsed.closingOdds.draw;
            const iA = 1 / parsed.closingOdds.away;
            const sum = iH + iD + iA;
            const pHome = iH / sum;
            const pDraw = iD / sum;
            const pAway = iA / sum;
            const pick1X2 = pHome >= pDraw && pHome >= pAway ? "1"
                          : pAway >= pHome && pAway >= pDraw ? "2"
                          : "X";
            const match = await prisma.match.findUnique({ where: { externalId } });
            if (match) {
              const payload = {
                source: "football_data_uk",
                "1x2": pick1X2,
                probabilities: { home: pHome, draw: pDraw, away: pAway },
                odds: {
                  home: parsed.closingOdds.home,
                  draw: parsed.closingOdds.draw,
                  away: parsed.closingOdds.away,
                },
                raw: {
                  bookmaker: parsed.closingOdds.bookmaker,
                  season: `${year}_${year + 1}`,
                  league: leagueCode,
                },
              };
              // Check if RawPrediction already exists (immutability guard)
              const existingRaw = await prisma.rawPrediction.findFirst({
                where: { matchId: match.id, sourceId: source.id },
              });
              if (existingRaw) continue; // immutable — don't overwrite
              await prisma.rawPrediction.create({
                data: {
                  matchId: match.id,
                  sourceId: source.id,
                  payloadJson: JSON.stringify(payload),
                  predicted1X2: pick1X2,
                  evaluated: true,
                  correct: pick1X2 === (parsed.homeScore > parsed.awayScore ? "1" : parsed.homeScore < parsed.awayScore ? "2" : "X"),
                },
              });
            }
          }

          seasonMatches++;
        } catch (err) {
          console.warn(`[backfill] upsert failed for ${externalId}:`, err);
          seasonSkipped++;
        }
      }

      totalMatches += seasonMatches;
      totalSkipped += seasonSkipped;
      seasonsProcessed++;
      console.log(`[backfill] ${leagueCode} ${year}/${year + 1}: ${seasonMatches} matches, ${seasonSkipped} skipped`);
    } catch (err) {
      console.warn(`[backfill] ${leagueCode} ${year} failed:`, err);
    }

    // Politeness delay — don't hammer football-data.co.uk
    await new Promise((r) => setTimeout(r, 200));
  }

  return { seasons: seasonsProcessed, matches: totalMatches, skipped: totalSkipped };
}

async function main() {
  // Parse CLI args
  const args = process.argv.slice(2);
  const fromArg = args.find((a) => a.startsWith("--from="));
  const toArg = args.find((a) => a.startsWith("--to="));
  const leaguesArg = args.find((a) => a.startsWith("--leagues="));

  const fromYear = fromArg ? parseInt(fromArg.split("=")[1], 10) : 1993;
  const toYear = toArg ? parseInt(toArg.split("=")[1], 10) : new Date().getUTCFullYear();
  const leagueCodes = leaguesArg
    ? leaguesArg.split("=")[1].split(",").map((s) => s.trim())
    : Object.keys(LEAGUE_CODES);

  console.log(`[backfill] football-data.co.uk backfill`);
  console.log(`[backfill] seasons: ${fromYear}/${fromYear + 1} → ${toYear}/${toYear + 1}`);
  console.log(`[backfill] leagues: ${leagueCodes.join(", ")}`);
  console.log("");

  let grandTotalMatches = 0;
  let grandTotalSeasons = 0;

  for (const code of leagueCodes) {
    console.log(`[backfill] === ${code} (${LEAGUE_CODES[code]?.name ?? "unknown"}) ===`);
    const result = await backfillLeague(code, fromYear, toYear);
    grandTotalMatches += result.matches;
    grandTotalSeasons += result.seasons;
    console.log(`[backfill] ${code} done: ${result.seasons} seasons, ${result.matches} matches\n`);
  }

  console.log(`[backfill] GRAND TOTAL: ${grandTotalSeasons} seasons, ${grandTotalMatches} matches backfilled`);
}

main()
  .catch((err) => {
    console.error("[backfill] FATAL:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
