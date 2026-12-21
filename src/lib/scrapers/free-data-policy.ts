/** Fail closed: paid-capable integrations require explicit free-plan confirmation. */
export function sourceAllowed(name: string, env: Record<string, string | undefined> = process.env): boolean {
  if (name === "the_odds_api") return env.ENABLE_FREE_ODDS_API === "1" && !!env.THE_ODDS_API_KEY?.trim();
  if (name === "football_data") return env.ENABLE_FREE_FOOTBALL_DATA === "1" && !!env.FOOTBALL_DATA_API_TOKEN?.trim();
  return name === "espn" || name === "openfootball" || name === "openligadb";
}

export function validPrice(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 1;
}

/** Never treat a completed match or a fixture-only feed as a new forecast. */
export function forecastAllowed(source: string, kickoff: Date, capturedAt: Date, raw: Record<string, unknown>, hasPick: boolean): boolean {
  return hasPick && ["espn", "football_data", "the_odds_api"].includes(source)
    && Number.isFinite(kickoff.getTime()) && capturedAt.getTime() < kickoff.getTime()
    && (source !== "espn" || raw.espnStatus === "pre")
    && (source !== "football_data" || ["SCHEDULED", "TIMED"].includes(String(raw.status)));
}
