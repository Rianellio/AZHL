import type { PlayerSummaryDTO } from "@azhl/types";
import {
  LINE_SLOTS,
  compareRosterOrder,
  officialLineup,
  positionGroup,
  type RinkSlot,
} from "@/lib/roster";

/**
 * View model for the team lineup (components/league/team-lineup.tsx) and the full squad. Pure
 * functions over the public roster DTO — the same official membership data the rest of the site
 * uses. Nothing is inferred: a line exists only if the league assigned skaters to it, a slot is
 * filled only by the player assigned to exactly that line and position, and a number is shown only
 * when it is confirmed (the service already withholds provisional numbers; see player.service).
 */

type LineupPlayer = Pick<PlayerSummaryDTO, "position" | "line" | "rosterStatus">;

/** Official skater lines present in the roster (any exact-slot assignment), ascending. */
export function officialLines(players: readonly LineupPlayer[]): number[] {
  const lines = new Set<number>();
  for (const p of players)
    if (
      p.line !== null &&
      p.rosterStatus === "ACTIVE" &&
      (LINE_SLOTS as readonly string[]).includes(p.position ?? "")
    )
      lines.add(p.line);
  return [...lines].sort((a, b) => a - b);
}

/** Formation rows on the rink, from the attacking end (top) to the team's own goal (bottom). */
export const FORMATION: readonly (readonly RinkSlot[])[] = [["LW", "C", "RW"], ["LD", "RD"], ["G"]];

export type LineupView<T> = {
  line: number;
  /** Skater slots of `line` plus the goaltender, who is the same for every line. */
  slots: Record<RinkSlot, T | undefined>;
};

export function lineupView<T extends LineupPlayer>(
  players: readonly T[],
  line: number,
): LineupView<T> {
  return { line, slots: officialLineup(players, line) };
}

/**
 * Compact on-ice label: the family name (last word of the official name), so "Samir Mirzoyev"
 * reads "Mirzoyev". The full official name is always kept for links, titles and screen readers.
 */
export function compactName(fullName: string): string {
  const words = fullName.trim().split(/\s+/);
  return words[words.length - 1] ?? fullName;
}

/**
 * Compact labels for a whole team: the family name, or "M. Krajc" when two teammates share it
 * (Milos and David Krajc), so on-ice labels stay unambiguous. Computed over the full roster, not
 * one line, so a player's label never changes when the line changes.
 */
export function compactNames(
  players: readonly Pick<PlayerSummaryDTO, "id" | "fullName">[],
): Map<string, string> {
  const counts = new Map<string, number>();
  for (const p of players) {
    const surname = compactName(p.fullName).toLocaleLowerCase();
    counts.set(surname, (counts.get(surname) ?? 0) + 1);
  }
  return new Map(
    players.map((p) => {
      const surname = compactName(p.fullName);
      const words = p.fullName.trim().split(/\s+/);
      const shared = (counts.get(surname.toLocaleLowerCase()) ?? 0) > 1 && words.length > 1;
      return [p.id, shared ? `${words[0]!.charAt(0)}. ${surname}` : surname];
    }),
  );
}

/** The number a public surface may show — confirmed only (null for anything else). */
export function publicNumber(player: Pick<PlayerSummaryDTO, "jerseyNumber">): number | null {
  return player.jerseyNumber;
}

export function playerHref(player: Pick<PlayerSummaryDTO, "id">): string {
  return `/players/${encodeURIComponent(player.id)}`;
}

export type SquadSection = "forwards" | "defense" | "goaltenders" | "reserves" | "awaiting";

export const SQUAD_SECTION_ORDER: readonly SquadSection[] = [
  "forwards",
  "defense",
  "goaltenders",
  "reserves",
  "awaiting",
];

/**
 * Every player in exactly one squad section — nobody is dropped or reclassified:
 *   * reserves: only players the league explicitly designated as reserves (whatever position);
 *   * awaiting: active players whose position hasn't been confirmed yet (e.g. new signings) —
 *     they are NOT reserves;
 *   * forwards / defense / goaltenders: active players by their recorded position, with or
 *     without a line (a missing line is shown as "not assigned", never guessed).
 */
export function squadSection(
  player: Pick<PlayerSummaryDTO, "position" | "rosterStatus">,
): SquadSection {
  if (player.rosterStatus === "RESERVE") return "reserves";
  const group = positionGroup(player.position);
  return group === "unknown" ? "awaiting" : group;
}

export function squadSections<T extends PlayerSummaryDTO>(
  players: readonly T[],
): { section: SquadSection; players: T[] }[] {
  return SQUAD_SECTION_ORDER.map((section) => ({
    section,
    players: players.filter((p) => squadSection(p) === section).sort(compareRosterOrder),
  }));
}

export type RosterSectionState = "maintenance" | "empty" | "ready";

/**
 * What a roster section shows: the maintenance state while the season's roster isn't published
 * (never an empty roster presented as official), an "not yet announced" state for a published but
 * empty team, otherwise the roster itself.
 */
export function rosterSectionState(
  read: { available: false } | { available: true; data: readonly unknown[] },
): RosterSectionState {
  if (!read.available) return "maintenance";
  return read.data.length > 0 ? "ready" : "empty";
}
