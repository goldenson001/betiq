/**
 * Display-level duplicate filter for matches.
 *
 * Some fixtures arrive twice from different sources with different team
 * spellings ("Bayern Munich v Slavia Prague" and "Bayern München v Slavia
 * Praha", "Napoli v Club Brugge" and "Napoli v Club Brugge KV", "AEK Athens"
 * and "PAE AEK"…). The existing DB dedupe (lib/scrapers/dedupe.ts) only merges
 * exact normalized names, so these slip through and show two prediction cards.
 *
 * This helper does not touch the database. API routes call it before
 * returning matches so each fixture is shown once.
 *
 * Two matches are the same fixture when they kick off at the same time AND
 * both the home names and the away names share a distinctive word (a team
 * cannot play two matches at once, so this is safe).
 *
 * The kept copy is the richest one: has H2H data, then multi-book odds,
 * then more predictions, then the oldest record.
 */

const STOP = new Set(["fc", "cf", "sc", "ac", "as", "kv", "pae", "club", "clube", "de", "del", "la", "le", "the", "sad", "afc", "cd", "ud", "sv", "fk", "bk", "if"]);

const words = (s: string) =>
  new Set(
    (s || "")
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(w => w.length >= 3 && !STOP.has(w)),
  );

const compact = (s: string) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");

export function sameTeam(a: string, b: string): boolean {
  if (compact(a) === compact(b)) return true;
  const wa = words(a);
  const wb = words(b);
  for (const w of wb) if (wa.has(w)) return true;
  // Spelling variants where one word starts with the other
  // ("Hamburg" / "Hamburger", "Monchengladbach" / "Mönchengladbach").
  for (const x of wa) for (const y of wb) {
    const [s, l] = x.length <= y.length ? [x, y] : [y, x];
    if (s.length >= 5 && l.startsWith(s)) return true;
  }
  return false;
}

type DedupeMatch = {
  id: string;
  homeTeam: string;
  awayTeam: string;
  kickoffUtc: Date | string;
  h2hJson?: string | null;
  bestBookOddsJson?: string | null;
  createdAt?: Date | string;
  predictions?: unknown[];
};

const time = (d: Date | string | undefined) => (d ? new Date(d).getTime() : 0);

function richness(m: DedupeMatch): number[] {
  return [m.h2hJson ? 1 : 0, m.bestBookOddsJson ? 1 : 0, m.predictions?.length ?? 0, -time(m.createdAt)];
}

function richer(a: DedupeMatch, b: DedupeMatch): boolean {
  const ra = richness(a), rb = richness(b);
  for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] > rb[i];
  return false;
}

/** Returns the matches to show (one per fixture) and the ids that were hidden. */
export function dedupeForDisplay<T extends DedupeMatch>(matches: T[]): { kept: T[]; hiddenIds: Set<string> } {
  const groups: T[][] = [];
  for (const m of matches) {
    const g = groups.find(g =>
      time(g[0].kickoffUtc) === time(m.kickoffUtc)
      && sameTeam(g[0].homeTeam, m.homeTeam)
      && sameTeam(g[0].awayTeam, m.awayTeam));
    if (g) g.push(m); else groups.push([m]);
  }
  const keptIds = new Set<string>();
  const hiddenIds = new Set<string>();
  for (const g of groups) {
    let best = g[0];
    for (const m of g.slice(1)) if (richer(m, best)) best = m;
    keptIds.add(best.id);
    for (const m of g) if (m.id !== best.id) hiddenIds.add(m.id);
  }
  return { kept: matches.filter(m => keptIds.has(m.id)), hiddenIds };
}
