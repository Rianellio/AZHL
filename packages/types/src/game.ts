import type { TeamSummaryDTO } from "./team";

export type GameStatus = "SCHEDULED" | "LIVE" | "FINAL" | "POSTPONED";

export type GameStage = "REGULAR_SEASON" | "PLAYOFF" | "PRESEASON";

/** No overtime in AZHL — a game tied after regulation is decided by a shootout. */
export type GameDecision = "REGULATION" | "SHOOTOUT";

export interface GameDTO {
  id: string;
  seasonId: string;
  status: GameStatus;
  startTime: string;
  /** False until the league announces a face-off time; show the date with "Time TBA" instead. */
  startTimeConfirmed: boolean;
  /** The league published this (not yet played) date with a qualification — show it with the date. */
  dateQualification: "HOLIDAY_CONFIRMATION" | null;
  venue: string;
  homeTeam: TeamSummaryDTO;
  awayTeam: TeamSummaryDTO;
  homeScore: number | null;
  awayScore: number | null;
  period: number | null;
  stage: GameStage;
  matchNumber: number | null;
  decidedBy: GameDecision | null;
  homeShootoutGoals: number | null;
  awayShootoutGoals: number | null;
  homePeriodScores: number[];
  awayPeriodScores: number[];
  homeShots: number | null;
  awayShots: number | null;
}

/** A player as named in a published protocol. `id`/`name` are null while rosters are in
 * maintenance (only the jersey number worn is shown then). */
export interface GameEventPlayerDTO {
  id: string | null;
  name: string | null;
  number: number | null;
}

/** One event of a game's PUBLISHED protocol (AZHL-003). */
export interface GameEventDTO {
  type: "GOAL" | "PENALTY";
  period: number;
  /** Cumulative game clock "MM:SS" (00:00–60:00), as the protocol records it. */
  clock: string;
  /** Clock within the period, "MM:SS". */
  periodClock: string;
  teamId: string;
  /** Scorer / penalized player; null for a bench penalty. */
  player: GameEventPlayerDTO | null;
  assists: GameEventPlayerDTO[];
  /** Null = not stated by the source. */
  strength: "EVEN" | "POWER_PLAY" | "SHORT_HANDED" | null;
  penaltyMinutes: number | null;
  infraction: string | null;
  /** Running score after a goal (home, away). */
  score: { home: number; away: number } | null;
}
