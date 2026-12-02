import { PrismaClient } from "@prisma/client";
import { MATCH_LOCK_KEY } from "../src/matches/types";
import { leagueCalendarDate } from "../src/roster/private-metadata";
import { recomputeStandings } from "../src/standings";

const prisma = new PrismaClient();

const TEAM_SEED = [
  {
    name: "Qartal",
    city: "Baku",
    abbreviation: "QAR",
    colorPrimary: "#0A0A0B",
    colorSecondary: "#F5F5F5",
    colorAccent: "#C1121F",
  },
  {
    name: "Ulduz",
    city: "Baku",
    abbreviation: "ULD",
    colorPrimary: "#0F1B2E",
    colorSecondary: "#F5F5F5",
    colorAccent: "#2C4A8C",
  },
  {
    name: "Gala",
    city: "Baku",
    abbreviation: "GAL",
    colorPrimary: "#1A1508",
    colorSecondary: "#0A0A0B",
    colorAccent: "#C9A24B",
  },
  {
    name: "Buta",
    city: "Baku",
    abbreviation: "BUT",
    colorPrimary: "#0C1A10",
    colorSecondary: "#0A0A0B",
    colorAccent: "#1F7A4D",
  },
] as const;

const AZ_TRANSLITERATION: Record<string, string> = {
  ə: "e",
  ç: "c",
  ş: "s",
  ğ: "g",
  ı: "i",
  ö: "o",
  ü: "u",
};

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[əçşğıöü]/g, (char) => AZ_TRANSLITERATION[char] ?? char)
    .replace(/\s+/g, "-");
}

const VENUE = "Heydar Aliyev Sports and Concert Complex";

const LEGACY_DEMO_ARTICLE_SLUGS = [
  "azhl-2025-26-season-preview",
  "glacier-open-season-strong",
  "league-announces-showcase-weekend",
];

const SEASON = { label: "2026-27", startDate: "2026-10-20", endDate: "2027-04-06" } as const;

/**
 * The league's CONFIRMED calendar (AZHL-003) — only fixtures whose date the league has confirmed.
 * The regular championship started on 2026-12-01; the rest of the championship calendar and the
 * total number of games are not confirmed yet, so they are not listed here (never invented). The
 * six preseason friendlies are added with their protocols once official sources are supplied.
 * Rows of the superseded October 2026 – March 2027 calendar are reconciled explicitly by
 * `calendar:reconcile` (see docs/runbooks/azhl-003-match-data.md) — the seed never deletes a game.
 * `matchNumber: null` = the league has not confirmed the official numbering.
 */
type ConfirmedFixture = {
  stage: "REGULAR_SEASON" | "PRESEASON" | "PLAYOFF";
  /** Confirmed face-off, ISO with the Asia/Baku offset. */
  start: string;
  home: string;
  away: string;
  matchNumber: number | null;
};

const CONFIRMED_CALENDAR: readonly ConfirmedFixture[] = [
  {
    stage: "REGULAR_SEASON",
    start: "2026-12-01T21:45:00+04:00",
    home: "QARTAL",
    away: "ULDUZ",
    matchNumber: null,
  },
];

/**
 * Bootstrap only: league, season, teams, fixtures, standings. Players are deliberately NOT seeded
 * and never deleted here — real rosters come from the reviewed roster importer
 * (`pnpm --filter @azhl/database roster:import`), see .claude/player-registry.md.
 */
