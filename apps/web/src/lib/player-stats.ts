/**
 * Player statistics source (AZHL-003). Skater lines are derived on the server from PUBLISHED
 * official match protocols (`loadSeasonStatistics` in @azhl/database, attached to each player by
 * player.service) — regular season only. `null` = "not available": no published game yet, or a
 * FINAL game without a published protocol in scope. Games played is `null` until official
 * lineups are recorded (it is never inferred from rosters or scoring). Goaltender statistics
 * need saves/goals-against per goaltender, which protocols don't record yet — always null.
 * Never a generated value attached to a real person.
 */

export interface SkaterStatLine {
  /** null = participation not verified (no official lineups yet). */
  gamesPlayed: number | null;
  goals: number;
  assists: number;
  points: number;
  penalties: number;
  penaltyMinutes: number;
  powerPlayGoals: number;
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

export function getSkaterSeasonStats(player: {
  seasonStats?: SkaterStatLine | null;
}): SkaterStatLine | null {
  return player.seasonStats ?? null;
}

export function getGoalieSeasonStats(_player: { id: string }): GoalieStatLine | null {
  return null;
}
