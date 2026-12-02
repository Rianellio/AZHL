import * as React from "react";
import { loadSeasonStatistics, type StatisticsResult, type TeamStatLine } from "@azhl/database";
import { prisma } from "@/lib/server/db";
import type { SkaterStatLine } from "@/lib/player-stats";
import { getCurrentSeason } from "@/lib/server/services/season.service";

/**
 * Public statistics reads (AZHL-003). Everything is derived on read from PUBLISHED protocols by
 * the shared engine (`loadSeasonStatistics`, packages/database/src/statistics.ts) — regular
 * season only on public pages; friendlies are never mixed in. Deduplicated per request (React
 * `cache`) and otherwise uncached, so a publication, correction or withdrawal shows on the next
 * request. A read failure degrades to "not available", never to a wrong number.
 */

export interface PlayerStatsIndex {
  /** The player's line, or null when not available (no game of theirs in scope yet). */
  lineFor(playerId: string, teamId: string): SkaterStatLine | null;
}

const UNAVAILABLE: PlayerStatsIndex = { lineFor: () => null };

// React's request-scoped `cache` exists only in the server-components build; elsewhere (unit
// tests) each call simply reads again.
const cache: <T extends (...args: never[]) => unknown>(fn: T) => T =
  typeof React.cache === "function" ? React.cache : (fn) => fn;

const regularSeason = cache(async (seasonId: string): Promise<StatisticsResult | null> => {
  try {
    return await loadSeasonStatistics(prisma, seasonId, "REGULAR_SEASON");
  } catch (error) {
    console.error(
      `[statistics] regular-season statistics unavailable: ${error instanceof Error ? error.name : "error"}`,
    );
    return null;
  }
});

export async function loadRegularSeasonPlayerStats(seasonId: string): Promise<PlayerStatsIndex> {
  const result = await regularSeason(seasonId);
  const lines = result?.players;
  if (!result || !lines) return UNAVAILABLE;
  const lineupsVerified = result.gamesWithVerifiedLineup === result.games;
  return {
    lineFor(playerId, teamId) {
      const line = lines.get(playerId);
      if (line) return { ...line };
      // Complete protocols mean "no event" is a true zero — but only once the team has played.
      if (!(result.teams.get(teamId)?.gamesPlayed ?? 0)) return null;
      return {
        gamesPlayed: lineupsVerified ? 0 : null,
        goals: 0,
        assists: 0,
        points: 0,
        penalties: 0,
        penaltyMinutes: 0,
        powerPlayGoals: 0,
      };
    },
  };
}

/** Regular-season team lines of the current season, by team id (null when unavailable). */
export async function getCurrentSeasonTeamStats(): Promise<ReadonlyMap<
  string,
  TeamStatLine
> | null> {
  const season = await getCurrentSeason();
  if (!season) return null;
  return (await regularSeason(season.id))?.teams ?? null;
}
