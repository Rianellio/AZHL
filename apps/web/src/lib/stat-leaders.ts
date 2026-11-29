import type { PlayerWithTeamDTO } from "@/lib/server/services/player.service";
import type { LeaderboardEntry } from "@/components/league/stat-leaderboard-card";
import { getGoalieSeasonStats, getSkaterSeasonStats } from "@/lib/player-stats";
import { positionTranslationKey } from "@/lib/i18n/position-key";
import { formatSavePercentage } from "@/lib/stat-format";

/** Leaderboard builders shared by /stats and the team page. Only players with available stats and
 * a nonzero value qualify — today no statistics exist, so every leaderboard is an empty state, and
 * it starts populating itself once real stats exist, with no code change needed. */
export function topSkatersBy(
  skaters: PlayerWithTeamDTO[],
  statKey: "goals" | "assists" | "points",
  limit = 5,
): LeaderboardEntry[] {
  return skaters
    .flatMap((player) => {
      const stats = getSkaterSeasonStats(player);
      return stats && stats[statKey] > 0 ? [{ player, stats }] : [];
    })
    .sort((a, b) => b.stats[statKey] - a.stats[statKey])
    .slice(0, limit)
    .map(({ player, stats }) => ({
      id: player.id,
      teamSlug: player.team.slug,
      teamName: player.team.name,
      primary: player.fullName,
      positionKey: positionTranslationKey(player.position),
      value: String(stats[statKey]),
    }));
}

const GOALIE_VALUE_FORMAT = {
  wins: (value: number) => String(value),
  savePercentage: (value: number, gamesPlayed: number) => formatSavePercentage(value, gamesPlayed),
} as const;

export function topGoaliesBy(
  goalies: PlayerWithTeamDTO[],
  statKey: "wins" | "savePercentage",
  limit = 5,
): LeaderboardEntry[] {
  return goalies
    .flatMap((player) => {
      const stats = getGoalieSeasonStats(player);
      return stats && stats[statKey] > 0 ? [{ player, stats }] : [];
    })
    .sort((a, b) => b.stats[statKey] - a.stats[statKey])
    .slice(0, limit)
    .map(({ player, stats }) => ({
      id: player.id,
      teamSlug: player.team.slug,
      teamName: player.team.name,
      primary: player.fullName,
      secondaryTeamName: player.team.name,
      value: GOALIE_VALUE_FORMAT[statKey](stats[statKey], stats.gamesPlayed),
    }));
}
