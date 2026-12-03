import type { PrismaClient } from "@prisma/client";
import { assertDeploymentTarget } from "../roster/target";
import { computeStandings, type StandingsGame } from "../standings";

/**
 * Read-only consistency check of published match data (`match:verify`). Three independent
 * layers, so a rule wrong in the TypeScript writer can't silently be "verified" by itself:
 * 1. the database's own SQL checks (`azhl_game_problems`, `azhl_standings_problems` — separate
 *    implementations of the protocol ↔ events ↔ game and standings-tally rules);
 * 2. classification of every FINAL game: protocol-managed (must carry its published protocol)
 *    vs legacy (recorded without a protocol — reported, allowed);
 * 3. optionally, hand-written expected values (`--expected <file>`) compared with raw SQL tallies
 *    of the published events and the stored standings — never with the statistics engine.
 * Ranks (tiebreakers) are checked against computeStandings; the final lottery tiebreaker is an
 * unresolved regulation requirement (alphabetical fallback).
 */

export type ExpectedResults = {
  /** abbreviation → expected standings line */
  standings: Record<
    string,
    {
      gp: number;
      w: number;
      l: number;
      sow: number;
      sol: number;
      pts: number;
      gf: number;
      ga: number;
    }
  >;
  /** import key → [goals, assists, points] (players not listed must have no scoring) */
  scoring: Record<string, [number, number, number]>;
  totals: {
    goals: number;
    assists: number;
    points: number;
    penalties: number;
    penaltyMinutes: number;
    powerPlayGoals: number;
  };
};

export async function verifyMatchData(
  prisma: PrismaClient,
  options: { target: string; seasonId: string; expected?: ExpectedResults },
): Promise<{ problems: string[]; notes: string[]; published: number }> {
  await assertDeploymentTarget(prisma, options.target);
  const problems: string[] = [];
  const notes: string[] = [];
  const games = await prisma.game.findMany({
    where: { seasonId: options.seasonId },
    orderBy: { startTime: "asc" },
    include: {
      protocols: { where: { state: "PUBLISHED" }, select: { id: true } },
      homeTeam: { select: { abbreviation: true } },
      awayTeam: { select: { abbreviation: true } },
    },
  });
  let published = 0;
  for (const game of games) {
    const label = `${game.homeTeam.abbreviation}–${game.awayTeam.abbreviation} ${game.startTime.toISOString().slice(0, 10)} (${game.id})`;
    const sql = await prisma.$queryRaw<{ problems: string[] }[]>`
      SELECT "azhl_game_problems"(${game.id}) AS problems`;
    for (const p of sql[0]?.problems ?? []) problems.push(`${label}: ${p}`);
    if (game.protocols.length > 0) published++;
    if (game.status === "FINAL" && game.protocols.length === 0) {
      if (game.protocolManaged)
        problems.push(`${label}: protocol-managed FINAL game without a published protocol`);
      else notes.push(`${label}: legacy FINAL result recorded without a protocol`);
    }
  }

  const tally = await prisma.$queryRaw<{ problems: string[] }[]>`
    SELECT "azhl_standings_problems"(${options.seasonId}) AS problems`;
  problems.push(...(tally[0]?.problems ?? []));

  // Ranks: the tally is independent above; tiebreak ordering comes from the regulation logic.
  const finals: StandingsGame[] = games
    .filter((g) => g.status === "FINAL" && g.stage === "REGULAR_SEASON")
    .map((g) => ({
      id: g.id,
      homeTeamId: g.homeTeamId,
      awayTeamId: g.awayTeamId,
      homeScore: g.homeScore!,
      awayScore: g.awayScore!,
      decidedBy: g.decidedBy!,
    }));
  const stored = await prisma.standing.findMany({
    where: { seasonId: options.seasonId },
    include: { team: { select: { abbreviation: true, name: true } } },
  });
  const ranked = computeStandings(
    stored.map((s) => s.teamId),
    finals,
    new Map(stored.map((s) => [s.teamId, s.team.name])),
  );
  for (const row of ranked) {
    const actual = stored.find((s) => s.teamId === row.teamId);
    if (actual && actual.rank !== row.rank)
      problems.push(`standings ${actual.team.abbreviation}: rank ${actual.rank} ≠ ${row.rank}`);
  }

  if (options.expected)
    problems.push(...(await compareExpected(prisma, options.seasonId, options.expected)));
  return { problems, notes, published };
}