async function main() {
  console.warn("Seeding AZHL database...");

  const league = await prisma.league.upsert({
    where: { slug: "azhl" },
    update: { name: "Azerbaijan Hockey League", shortName: "AZHL" },
    create: {
      name: "Azerbaijan Hockey League",
      shortName: "AZHL",
      slug: "azhl",
    },
  });

  const seasonStart = new Date(`${SEASON.startDate}T00:00:00Z`);
  const seasonEnd = new Date(`${SEASON.endDate}T00:00:00Z`);
  const seasonLabel = SEASON.label;

  const season = await prisma.season.upsert({
    where: { id: `${league.id}-current` },
    update: { label: seasonLabel, startDate: seasonStart, endDate: seasonEnd },
    create: {
      id: `${league.id}-current`,
      leagueId: league.id,
      label: seasonLabel,
      startDate: seasonStart,
      endDate: seasonEnd,
      isCurrent: true,
    },
  });

  const teams = [];
  for (const teamData of TEAM_SEED) {
    const team = await prisma.team.upsert({
      where: { abbreviation: teamData.abbreviation },
      update: { ...teamData },
      create: {
        ...teamData,
        slug: slugify(teamData.name),
      },
    });
    teams.push(team);
  }

  const teamByName = new Map(teams.map((team) => [team.name.toUpperCase(), team]));
  // One transaction under the match advisory lock (shared with calendar:reconcile and protocol
  // publication), so concurrent seeds and match operations serialize; each fixture has a stable
  // unique key, so even an uncooperative concurrent writer can't create a duplicate.
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${MATCH_LOCK_KEY})`;
      for (const fixture of CONFIRMED_CALENDAR) {
        const home = teamByName.get(fixture.home);
        const away = teamByName.get(fixture.away);
        if (!home || !away)
          throw new Error(
            `Calendar fixture ${fixture.start}: unknown team ${fixture.home} or ${fixture.away}.`,
          );
        const startTime = new Date(fixture.start);
        const date = leagueCalendarDate(startTime);
        const fixtureKey = `${season.label}:${fixture.stage}:${date}:${home.abbreviation}-${away.abbreviation}`;
        // The keyed row; otherwise the same pairing on the same league date (adopted with its id
        // and every reference to it, whatever its previous time, number or status).
        let existing = await tx.game.findUnique({ where: { fixtureKey }, select: { id: true } });
        if (!existing) {
          const candidates = (
            await tx.game.findMany({
              where: {
                seasonId: season.id,
                stage: fixture.stage,
                homeTeamId: home.id,
                awayTeamId: away.id,
                calendarStatus: { not: "VOIDED" },
                fixtureKey: null,
              },
              select: { id: true, startTime: true },
            })
          ).filter((game) => leagueCalendarDate(game.startTime) === date);
          if (candidates.length > 1)
            throw new Error(
              `Calendar fixture ${fixture.start}: ${candidates.length} existing rows match.`,
            );
          existing = candidates[0] ?? null;
        }
        const data = {
          fixtureKey,
          startTime,
          startTimeConfirmed: true,
          calendarStatus: "CONFIRMED" as const,
          venue: VENUE,
          ...(fixture.matchNumber !== null ? { matchNumber: fixture.matchNumber } : {}),
        };
        if (existing) await tx.game.update({ where: { id: existing.id }, data });
        else
          await tx.game.create({
            data: {
              ...data,
              seasonId: season.id,
              stage: fixture.stage,
              homeTeamId: home.id,
              awayTeamId: away.id,
              matchNumber: fixture.matchNumber,
              status: "SCHEDULED",
            },
          });
      }
      // Surface commit-time consistency checks inside the transaction (Prisma interactive
      // transactions don't report errors raised at COMMIT).
      await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
    },
    { maxWait: 30_000, timeout: 60_000 },
  );
  const gameCount = CONFIRMED_CALENDAR.length;

  // Every league team is in the table from the start, however few fixtures are confirmed yet
  // (recomputeStandings keeps every team that already has a row; ranks are set right below).
  for (const team of teams) {
    await prisma.standing.upsert({
      where: { seasonId_teamId: { seasonId: season.id, teamId: team.id } },
      update: {},
      create: { seasonId: season.id, teamId: team.id, rank: 0 },
    });
  }

  await recomputeStandings(season.id, prisma);
  await prisma.newsArticle.deleteMany({ where: { slug: { in: LEGACY_DEMO_ARTICLE_SLUGS } } });

  console.warn(
    `Seed complete: 1 league, 1 season, ${teams.length} teams, ${gameCount} confirmed fixture(s), 0 articles. Players: unchanged (use roster:import).`,
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
