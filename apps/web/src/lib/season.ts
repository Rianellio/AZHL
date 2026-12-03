import type { GameDTO } from "@azhl/types";
import { getLeagueDateParts } from "@/lib/i18n/format-date";

/** Stored season label → public form: "2026-27" → "2026/27" (unchanged if not in that shape). */
export function formatSeasonLabel(label: string): string {
  return /^\d{4}-\d{2}$/.test(label) ? label.replace("-", "/") : label;
}

export type SeasonPhase = "upcoming" | "inProgress" | "complete";

export interface RegularSeasonState {
  phase: SeasonPhase;
  /** FINAL regular-season games. */
  played: number;
  /** Every confirmed regular-season fixture. */
  total: number;
  /** First and last regular-season fixture (ISO start times), null without fixtures. */
  firstGame: string | null;
  lastGame: string | null;
}

function leagueDay(date: Date | string): number {
  const { year, month, day } = getLeagueDateParts(date);
  return year * 10000 + (month + 1) * 100 + day;
}

/**
 * Regular-season state derived from the confirmed calendar and published results — never from a
 * hard-coded date: "upcoming" until the first match day (and no result), "complete" once every
 * fixture has a result, otherwise "inProgress".
 */
export function regularSeasonState(games: GameDTO[], now: Date = new Date()): RegularSeasonState {
  const regular = games
    .filter((game) => game.stage === "REGULAR_SEASON")
    .sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime());
  const played = regular.filter((game) => game.status === "FINAL").length;
  const total = regular.length;
  const firstGame = regular[0]?.startTime ?? null;
  const lastGame = regular.at(-1)?.startTime ?? null;
  const phase: SeasonPhase =
    total > 0 && played === total
      ? "complete"
      : played > 0 || (firstGame !== null && leagueDay(now) >= leagueDay(firstGame))
        ? "inProgress"
        : "upcoming";
  return { phase, played, total, firstGame, lastGame };
}
