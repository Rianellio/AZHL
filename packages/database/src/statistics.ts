import type { Prisma, PrismaClient } from "@prisma/client";
import { POINTS } from "./standings";

/**
 * AZHL statistics engine (AZHL-003). Deterministic aggregation from PUBLISHED match protocols —
 * nothing is materialized, so a correction, a re-import or a publication change is reflected
 * the next time statistics are read. See .claude/match-operations.md §Statistics.
 *
 * Rules:
 * - One competition category per aggregation (REGULAR_SEASON, PRESEASON or PLAYOFF), never mixed.
 * - The game set is the season's FINAL games of that stage (the same set standings use).
 * - Player lines exist only when EVERY game in scope has a published protocol; otherwise a
 *   player's totals would silently undercount, so `players` is null ("not available").
 * - Games played come only from verified participants (an official lineup). Roster membership
 *   and scoring events never imply attendance: without lineups for every game, gamesPlayed is null.
 * - A goal's strength is counted as power play only when the source says so.
 * - Team points follow the verified regulation (src/standings.ts) and exist only for the regular
 *   season; shots and penalty minutes are totals only when every game in scope records them.
 */

export type CompetitionStage = "REGULAR_SEASON" | "PRESEASON" | "PLAYOFF";

export interface StatsEvent {
  type: "GOAL" | "PENALTY";
  teamId: string;
  playerId: string | null;
  assist1PlayerId: string | null;
  assist2PlayerId: string | null;
  strength: "EVEN" | "POWER_PLAY" | "SHORT_HANDED" | null;
  penaltyMinutes: number | null;
}

export interface StatsProtocol {
  homeShots: number | null;
  awayShots: number | null;
  participantsVerified: boolean;
  participants: readonly { playerId: string; teamId: string }[];
  events: readonly StatsEvent[];
}

export interface StatsGame {
  id: string;
  stage: CompetitionStage;
  homeTeamId: string;
  awayTeamId: string;
  homeScore: number;
  awayScore: number;
  decidedBy: "REGULATION" | "SHOOTOUT";
  /** The published protocol, or null when the result was recorded without one. */
  protocol: StatsProtocol | null;
}

export interface PlayerStatLine {
  /** null = participation not verified for every game in scope (never inferred). */
  gamesPlayed: number | null;
  goals: number;
  assists: number;
  points: number;
  penalties: number;
  penaltyMinutes: number;
  powerPlayGoals: number;
}

export interface TeamStatLine {
  gamesPlayed: number;
  /** Regulation wins/losses; shootout results are counted separately. */
  wins: number;
  losses: number;
  shootoutWins: number;
  shootoutLosses: number;
  goalsFor: number;
  goalsAgainst: number;
  /** Regular season only (null for preseason/playoff). */
  points: number | null;
  /** null unless every game in scope records shots / has a published protocol. */
  shotsFor: number | null;
  shotsAgainst: number | null;
  penalties: number | null;
  penaltyMinutes: number | null;
}

export interface StatisticsResult {
  stage: CompetitionStage;
  games: number;
  gamesWithProtocol: number;
  gamesWithVerifiedLineup: number;
  /** Per player id; null when player statistics aren't complete for this scope. */
  players: Map<string, PlayerStatLine> | null;
  teams: Map<string, TeamStatLine>;
}

function emptyPlayer(gamesPlayed: number | null): PlayerStatLine {
  return {
    gamesPlayed,
    goals: 0,
    assists: 0,
    points: 0,
    penalties: 0,
    penaltyMinutes: 0,
    powerPlayGoals: 0,
  };
}

