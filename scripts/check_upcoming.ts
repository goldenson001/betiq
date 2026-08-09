import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

async function main() {
  const now = new Date();
  const upcoming = await prisma.match.count({ where: { kickoffUtc: { gt: now } } });
  console.log("Upcoming matches in DB:", upcoming);
  const withH2H = await prisma.match.count({
    where: { kickoffUtc: { gt: now }, h2hJson: { not: null } },
  });
  console.log("Upcoming with H2H:", withH2H);
  const sample = await prisma.match.findFirst({
    where: { kickoffUtc: { gt: now } },
    orderBy: { kickoffUtc: "asc" },
    select: { homeTeam: true, awayTeam: true, kickoffUtc: true, h2hJson: true, leagueId: true, status: true },
  });
  if (sample) {
    console.log(
      `Sample upcoming: ${sample.homeTeam} vs ${sample.awayTeam} @ ${sample.kickoffUtc.toISOString()} (status=${sample.status}, league=${sample.leagueId})`,
    );
    console.log(`  h2hJson length: ${sample.h2hJson?.length ?? 0}`);
    if (sample.h2hJson) {
      console.log(`  first 400 chars: ${sample.h2hJson.slice(0, 400)}`);
    }
  } else {
    console.log("No upcoming matches found yet.");
  }
}

main().finally(() => prisma.$disconnect());
