import { PrismaClient } from "@prisma/client";
import { MATCH_LOCK_KEY } from "../src/matches/types";
import { leagueCalendarDate } from "../src/roster/private-metadata";
import { recomputeStandings } from "../src/standings";
import {
  SEASON_CALENDAR_2026_27,
  calendarDateQualification,
  fixtureKey as calendarFixtureKey,
  validateSeasonCalendar,
} from "../src/season-calendar";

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

/**
 * `startDate` is the regular-season start (the championship began on 2026-12-01). `endDate` is a
 * required placeholder, NOT a confirmed season end (the league will announce more games and the
 * playoff dates) — the public site never presents it; the regular-season end is the last fixture.
 */
const SEASON = { label: "2026-27", startDate: "2026-12-01", endDate: "2027-04-06" } as const;

/**
 * The league's CONFIRMED calendar — the official 24-game regular season (Production QA Patch 1,
 * packages/database/src/season-calendar.ts), validated before anything is written. Every game's
 * face-off (21:45 Asia/Baku) and venue are confirmed. A fixture without a confirmed time would be
 * stored at 12:00 UTC of its league date with `startTimeConfirmed = false`, and a re-run never
 * downgrades a time confirmed since.
 * Rows of the superseded October 2026 – March 2027 calendar that match a fixture (same pairing on
 * the same league date) are adopted with their id; VOIDED rows are never adopted. Nothing is
 * deleted, and official match numbers stay null (not confirmed).
 */
const CALENDAR = SEASON_CALENDAR_2026_27;

/** Every note this seed writes starts with this — so a later seed may refresh its own notes. */
const NOTE_PREFIX = "Official regular-season calendar supplied by the league operator";
const CONFIRMED_NOTE = `${NOTE_PREFIX} (Production QA Patch 1, 2026-12-03): face-off 21:45 Asia/Baku; official match number not confirmed.`;
const HOLIDAY_NOTE = `${NOTE_PREFIX} (Production QA Patch 1, 2026-12-03): face-off 21:45 Asia/Baku; March dates are subject to holiday confirmation; official match number not confirmed.`;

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

  const problems = validateSeasonCalendar(CALENDAR);
  if (CALENDAR.season !== season.label)
    problems.push(`calendar is for ${CALENDAR.season}, the current season is ${season.label}`);
  if (problems.length > 0)
    throw new Error(`The ${CALENDAR.season} calendar is invalid: ${problems.join("; ")}`);

  const teamByAbbreviation = new Map(teams.map((team) => [team.abbreviation, team]));
  // One transaction under the match advisory lock (shared with calendar:reconcile and protocol
  // publication), so concurrent seeds and match operations serialize; each fixture has a stable
  // unique key, so even an uncooperative concurrent writer can't create a duplicate.
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${MATCH_LOCK_KEY})`;
      for (const fixture of CALENDAR.fixtures) {
        const home = teamByAbbreviation.get(fixture.home);
        const away = teamByAbbreviation.get(fixture.away);
        if (!home || !away)
          throw new Error(
            `Calendar fixture ${fixture.date}: unknown team ${fixture.home} or ${fixture.away}.`,
          );
        const date = fixture.date;
        const fixtureKey = calendarFixtureKey(season.label, fixture);
        // The keyed row; otherwise the same pairing on the same league date (adopted with its id
        // and every reference to it, whatever its previous time, number or status).
        const columns = {
          id: true,
          startTime: true,
          startTimeConfirmed: true,
          calendarStatus: true,
          calendarNote: true,
        };
        let existing = await tx.game.findUnique({ where: { fixtureKey }, select: columns });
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
              select: columns,
            })
          ).filter((game) => leagueCalendarDate(game.startTime) === date);
          if (candidates.length > 1)
            throw new Error(
              `Calendar fixture ${fixtureKey}: ${candidates.length} existing rows match.`,
            );
          existing = candidates[0] ?? null;
        }
        // Time: the confirmed one; otherwise keep a time confirmed since (same league date),
        // else time TBA at 12:00 UTC of the date (the same Baku day).
        const keepConfirmedTime =
          !fixture.start &&
          existing?.startTimeConfirmed === true &&
          leagueCalendarDate(existing.startTime) === date;
        const time = fixture.start
          ? { startTime: new Date(fixture.start), startTimeConfirmed: true }
          : keepConfirmedTime
            ? {}
            : { startTime: new Date(`${date}T12:00:00Z`), startTimeConfirmed: false };
        // The calendar note records why a row entered the confirmed calendar; a row that is
        // already CONFIRMED keeps its own reconciliation record (only this seed's notes refresh).
        const note =
          existing?.calendarStatus === "CONFIRMED" &&
          !existing.calendarNote?.startsWith(NOTE_PREFIX)
            ? {}
            : {
                calendarNote:
                  calendarDateQualification(fixture.stage, date) === "HOLIDAY_CONFIRMATION"
                    ? HOLIDAY_NOTE
                    : CONFIRMED_NOTE,
              };
        const data = {
          fixtureKey,
          ...time,
          ...note,
          calendarStatus: "CONFIRMED" as const,
          venue: VENUE,
        };
        if (existing) await tx.game.update({ where: { id: existing.id }, data });
        else
          await tx.game.create({
            data: {
              startTime: new Date(`${date}T12:00:00Z`),
              ...data,
              seasonId: season.id,
              stage: fixture.stage,
              homeTeamId: home.id,
              awayTeamId: away.id,
              matchNumber: null,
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
  const gameCount = CALENDAR.fixtures.length;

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
