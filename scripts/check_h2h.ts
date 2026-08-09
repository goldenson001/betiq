import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

async function main() {
  const total = await prisma.match.count();
  const withH2H = await prisma.match.count({ where: { h2hJson: { not: null } } });
  const withNonEmptyH2H = await prisma.match.count({
    where: { h2hJson: { not: null }, NOT: { h2hJson: "" } }
  });
  console.log(`Total matches:         ${total}`);
  console.log(`With h2hJson != null:  ${withH2H}`);
  console.log(`With non-empty h2h:    ${withNonEmptyH2H}`);

  // Sample upcoming/unfinished matches
  const upcoming = await prisma.match.findMany({
    where: { status: { not: "finished" } },
    take: 10,
    orderBy: { kickoffUtc: "asc" },
    select: { id: true, homeTeam: true, awayTeam: true, kickoffUtc: true, status: true, h2hJson: true, leagueId: true }
  });
  console.log(`\n--- Upcoming/unfinished matches (sample ${upcoming.length}) ---`);
  for (const m of upcoming) {
    const len = m.h2hJson ? m.h2hJson.length : 0;
    const parsed = m.h2hJson ? (() => {
      try {
        const p = JSON.parse(m.h2hJson!);
        return `totalGames=${p.totalGames}, homeWins=${p.homeWins}, draws=${p.draws}, awayWins=${p.awayWins}, lastMatches=${p.lastMatches?.length ?? 0}`;
      } catch { return "PARSE_ERROR"; }
    })() : "null";
    console.log(`  [${m.kickoffUtc?.toISOString?.() ?? m.kickoffUtc}] ${m.homeTeam} vs ${m.awayTeam} (status=${m.status}, league=${m.leagueId}) h2h_len=${len} → ${parsed}`);
  }

  // Sample finished matches (most recent first)
  const finished = await prisma.match.findMany({
    where: { status: "finished" },
    take: 5,
    orderBy: { kickoffUtc: "desc" },
    select: { id: true, homeTeam: true, awayTeam: true, kickoffUtc: true, h2hJson: true, leagueId: true }
  });
  console.log(`\n--- Finished matches (sample ${finished.length}) ---`);
  for (const m of finished) {
    const len = m.h2hJson ? m.h2hJson.length : 0;
    console.log(`  [${m.kickoffUtc?.toISOString?.() ?? m.kickoffUtc}] ${m.homeTeam} vs ${m.awayTeam} (league=${m.leagueId}) h2h_len=${len}`);
  }

  // Group h2hJson presence by leagueId (source field doesn't exist on Match)
  const byLeague = await prisma.match.groupBy({
    by: ["leagueId"],
    _count: { _all: true, h2hJson: true },
    orderBy: { _count: { id: "desc" } }
  });
  console.log(`\n--- H2H presence by league ---`);
  for (const s of byLeague) {
    console.log(`  league=${s.leagueId}: total=${s._count._all}, with_h2h=${s._count.h2hJson}`);
  }

  // Show one sample h2hJson content
  const sample = await prisma.match.findFirst({
    where: { h2hJson: { not: null } },
    orderBy: { kickoffUtc: "desc" },
    select: { homeTeam: true, awayTeam: true, h2hJson: true, leagueId: true }
  });
  if (sample) {
    console.log(`\n--- Sample H2H content ---`);
    console.log(`Match: ${sample.homeTeam} vs ${sample.awayTeam} (league=${sample.leagueId})`);
    console.log(`h2hJson (first 600 chars): ${sample.h2hJson!.slice(0, 600)}`);
  } else {
    console.log(`\n--- NO MATCHES WITH H2H FOUND ---`);
  }
}

main().finally(() => prisma.$disconnect());
