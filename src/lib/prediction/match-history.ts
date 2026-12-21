/** Historical observations are distinct from predictions. Use only finished games before kickoff. */
export interface HistoricalMatch {
  id: string;
  kickoffUtc: Date;
  leagueId: string | null;
  homeTeam: string;
  awayTeam: string;
  homeScore: number | null;
  awayScore: number | null;
  corners: number | null;
  cards: number | null;
}
export interface FixtureIdentity { id: string; kickoffUtc: Date; leagueId: string | null; homeTeam: string; awayTeam: string }
function count(value: unknown): value is number { return typeof value === "number" && Number.isInteger(value) && value >= 0; }
export function priorMatches(rows: HistoricalMatch[], fixture: FixtureIdentity): HistoricalMatch[] {
  const identities = new Set<string>();
  if (!fixture.leagueId) return [];
  return rows.filter(r => r.id !== fixture.id && r.leagueId === fixture.leagueId && r.kickoffUtc.getTime() < fixture.kickoffUtc.getTime() && count(r.homeScore) && count(r.awayScore))
    .sort((a,b) => b.kickoffUtc.getTime() - a.kickoffUtc.getTime())
    .filter(r => {
      const key = [r.kickoffUtc.toISOString().slice(0,10),r.homeTeam,r.awayTeam].join("|");
      if (identities.has(key)) return false;
      identities.add(key); return true;
    });
}
export function venueSample(rows: HistoricalMatch[], fixture: FixtureIdentity, side: "home" | "away", limit = 12): HistoricalMatch[] {
  return priorMatches(rows,fixture).filter(r => side === "home" ? r.homeTeam === fixture.homeTeam : r.awayTeam === fixture.awayTeam).slice(0,limit);
}
/** Equal-weight home/away observed rates with Laplace smoothing; no imputed counts. */
export function observedTotal(rows: HistoricalMatch[], fixture: FixtureIdentity, market: "corners" | "cards", line: number): { pOver: number; homeN: number; awayN: number } | null {
  const home = venueSample(rows,fixture,"home").map(r => r[market]).filter(count);
  const away = venueSample(rows,fixture,"away").map(r => r[market]).filter(count);
  if (home.length < 8 || away.length < 8) return null;
  const rate = (values: number[]) => (values.filter(v => v > line).length + 1) / (values.length + 2);
  return { pOver: (rate(home)+rate(away))/2, homeN: home.length, awayN: away.length };
}
export function summarizeHistory(rows: HistoricalMatch[], fixture: FixtureIdentity) {
  const prior = priorMatches(rows,fixture);
  const meetings = prior.filter(r => (r.homeTeam === fixture.homeTeam && r.awayTeam === fixture.awayTeam) || (r.homeTeam === fixture.awayTeam && r.awayTeam === fixture.homeTeam)).slice(0,10);
  const summarize = (sample: HistoricalMatch[], team: string) => {
    const n = sample.length;
    const wins = sample.filter(r => r.homeTeam === team ? r.homeScore! > r.awayScore! : r.awayScore! > r.homeScore!).length;
    const draws = sample.filter(r => r.homeScore === r.awayScore).length;
    const btts = sample.filter(r => r.homeScore! > 0 && r.awayScore! > 0).length;
    const over25 = sample.filter(r => r.homeScore!+r.awayScore! > 2.5).length;
    const goals = sample.reduce((s,r)=>s+r.homeScore!+r.awayScore!,0);
    const avg = (market: "corners"|"cards") => {const a=sample.map(r=>r[market]).filter(count);return {n:a.length, average:a.length ? a.reduce((s,v)=>s+v,0)/a.length:null};};
    return {n,wins,draws,losses:n-wins-draws,btts,over25,averageGoals:n?goals/n:null,corners:avg("corners"),cards:avg("cards")};
  };
  return {meetings: meetings.map(r=>({date:r.kickoffUtc.toISOString(),homeTeam:r.homeTeam,awayTeam:r.awayTeam,homeScore:r.homeScore,awayScore:r.awayScore})),
    h2h:summarize(meetings,fixture.homeTeam),home:summarize(venueSample(prior,fixture,"home"),fixture.homeTeam),away:summarize(venueSample(prior,fixture,"away"),fixture.awayTeam)};
}
