/** League/event discovery without hard-coded assumptions about the global feed. */
export interface LeagueSpec { code: string; name: string; country: string }
type Obj = Record<string, unknown>;
const obj = (x: unknown): Obj => x !== null && typeof x === "object" && !Array.isArray(x) ? x as Obj : {};
const rows = (x: unknown): unknown[] => Array.isArray(x) ? x : [];
const slug = (x: unknown): string | null => typeof x === "string" && /^[a-z0-9]+(?:[._-][a-z0-9]+)+$/.test(x) && x.length <= 80 ? x : null;
const id = (x: unknown): string | null => (typeof x === "string" || typeof x === "number") && /^\d+$/.test(String(x)) ? String(x) : null;
const uidLeague = (x: unknown): string | null => typeof x === "string" ? x.match(/(?:^|~)l:(\d+)(?:~|$)/)?.[1] ?? null : null;
const countries: Record<string, string> = {
  eng:"England", sco:"Scotland", wal:"Wales", nir:"Northern Ireland", irl:"Ireland",
  caf:"Africa", uefa:"Europe", afc:"Asia", concacaf:"North America", conmebol:"South America", ofc:"Oceania", fifa:"International",
  nga:"Nigeria", gha:"Ghana", ken:"Kenya", uga:"Uganda", tan:"Tanzania", zam:"Zambia", zim:"Zimbabwe",
  rsa:"South Africa", egy:"Egypt", mar:"Morocco", tun:"Tunisia", alg:"Algeria", sen:"Senegal", eth:"Ethiopia",
  bra:"Brazil", arg:"Argentina", mex:"Mexico", usa:"USA", can:"Canada", col:"Colombia", chl:"Chile",
  per:"Peru", bol:"Bolivia", ven:"Venezuela", ecu:"Ecuador", uru:"Uruguay", par:"Paraguay",
  crc:"Costa Rica", gua:"Guatemala", hon:"Honduras", slv:"El Salvador", pan:"Panama",
  jpn:"Japan", kor:"South Korea", chn:"China", ind:"India", idn:"Indonesia", tha:"Thailand", mas:"Malaysia",
  vie:"Vietnam", phi:"Philippines", sgp:"Singapore", hkg:"Hong Kong", sa:"Saudi Arabia", qat:"Qatar",
  uae:"United Arab Emirates", irn:"Iran", irq:"Iraq", aus:"Australia", nzl:"New Zealand",
  esp:"Spain", ita:"Italy", ger:"Germany", fra:"France", ned:"Netherlands", por:"Portugal",
  bel:"Belgium", tur:"Turkey", gre:"Greece", swi:"Switzerland", aut:"Austria", den:"Denmark",
  swe:"Sweden", nor:"Norway", fin:"Finland", pol:"Poland", cze:"Czech Republic", cro:"Croatia",
  rou:"Romania", hun:"Hungary", srb:"Serbia", bul:"Bulgaria", ukr:"Ukraine", rus:"Russia", isr:"Israel",
};
export function discoverGlobalEvents<T>(scoreboard: unknown, catalogue: unknown, baseline: readonly LeagueSpec[]): Array<{ league: LeagueSpec; event: T }> {
  const known = new Map(baseline.map(l => [l.code, l]));
  const bySlug = new Map<string, LeagueSpec>(known);
  const byId = new Map<string, string>();
  const conflicted = new Set<string>();
  for (const raw of [...rows(obj(catalogue).leagues), ...rows(obj(scoreboard).leagues)]) {
    const l = obj(raw);
    const code = slug(l.slug);
    if (!code) continue;
    const label = typeof l.name === "string" ? l.name.trim() : "";
    if (!bySlug.has(code) && label && label.length <= 160) {
      // Preserve provider identity, including distinct women's/youth competitions.
      bySlug.set(code, { code, name: label + " [" + code + "]", country: countries[code.split(".")[0]] ?? "Unknown" });
    }
    const key = id(l.id) ?? uidLeague(l.uid);
    if (key) {
      if (byId.has(key) && byId.get(key) !== code) conflicted.add(key);
      else byId.set(key, code);
    }
  }
  const found: Array<{ league: LeagueSpec; event: T }> = [];
  const seen = new Set<string>();
  for (const raw of rows(obj(scoreboard).events)) {
    const event = obj(raw);
    const eventId = id(event.id);
    if (!eventId || seen.has(eventId) || typeof event.date !== "string" || !Number.isFinite(Date.parse(event.date)) || !rows(event.competitions).length) continue;
    const metadata = obj(event.league);
    const identity = uidLeague(event.uid) ?? id(metadata.id);
    const explicit = slug(metadata.slug) ?? slug(event.leagueSlug);
    const mapped = identity && !conflicted.has(identity) ? byId.get(identity) : undefined;
    if (identity && conflicted.has(identity) || explicit && mapped && explicit !== mapped) continue;
    const code = explicit ?? mapped;
    const league = code ? bySlug.get(code) : undefined;
    if (!league) continue; // don't guess from order, team names, or an unknown ID
    seen.add(eventId);
    found.push({ league, event: raw as T });
  }
  return found;
}