/** Raw SQL tallies of published regular-season events and stored standings vs expected values. */
async function compareExpected(
  prisma: PrismaClient,
  seasonId: string,
  expected: ExpectedResults,
): Promise<string[]> {
  const problems: string[] = [];
  const standings = await prisma.$queryRaw<
    {
      team: string;
      gp: number;
      w: number;
      l: number;
      sow: number;
      sol: number;
      pts: number;
      gf: number;
      ga: number;
    }[]
  >`
    SELECT t."abbreviation" AS team, s."gamesPlayed" AS gp, s."wins" AS w, s."losses" AS l,
           s."shootoutWins" AS sow, s."shootoutLosses" AS sol, s."points" AS pts,
           s."goalsFor" AS gf, s."goalsAgainst" AS ga
    FROM "standings" s JOIN "teams" t ON t."id" = s."teamId" WHERE s."seasonId" = ${seasonId}`;
  for (const [team, want] of Object.entries(expected.standings)) {
    const got = standings.find((s) => s.team === team);
    const { team: _t, ...actual } = got ?? { team };
    if (JSON.stringify(actual) !== JSON.stringify(want))
      problems.push(
        `expected standings ${team} ${JSON.stringify(want)}, found ${JSON.stringify(actual)}`,
      );
  }

  const scoring = await prisma.$queryRaw<{ key: string; g: number; a: number }[]>`
    WITH ev AS (
      SELECT e.* FROM "game_events" e
      JOIN "game_protocols" p ON p."id" = e."protocolId" AND p."state" = 'PUBLISHED'
      JOIN "games" g ON g."id" = p."gameId" AND g."seasonId" = ${seasonId} AND g."stage" = 'REGULAR_SEASON'),
    credit AS (
      SELECT "playerId" AS pid, 1 AS g, 0 AS a FROM ev WHERE "type" = 'GOAL'
      UNION ALL SELECT "assist1PlayerId", 0, 1 FROM ev WHERE "assist1PlayerId" IS NOT NULL
      UNION ALL SELECT "assist2PlayerId", 0, 1 FROM ev WHERE "assist2PlayerId" IS NOT NULL)
    SELECT pl."importKey" AS key, sum(c.g)::int AS g, sum(c.a)::int AS a
    FROM credit c JOIN "players" pl ON pl."id" = c.pid GROUP BY pl."importKey"`;
  const actualScoring = new Map(scoring.map((r) => [r.key, [r.g, r.a, r.g + r.a]]));
  for (const [key, want] of Object.entries(expected.scoring)) {
    const got = actualScoring.get(key) ?? [0, 0, 0];
    if (got.join() !== want.join())
      problems.push(`expected ${key} G-A-P ${want.join("-")}, found ${got.join("-")}`);
  }
  for (const key of actualScoring.keys())
    if (!(key in expected.scoring)) problems.push(`unexpected scoring credited to ${key}`);

  const [totals] = await prisma.$queryRaw<
    { goals: number; assists: number; penalties: number; pim: number; ppg: number }[]
  >`
    SELECT count(*) FILTER (WHERE e."type" = 'GOAL')::int AS goals,
           (count(e."assist1PlayerId") + count(e."assist2PlayerId"))::int AS assists,
           count(*) FILTER (WHERE e."type" = 'PENALTY')::int AS penalties,
           COALESCE(sum(e."penaltyMinutes"), 0)::int AS pim,
           count(*) FILTER (WHERE e."strength" = 'POWER_PLAY')::int AS ppg
    FROM "game_events" e
    JOIN "game_protocols" p ON p."id" = e."protocolId" AND p."state" = 'PUBLISHED'
    JOIN "games" g ON g."id" = p."gameId" AND g."seasonId" = ${seasonId} AND g."stage" = 'REGULAR_SEASON'`;
  const actualTotals = {
    goals: totals!.goals,
    assists: totals!.assists,
    points: totals!.goals + totals!.assists,
    penalties: totals!.penalties,
    penaltyMinutes: totals!.pim,
    powerPlayGoals: totals!.ppg,
  };
  if (JSON.stringify(actualTotals) !== JSON.stringify(expected.totals))
    problems.push(
      `expected totals ${JSON.stringify(expected.totals)}, found ${JSON.stringify(actualTotals)}`,
    );
  return problems;
}
