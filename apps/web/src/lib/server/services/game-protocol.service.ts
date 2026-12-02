import { prisma } from "@/lib/server/db";
import type { GameDTO, GameEventDTO, GameEventPlayerDTO } from "@azhl/types";
import { getPublishedSeasonId } from "@/lib/server/services/player.service";
import { toGameDTO } from "@/lib/server/services/schedule.service";

/**
 * Game center read (AZHL-003, R2). The game row and the events of its PUBLISHED protocol are
 * read in ONE repeatable-read snapshot, so a correction or withdrawal committed meanwhile can never
 * produce a score from one revision next to events from another. Events come from the
 * `public_game_events` projection only (published revisions; drafts, superseded and withdrawn
 * revisions are unreachable for the web role). Uncached: the page is dynamic.
 *
 * Player names and profile links follow the roster publication gate (player.service): in
 * maintenance only the jersey number worn is shown. Only CONFIRMED fixtures are public.
 */
export async function getGameCenter(
  gameId: string,
): Promise<{ game: GameDTO; events: GameEventDTO[] | null } | null> {
  const [snapshot, publishedSeasonId] = await Promise.all([
    prisma.$transaction(
      async (tx) => {
        const game = await tx.game.findUnique({
          where: { id: gameId },
          include: { homeTeam: true, awayTeam: true },
        });
        if (!game || game.calendarStatus !== "CONFIRMED") return null;
        const rows = await tx.$queryRaw<EventRow[]>`
          SELECT e."type"::text AS "type", e."period", e."gameClockSeconds", e."teamId",
                 e."jerseyNumber", e."assist1JerseyNumber", e."assist2JerseyNumber",
                 e."strength"::text AS "strength", e."penaltyMinutes", e."infraction",
                 e."playerId", p."fullName" AS "playerName", p."status"::text AS "playerStatus",
                 e."assist1PlayerId", a1."fullName" AS "assist1Name", a1."status"::text AS "assist1Status",
                 e."assist2PlayerId", a2."fullName" AS "assist2Name", a2."status"::text AS "assist2Status"
          FROM "public_game_events" e
          LEFT JOIN "players" p ON p."id" = e."playerId"
          LEFT JOIN "players" a1 ON a1."id" = e."assist1PlayerId"
          LEFT JOIN "players" a2 ON a2."id" = e."assist2PlayerId"
          WHERE e."gameId" = ${gameId}
          ORDER BY e."sequence"`;
        const flag = await tx.$queryRaw<{ published: boolean }[]>`
          SELECT EXISTS (SELECT 1 FROM "public_game_protocols" WHERE "gameId" = ${gameId}) AS published`;
        return { game, rows: flag[0]?.published ? rows : null };
      },
      { isolationLevel: "RepeatableRead" },
    ),
    getPublishedSeasonId(),
  ]);
  if (!snapshot) return null;
  const { game, rows } = snapshot;

  const named = publishedSeasonId !== null;
  const person = (
    id: string | null,
    name: string | null,
    status: string | null,
    number: number | null,
  ): GameEventPlayerDTO | null => {
    if (!id) return null;
    // Archived records are invisible everywhere; only the number worn stays.
    const visible = named && status === "ACTIVE";
    return { id: visible ? id : null, name: visible ? name : null, number };
  };
  const clock = (seconds: number) =>
    `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;

  let home = 0;
  let away = 0;
  const events =
    rows?.map((event): GameEventDTO => {
      if (event.type === "GOAL") {
        if (event.teamId === game.homeTeamId) home++;
        else away++;
      }
      return {
        type: event.type,
        period: event.period,
        clock: clock(event.gameClockSeconds),
        periodClock: clock(event.gameClockSeconds - (event.period - 1) * 1200),
        teamId: event.teamId,
        player: person(event.playerId, event.playerName, event.playerStatus, event.jerseyNumber),
        assists: [
          person(
            event.assist1PlayerId,
            event.assist1Name,
            event.assist1Status,
            event.assist1JerseyNumber,
          ),
          person(
            event.assist2PlayerId,
            event.assist2Name,
            event.assist2Status,
            event.assist2JerseyNumber,
          ),
        ].filter((a): a is GameEventPlayerDTO => a !== null),
        strength: event.strength,
        penaltyMinutes: event.penaltyMinutes,
        infraction: event.infraction,
        score: event.type === "GOAL" ? { home, away } : null,
      };
    }) ?? null;
  return { game: toGameDTO(game), events };
}

type EventRow = {
  type: "GOAL" | "PENALTY";
  period: number;
  gameClockSeconds: number;
  teamId: string;
  jerseyNumber: number | null;
  assist1JerseyNumber: number | null;
  assist2JerseyNumber: number | null;
  strength: GameEventDTO["strength"];
  penaltyMinutes: number | null;
  infraction: string | null;
  playerId: string | null;
  playerName: string | null;
  playerStatus: string | null;
  assist1PlayerId: string | null;
  assist1Name: string | null;
  assist1Status: string | null;
  assist2PlayerId: string | null;
  assist2Name: string | null;
  assist2Status: string | null;
};
