import { prisma } from "@/lib/server/db";
import type { GameDTO, TeamSummaryDTO } from "@azhl/types";
import { calendarDateQualification, type Game, type Team } from "@azhl/database";
import { getLeagueDateParts } from "@/lib/i18n/format-date";

function toTeamSummary(team: Team): TeamSummaryDTO {
  return {
    id: team.id,
    name: team.name,
    slug: team.slug,
    abbreviation: team.abbreviation,
    colors: {
      primary: team.colorPrimary,
      secondary: team.colorSecondary,
      accent: team.colorAccent,
    },
    logoUrl: team.logoUrl,
  };
}

type GameWithTeams = Game & { homeTeam: Team; awayTeam: Team };

function leagueDate(date: Date): string {
  const { year, month, day } = getLeagueDateParts(date);
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function toGameDTO(game: GameWithTeams): GameDTO {
  return {
    id: game.id,
    seasonId: game.seasonId,
    status: game.status,
    startTime: game.startTime.toISOString(),
    startTimeConfirmed: game.startTimeConfirmed,
    // A played game's date is a fact; only fixtures still to come carry the league's qualification.
    dateQualification:
      game.status === "FINAL"
        ? null
        : calendarDateQualification(game.stage, leagueDate(game.startTime)),
    venue: game.venue,
    homeTeam: toTeamSummary(game.homeTeam),
    awayTeam: toTeamSummary(game.awayTeam),
    homeScore: game.homeScore,
    awayScore: game.awayScore,
    period: game.period,
    stage: game.stage,
    matchNumber: game.matchNumber,
    decidedBy: game.decidedBy,
    homeShootoutGoals: game.homeShootoutGoals,
    awayShootoutGoals: game.awayShootoutGoals,
    homePeriodScores: game.homePeriodScores,
    awayPeriodScores: game.awayPeriodScores,
    homeShots: game.homeShots,
    awayShots: game.awayShots,
  };
}

/**
 * Every CONFIRMED game in the current season, ascending by start time. Deliberately uncached
 * (AZHL-003-R2): results change through CLI publications that can't invalidate a Next data cache,
 * and a stale score next to fresh standings or events would contradict the official record. The
 * league is small; the routes reading this are dynamic. Filtering (team/date) happens client-side.
 */
export async function getCurrentSeasonSchedule(): Promise<GameDTO[]> {
  const season = await prisma.season.findFirst({ where: { isCurrent: true } });
  if (!season) return [];

  // Only the league-confirmed calendar is public: VOIDED and UNCONFIRMED fixtures (AZHL-003
  // calendar reconciliation) stay in the database but are never shown as authoritative.
  const games = await prisma.game.findMany({
    where: { seasonId: season.id, calendarStatus: "CONFIRMED" },
    orderBy: { startTime: "asc" },
    include: { homeTeam: true, awayTeam: true },
  });

  return games.map(toGameDTO);
}

/** A CONFIRMED game by id (metadata reads; the game center itself uses getGameCenter). */
export async function getGameById(id: string): Promise<GameDTO | null> {
  const game = await prisma.game.findUnique({
    where: { id },
    include: { homeTeam: true, awayTeam: true },
  });
  return game && game.calendarStatus === "CONFIRMED" ? toGameDTO(game) : null;
}
