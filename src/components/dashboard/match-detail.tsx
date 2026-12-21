"use client";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { Separator } from "@/components/ui/separator";
import { PredictionRow, type PredictionView } from "./prediction-row";
import { marketLabel } from "@/lib/dashboard/format";
import { GeminiAnalysis } from "./gemini-analysis";
import { MatchResearch } from "./match-research";
import { MATCH_MARKET_ORDER, unavailableMarketReason } from "@/lib/dashboard/match-markets";

export interface MatchDetailView {
  id: string;
  externalId: string;
  matchDate: string;
  kickoffBrussels: string;
  homeTeam: string;
  awayTeam: string;
  status: string;
  homeScore: number | null;
  awayScore: number | null;
  htHomeScore: number | null;
  htAwayScore: number | null;
  corners: number | null;
  cards: number | null;
  homeForm: string | null;
  awayForm: string | null;
  h2hJson: string | null;
  openingOddsJson: string | null;
  closingOddsJson: string | null;
  /** D3: JSON-serialized MatchInjuryReport (per-team player lists + impact). */
  injuriesJson: string | null;
  /** D3: JSON-serialized MatchWeather (temp, wind, rain, severity). */
  weatherJson: string | null;
  /** D3: JSON-serialized BestBookOdds (per-outcome best price + bookmaker). */
  bestBookOddsJson: string | null;
  league: { id: string; name: string; country: string } | null;
  predictions: PredictionView[];
  rawPredictions: Array<{
    id: string;
    source: { name: string; displayName: string; weight: number; accuracy: number };
    predicted1X2: string | null;
    predictedScore: string | null;
    predictedBTTS: string | null;
    predictedOU25: string | null;
  }>;
}

interface Props {
  match: MatchDetailView | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const MARKET_ORDER: readonly string[] = MATCH_MARKET_ORDER;

interface H2HMatch {
  date: string | null;
  homeTeam: string;
  awayTeam: string;
  homeScore: number;
  awayScore: number;
  result: "home" | "away" | "draw";
}

interface H2HSummary {
  totalGames: number;
  homeWins: number;
  awayWins: number;
  draws: number;
  lastMatches: H2HMatch[];
}

function parseH2H(json: string | null): H2HSummary | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as H2HSummary;
  } catch {
    return null;
  }
}

/**
 * Render form string like "WLDLL" as colored badges per match.
 * Each letter gets a colored chip: W=green, D=amber, L=red.
 */
function FormBadges({ form }: { form: string | null }) {
  if (!form) return <span className="text-xs text-muted-foreground italic">N/A</span>;
  const recent = form.slice(0, 5);
  return (
    <div className="flex gap-1">
      {recent.split("").map((c, i) => (
        <span
          key={i}
          className={
            "w-5 h-5 rounded text-[10px] font-bold flex items-center justify-center " +
            (c === "W"
              ? "bg-emerald-500 text-white"
              : c === "D"
                ? "bg-amber-500 text-white"
                : c === "L"
                  ? "bg-rose-500 text-white"
                  : "bg-muted text-muted-foreground")
          }
        >
          {c}
        </span>
      ))}
    </div>
  );
}

// ──────────────────────────────────────────────────────────────────────────────
// D3: Match Context Panel — injuries + weather + best-book odds
// ──────────────────────────────────────────────────────────────────────────────
// Three real-world signals the engine now uses for probability adjustments:
//   1. Injuries (ESPN API) — per-team player lists + impact scores
//   2. Weather (Open-Meteo) — temperature, wind, rain, severity
//   3. Best-book odds (the-odds-api aggregation across 10+ sportsbooks)
//
// All three are parsed from the JSON-serialized fields on the Match row.
// Each section gracefully degrades to a "no data" placeholder when the
// enrichment fetch failed — the engine still predicts, just without that
// particular signal.
// ──────────────────────────────────────────────────────────────────────────────

