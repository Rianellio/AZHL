import type { PlayerSummaryDTO } from "@azhl/types";

/**
 * Player statistics source. AZHL has no statistics subsystem yet (planned: the
 * `statistics.*_season_stats` tables in .claude/database-erd.md §7), so every line is
 * `null` = "not available" — deliberately distinct from a verified all-zero line, and never a
 * generated value attached to a real person. When real statistics land, only these two functions
 * change; leaderboards, squad tables and profiles already handle both states.
 */

export interface SkaterStatLine {
  gamesPlayed: number;
  goals: number;
  assists: number;
  points: number;
  penaltyMinutes: number;
}

export interface GoalieStatLine {
  gamesPlayed: number;
  wins: number;
  losses: number;
  goalsAgainstAverage: number;
  /** Fraction in [0, 1] — format for display with formatSavePercentage. */
  savePercentage: number;
  shutouts: number;
}

export function getSkaterSeasonStats(_player: Pick<PlayerSummaryDTO, "id">): SkaterStatLine | null {
  return null;
}

export function getGoalieSeasonStats(_player: Pick<PlayerSummaryDTO, "id">): GoalieStatLine | null {
  return null;
}