/** Pure aggregation over `games` restricted to `stage`. Input order never affects the result. */
export function aggregateStatistics(
  games: readonly StatsGame[],
  stage: CompetitionStage,
): StatisticsResult {
  const scope = games.filter((g) => g.stage === stage);
  const withProtocol = scope.filter((g) => g.protocol !== null);
  const withLineup = withProtocol.filter((g) => g.protocol!.participantsVerified);
  const protocolsComplete = scope.length > 0 && withProtocol.length === scope.length;
  const lineupsComplete = protocolsComplete && withLineup.length === scope.length;
  const shotsComplete =
    scope.length > 0 &&
    scope.every(
      (g) => g.protocol && g.protocol.homeShots !== null && g.protocol.awayShots !== null,
    );

  const teams = new Map<string, TeamStatLine>();
  const team = (id: string): TeamStatLine => {
    let line = teams.get(id);
    if (!line) {
      line = {
        gamesPlayed: 0,
        wins: 0,
        losses: 0,
        shootoutWins: 0,
        shootoutLosses: 0,
        goalsFor: 0,
        goalsAgainst: 0,
        points: stage === "REGULAR_SEASON" ? 0 : null,
        shotsFor: shotsComplete ? 0 : null,
        shotsAgainst: shotsComplete ? 0 : null,
        penalties: protocolsComplete ? 0 : null,
        penaltyMinutes: protocolsComplete ? 0 : null,
      };
      teams.set(id, line);
    }
    return line;
  };

  const players = protocolsComplete ? new Map<string, PlayerStatLine>() : null;
  const player = (id: string): PlayerStatLine => {
    let line = players!.get(id);
    if (!line) {
      line = emptyPlayer(lineupsComplete ? 0 : null);
      players!.set(id, line);
    }
    return line;
  };

  for (const game of scope) {
    const home = team(game.homeTeamId);
    const away = team(game.awayTeamId);
    home.gamesPlayed++;
    away.gamesPlayed++;
    home.goalsFor += game.homeScore;
    home.goalsAgainst += game.awayScore;
    away.goalsFor += game.awayScore;
    away.goalsAgainst += game.homeScore;
    const [winner, loser] = game.homeScore > game.awayScore ? [home, away] : [away, home];
    if (game.decidedBy === "SHOOTOUT") {
      winner.shootoutWins++;
      loser.shootoutLosses++;
      if (winner.points !== null) winner.points += POINTS.SHOOTOUT_WIN;
      if (loser.points !== null) loser.points += POINTS.SHOOTOUT_LOSS;
    } else {
      winner.wins++;
      loser.losses++;
      if (winner.points !== null) winner.points += POINTS.REGULATION_WIN;
      if (loser.points !== null) loser.points += POINTS.REGULATION_LOSS;
    }

    const protocol = game.protocol;
    if (!protocol) continue;
    if (shotsComplete) {
      home.shotsFor! += protocol.homeShots!;
      home.shotsAgainst! += protocol.awayShots!;
      away.shotsFor! += protocol.awayShots!;
      away.shotsAgainst! += protocol.homeShots!;
    }
    for (const event of protocol.events) {
      if (event.type === "PENALTY" && protocolsComplete) {
        const t = team(event.teamId);
        t.penalties!++;
        t.penaltyMinutes! += event.penaltyMinutes ?? 0;
      }
      if (!players) continue;
      if (event.type === "GOAL" && event.playerId) {
        const scorer = player(event.playerId);
        scorer.goals++;
        scorer.points++;
        if (event.strength === "POWER_PLAY") scorer.powerPlayGoals++;
        for (const assist of [event.assist1PlayerId, event.assist2PlayerId]) {
          if (!assist) continue;
          const line = player(assist);
          line.assists++;
          line.points++;
        }
      } else if (event.type === "PENALTY" && event.playerId) {
        const line = player(event.playerId);
        line.penalties++;
        line.penaltyMinutes += event.penaltyMinutes ?? 0;
      }
    }
    if (players && lineupsComplete) {
      for (const participant of protocol.participants) player(participant.playerId).gamesPlayed!++;
    }
  }

  return {
    stage,
    games: scope.length,
    gamesWithProtocol: withProtocol.length,
    gamesWithVerifiedLineup: withLineup.length,
    players,
    teams,
  };
}

/**
 * Loads a season's FINAL games of one stage with their PUBLISHED protocol and aggregates them.
 * Read-only and safe for the restricted web role: protocol data comes only from the published
 * projections (public_game_protocols / _events / _participants, migration 20261204120000), never
 * from the base tables, and everything is read in one REPEATABLE READ snapshot when given a
 * client (so a concurrent publication can't be half-visible).
 */
export async function loadSeasonStatistics(
  db: PrismaClient | Prisma.TransactionClient,
  seasonId: string,
  stage: CompetitionStage,
): Promise<StatisticsResult> {
  const read = async (tx: Prisma.TransactionClient) => {
    const games = await tx.$queryRaw<
      {
        id: string;
        homeTeamId: string;
        awayTeamId: string;
        homeScore: number | null;
        awayScore: number | null;
        decidedBy: "REGULATION" | "SHOOTOUT" | null;
      }[]
    >`
      SELECT "id", "homeTeamId", "awayTeamId", "homeScore", "awayScore", "decidedBy"::text AS "decidedBy"
      FROM "games"
      WHERE "seasonId" = ${seasonId} AND "stage"::text = ${stage} AND "status" = 'FINAL'
        AND "calendarStatus" = 'CONFIRMED'
      ORDER BY "id"`;
    const ids = games.map((g) => g.id);
    const [protocols, events, participants] = await Promise.all([
      tx.$queryRaw<
        {
          gameId: string;
          homeShots: number | null;
          awayShots: number | null;
          participantsVerified: boolean;
        }[]
      >`SELECT "gameId", "homeShots", "awayShots", "participantsVerified"
        FROM "public_game_protocols" WHERE "gameId" = ANY(${ids})`,
      tx.$queryRaw<(StatsEvent & { gameId: string })[]>`
        SELECT "gameId", "type"::text AS "type", "teamId", "playerId", "assist1PlayerId",
               "assist2PlayerId", "strength"::text AS "strength", "penaltyMinutes"
        FROM "public_game_events" WHERE "gameId" = ANY(${ids})
        ORDER BY "gameId", "sequence"`,
      tx.$queryRaw<{ gameId: string; playerId: string; teamId: string }[]>`
        SELECT "gameId", "playerId", "teamId" FROM "public_game_participants"
        WHERE "gameId" = ANY(${ids}) ORDER BY "gameId", "playerId"`,
    ]);
    return { games, protocols, events, participants };
  };
  const { games, protocols, events, participants } =
    "$transaction" in db
      ? await db.$transaction(read, { isolationLevel: "RepeatableRead" })
      : await read(db);

  return aggregateStatistics(
    games.map((g) => {
      if (g.homeScore === null || g.awayScore === null || g.decidedBy === null)
        throw new Error(`Game ${g.id} is FINAL but is missing its score or decidedBy.`);
      const protocol = protocols.find((p) => p.gameId === g.id);
      return {
        id: g.id,
        stage,
        homeTeamId: g.homeTeamId,
        awayTeamId: g.awayTeamId,
        homeScore: g.homeScore,
        awayScore: g.awayScore,
        decidedBy: g.decidedBy,
        protocol: protocol
          ? {
              homeShots: protocol.homeShots,
              awayShots: protocol.awayShots,
              participantsVerified: protocol.participantsVerified,
              participants: participants.filter((x) => x.gameId === g.id),
              events: events.filter((e) => e.gameId === g.id),
            }
          : null,
      };
    }),
    stage,
  );
}