interface TeamInjuryReport {
  team: string;
  outCount: number;
  doubtfulCount: number;
  questionableCount: number;
  impactScore: number;
  players: Array<{ name: string; status: string; position?: string; injury?: string }>;
}
interface MatchInjuryReport {
  home: TeamInjuryReport;
  away: TeamInjuryReport;
  netHomeAdvantage: number;
  stale: boolean;
}
interface MatchWeather {
  temperatureC: number;
  windKph: number;
  precipitationMm: number;
  humidityPct: number;
  cloudCoverPct: number;
  condition: string;
  severity: number;
  stale: boolean;
}
interface BestBookOutcome { price: number; book: string; }
type BestBookOdds = Partial<Record<string, BestBookOutcome>>;

function parseJson<T>(json: string | null): T | null {
  if (!json) return null;
  try { return JSON.parse(json) as T; } catch { return null; }
}

function MatchContextPanel({ match }: { match: MatchDetailView }) {
  const injuries = parseJson<MatchInjuryReport>(match.injuriesJson);
  const weather = parseJson<MatchWeather>(match.weatherJson);
  const bestBook = parseJson<BestBookOdds>(match.bestBookOddsJson);

  // Don't render the panel at all if we have zero context data
  if (!injuries && !weather && !bestBook) return null;

  return (
    <div className="rounded-md border border-blue-500/30 bg-blue-500/5 p-3 space-y-2">
      <div className="flex items-center gap-1.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-300">
          Match Context
        </h3>
        <span className="text-[10px] text-blue-700/70 dark:text-blue-300/70">
          · research data feeding this prediction
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {/* Injuries */}
        <div className="rounded border border-border/40 bg-background/60 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1.5">Injuries</div>
          {injuries && !injuries.stale ? (
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <div className="font-medium truncate" title={match.homeTeam}>{match.homeTeam.split(" ")[0]}</div>
                  <div className="text-[10px] text-muted-foreground">
                    {injuries.home.outCount} OUT · {injuries.home.doubtfulCount} doubtful
                  </div>
                  <div className="h-1 bg-muted rounded-full mt-1 overflow-hidden">
                    <div
                      className={"h-full " + (injuries.home.impactScore > 0.3 ? "bg-rose-500" : injuries.home.impactScore > 0.1 ? "bg-amber-500" : "bg-emerald-500")}
                      style={{ width: `${Math.min(100, injuries.home.impactScore * 100)}%` }}
                    />
                  </div>
                </div>
                <div>
                  <div className="font-medium truncate" title={match.awayTeam}>{match.awayTeam.split(" ")[0]}</div>
                  <div className="text-[10px] text-muted-foreground">
                    {injuries.away.outCount} OUT · {injuries.away.doubtfulCount} doubtful
                  </div>
                  <div className="h-1 bg-muted rounded-full mt-1 overflow-hidden">
                    <div
                      className={"h-full " + (injuries.away.impactScore > 0.3 ? "bg-rose-500" : injuries.away.impactScore > 0.1 ? "bg-amber-500" : "bg-emerald-500")}
                      style={{ width: `${Math.min(100, injuries.away.impactScore * 100)}%` }}
                    />
                  </div>
                </div>
              </div>
              {injuries.netHomeAdvantage !== 0 && (
                <div className="text-[10px] text-muted-foreground">
                  Net edge:{" "}
                  <span className={injuries.netHomeAdvantage > 0 ? "text-emerald-600 dark:text-emerald-400 font-semibold" : "text-rose-600 dark:text-rose-400 font-semibold"}>
                    {injuries.netHomeAdvantage > 0 ? match.homeTeam.split(" ")[0] : match.awayTeam.split(" ")[0]} less depleted
                  </span>
                </div>
              )}
              {(injuries.home.players.length > 0 || injuries.away.players.length > 0) && (
                <details className="text-[10px] text-muted-foreground">
                  <summary className="cursor-pointer hover:text-foreground">
                    Player list ({injuries.home.players.length + injuries.away.players.length})
                  </summary>
                  <div className="mt-1 grid grid-cols-2 gap-2">
                    <ul className="space-y-0.5">
                      {injuries.home.players.slice(0, 6).map((p, i) => (
                        <li key={i} className="truncate">
                          <span className="font-medium">{p.name}</span>
                          <span className="text-muted-foreground"> · {p.status}{p.position ? ` · ${p.position}` : ""}</span>
                        </li>
                      ))}
                    </ul>
                    <ul className="space-y-0.5">
                      {injuries.away.players.slice(0, 6).map((p, i) => (
                        <li key={i} className="truncate">
                          <span className="font-medium">{p.name}</span>
                          <span className="text-muted-foreground"> · {p.status}{p.position ? ` · ${p.position}` : ""}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </details>
              )}
            </div>
          ) : (
            <p className="text-[10px] text-muted-foreground italic">
              No injury report available. ESPN injuries endpoint returned no data
              for this league — engine predicts without injury adjustments.
            </p>
          )}
        </div>

        {/* Weather */}
        <div className="rounded border border-border/40 bg-background/60 p-2">
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground mb-1.5">Weather at kickoff</div>
          {weather && !weather.stale ? (
            <div className="space-y-1 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Condition</span>
                <span className="font-medium capitalize">{weather.condition.replace("_", " ")}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Temperature</span>
                <span className="font-mono">{weather.temperatureC.toFixed(1)}°C</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Wind</span>
                <span className="font-mono">{weather.windKph.toFixed(0)} km/h</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Precipitation</span>
                <span className="font-mono">{weather.precipitationMm.toFixed(1)} mm</span>
              </div>
              <div className="pt-1">
                <div className="flex items-center justify-between mb-0.5">
                  <span className="text-[10px] text-muted-foreground">Severity</span>
                  <span className={"text-[10px] font-semibold " + (weather.severity > 0.5 ? "text-rose-600 dark:text-rose-400" : weather.severity > 0.2 ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400")}>
                    {(weather.severity * 100).toFixed(0)}%
                  </span>
                </div>
                <div className="h-1 bg-muted rounded-full overflow-hidden">
                  <div
                    className={"h-full " + (weather.severity > 0.5 ? "bg-rose-500" : weather.severity > 0.2 ? "bg-amber-500" : "bg-emerald-500")}
                    style={{ width: `${Math.min(100, weather.severity * 100)}%` }}
                  />
                </div>
              </div>
              {weather.severity > 0.2 && (
                <p className="text-[10px] text-amber-700 dark:text-amber-300 italic pt-1">
                  Bad weather suppresses scoring — engine shifts O/U + BTTS
                  probabilities toward "under" and "no".
                </p>
              )}
            </div>
          ) : (
            <p className="text-[10px] text-muted-foreground italic">
              No weather forecast available. Open-Meteo lookup failed or timed
              out — engine predicts without weather adjustments.
            </p>
          )}
        </div>
      </div>

      {/* Best-book odds (line shopping) */}
      {bestBook && Object.keys(bestBook).length > 0 && (
        <div className="rounded border border-emerald-500/30 bg-emerald-500/5 p-2">
          <div className="text-[10px] uppercase tracking-wider text-emerald-700 dark:text-emerald-300 mb-1.5">
            Best-Book Odds (line-shopped across 10+ sportsbooks)
          </div>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(bestBook).slice(0, 8).map(([key, val]) => {
              if (!val) return null;
              return (
                <div
                  key={key}
                  className="text-[10px] px-1.5 py-0.5 rounded bg-background/80 border border-emerald-500/20"
                  title={`Best price at ${val.book}`}
                >
                  <span className="text-muted-foreground uppercase">{key}</span>{" "}
                  <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                    {val.price.toFixed(2)}
                  </span>
                  <span className="text-muted-foreground"> @ {val.book}</span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export function MatchDetailDialog({ match, open, onOpenChange }: Props) {
  if (!match) return null;
  const sorted = [...match.predictions].sort(
    (a, b) => MARKET_ORDER.indexOf(a.market) - MARKET_ORDER.indexOf(b.market) || b.confidence - a.confidence
  );
  const hasResult = match.status === "finished" && match.homeScore !== null && match.awayScore !== null;
  // Also support live matches in the detail dialog (UX gap — previously only
  // FT matches showed their score; live matches showed nothing). Defensive:
  // never render a score for scheduled / postponed / cancelled matches, even
  // if stale 0/0 values leak into the DB from a scraper bug.
  const isLive = match.status === "live" && match.homeScore !== null && match.awayScore !== null;
  const hasScore = hasResult || isLive;
  const h2h = parseH2H(match.h2hJson);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] p-0 gap-0">
        <DialogHeader className="p-5 pb-3 border-b">
          <div className="flex items-center gap-2 text-xs text-muted-foreground mb-1">
            <span className="font-mono">{match.kickoffBrussels}</span>
            <span>·</span>
            <span>{match.league?.name ?? "Unknown league"}</span>
            <span>·</span>
            <span>{match.league?.country}</span>
            {hasResult && (
              <Badge variant="secondary" className="ml-auto text-[10px]">
                FT {match.homeScore}-{match.awayScore}
              </Badge>
            )}
            {isLive && (
              <Badge
                variant="outline"
                className="ml-auto text-[10px] border-rose-400 text-rose-600 dark:text-rose-300 gap-1"
              >
                <span className="relative flex h-1.5 w-1.5">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-1.5 w-1.5 bg-rose-500" />
                </span>
                LIVE {match.homeScore}-{match.awayScore}
              </Badge>
            )}
            {!hasScore && (
              <Badge
                variant="outline"
                className="ml-auto text-[10px] text-muted-foreground border-muted-foreground/30"
                title="To be played — kickoff time shown on the left"
              >
                To be played
              </Badge>
            )}
          </div>
          <DialogTitle className="text-lg sm:text-xl flex items-center justify-between gap-3">
            <span className="truncate text-right flex-1">{match.homeTeam}</span>
            <span className="text-xs uppercase text-muted-foreground shrink-0">vs</span>
            <span className="truncate flex-1">{match.awayTeam}</span>
          </DialogTitle>
          {hasScore && (
            <DialogDescription className="text-xs">
              {isLive ? "In play" : "HT"}: {match.htHomeScore ?? "?"}-{match.htAwayScore ?? "?"} · Corners: {match.corners ?? "?"} · Cards: {match.cards ?? "?"}
            </DialogDescription>
          )}
          {!hasScore && (
            <DialogDescription className="text-xs text-muted-foreground">
              Kickoff: {match.kickoffBrussels ?? "TBD"} · Status: scheduled (not yet played)
            </DialogDescription>
          )}
        </DialogHeader>
        <ScrollArea className="max-h-[60vh]">
          <div className="p-5 space-y-5">
            {/* Gemini AI analyst (lib/ai/match-analysis) */}
            <GeminiAnalysis matchId={match.id} />

            {/* Recent form */}
            {(match.homeForm || match.awayForm) && (
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-md border border-border/50 p-3">
                  <div className="text-xs text-muted-foreground mb-1.5 truncate" title={match.homeTeam}>
                    {match.homeTeam} · Last 5
                  </div>
                  <FormBadges form={match.homeForm} />
                </div>
                <div className="rounded-md border border-border/50 p-3">
                  <div className="text-xs text-muted-foreground mb-1.5 truncate" title={match.awayTeam}>
                    {match.awayTeam} · Last 5
                  </div>
                  <FormBadges form={match.awayForm} />
                </div>
              </div>
            )}

            {/* Head-to-head */}
            {h2h && h2h.totalGames > 0 ? (
              <div className="rounded-md border border-border/50 p-3">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    Head-to-Head ({h2h.totalGames} meetings)
                  </h3>
                  <div className="flex gap-1.5 text-[10px] font-semibold">
                    <Badge variant="outline" className="border-emerald-500/40 text-emerald-600 dark:text-emerald-400">
                      {match.homeTeam.split(" ")[0]}: {h2h.homeWins}
                    </Badge>
                    <Badge variant="outline" className="border-amber-500/40 text-amber-600 dark:text-amber-400">
                      Draws: {h2h.draws}
                    </Badge>
                    <Badge variant="outline" className="border-blue-500/40 text-blue-600 dark:text-blue-400">
                      {match.awayTeam.split(" ")[0]}: {h2h.awayWins}
                    </Badge>
                  </div>
                </div>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {h2h.lastMatches.slice(0, 8).map((m, i) => (
                    <div key={i} className="flex items-center gap-2 text-xs py-1 border-b border-border/30 last:border-0">
                      <span className="text-muted-foreground font-mono text-[10px] w-24 shrink-0">
                        {m.date ? new Date(m.date).toLocaleDateString("en-GB", { year: "numeric", month: "short", day: "numeric" }) : "—"}
                      </span>
                      <span className="flex-1 truncate text-right" title={m.homeTeam}>{m.homeTeam}</span>
                      <span className={
                        "font-bold tabular-nums px-1.5 py-0.5 rounded text-[10px] " +
                        (m.result === "home"
                          ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                          : m.result === "away"
                            ? "bg-blue-500/15 text-blue-600 dark:text-blue-400"
                            : "bg-amber-500/15 text-amber-600 dark:text-amber-400")
                      }>
                        {m.homeScore}-{m.awayScore}
                      </span>
                      <span className="flex-1 truncate" title={m.awayTeam}>{m.awayTeam}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rounded-md border border-dashed border-border/40 p-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1">
                  Head-to-Head
                </h3>
                <p className="text-xs text-muted-foreground italic">
                  No head-to-head history available for this fixture. ESPN does not
                  publish previous-meetings data for every league (coverage is thinner
                  for some South American and lower-tier competitions); the prediction
                  engine automatically reallocates weight to form + Poisson signals.
                </p>
              </div>
            )}

            {/* D3: Match Context panel — injuries + weather + best-book odds.
                This is the "diligent research" data the user asked for: real
                injury reports, real weather forecasts, real multi-book line
                shopping — all in one place so the operator can verify the
                model's reasoning before placing a bet. */}
            <MatchContextPanel match={match} />
            {open && <MatchResearch key={match.id} id={match.id} home={match.homeTeam} away={match.awayTeam} date={match.matchDate} />}

            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">
                All Markets ({MARKET_ORDER.length}) · {MARKET_ORDER.filter(m=>sorted.some(p=>p.market===m)).length} available
              </h3>
              <div className="space-y-1">
                {MARKET_ORDER.map(m=>{
                  const picks=sorted.filter(p=>p.market===m);
                  return picks.length ? picks.map(p=><PredictionRow key={p.id} p={p}/>) : <div key={m} className="flex items-center justify-between gap-3 rounded border border-dashed p-2 text-xs"><span className="font-medium">{marketLabel(m)}</span><span className="text-muted-foreground text-right" title={unavailableMarketReason(m)}>Unavailable · {unavailableMarketReason(m)}</span></div>;
                })}
                {sorted.filter(p=>!MARKET_ORDER.includes(p.market)).map(p=><PredictionRow key={p.id} p={p}/>)}
              </div>
            </div>

            {match.rawPredictions.length > 0 && (
              <>
                <Separator />
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-2">
                    Source Breakdown
                  </h3>
                  <div className="space-y-2">
                    {match.rawPredictions.map((rp) => (
                      <div
                        key={rp.id}
                        className="flex items-center gap-3 py-2 px-3 rounded-md border border-border/50 text-sm"
                      >
                        <div className="flex-1">
                          <div className="font-semibold">{rp.source.displayName}</div>
                          <div className="text-xs text-muted-foreground">
                            Weight: {(rp.source.weight * 100).toFixed(0)}% · Accuracy: {(rp.source.accuracy * 100).toFixed(1)}%
                          </div>
                        </div>
                        <div className="flex gap-1.5">
                          {rp.predicted1X2 && <Badge variant="outline" className="text-[10px]">1X2: {rp.predicted1X2}</Badge>}
                          {rp.predictedScore && <Badge variant="outline" className="text-[10px]">Score: {rp.predictedScore}</Badge>}
                          {rp.predictedBTTS && <Badge variant="outline" className="text-[10px]">BTTS: {rp.predictedBTTS}</Badge>}
                          {rp.predictedOU25 && <Badge variant="outline" className="text-[10px]">O/U: {rp.predictedOU25}</Badge>}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}

export { marketLabel };
