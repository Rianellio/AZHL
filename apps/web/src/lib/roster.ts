import type { PlayerPosition, PlayerSummaryDTO } from "@azhl/types";

/**
 * Roster domain helpers shared by the service (ordering) and client components (grouping,
 * rink). Pure functions over public DTOs — no inference: a player only appears in a line slot
 * the league actually assigned them to.
 */

export type PositionGroup = "goaltenders" | "defense" | "forwards" | "unknown";

export const POSITION_GROUP_ORDER: PositionGroup[] = [
  "goaltenders",
  "defense",
  "forwards",
  "unknown",
];

export function positionGroup(position: PlayerPosition | null): PositionGroup {
  switch (position) {
    case "G":
      return "goaltenders";
    case "D":
    case "LD":
    case "RD":
      return "defense";
    case "F":
    case "LW":
    case "C":
    case "RW":
      return "forwards";
    case null:
      return "unknown";
    default: {
      const exhaustive: never = position;
      throw new Error(`Unhandled position ${String(exhaustive)}`);
    }
  }
}

/** Rink slots of one official skater line, plus the goaltender crease. */
export type RinkSlot = "G" | "LD" | "RD" | "LW" | "C" | "RW";
export const LINE_SLOTS = ["LW", "C", "RW", "LD", "RD"] as const;
type LineSlot = (typeof LINE_SLOTS)[number];

/**
 * The players the league placed on `line`, by exact slot. Reserves, unassigned players and
 * imprecise positions (F/D) never fill a slot; an unfilled slot stays empty. The goaltender
 * slot is filled only when the team has exactly one permanent goaltender — a team without one
 * (BUTA) gets an empty crease, never a borrowed or invented goaltender.
 */
export function officialLineup<
  T extends Pick<PlayerSummaryDTO, "position" | "line" | "rosterStatus">,
>(players: readonly T[], line: number): Record<RinkSlot, T | undefined> {
  const slot = (position: LineSlot) =>
    players.find((p) => p.line === line && p.position === position && p.rosterStatus === "ACTIVE");
  const goaltenders = permanentGoaltenders(players);
  return {
    G: goaltenders.length === 1 ? goaltenders[0] : undefined,
    LW: slot("LW"),
    C: slot("C"),
    RW: slot("RW"),
    LD: slot("LD"),
    RD: slot("RD"),
  };
}

export function permanentGoaltenders<T extends Pick<PlayerSummaryDTO, "position" | "rosterStatus">>(
  players: readonly T[],
): T[] {
  return players.filter((p) => p.position === "G" && p.rosterStatus === "ACTIVE");
}

const SLOT_ORDER: Record<string, number> = { LW: 0, C: 1, RW: 2, LD: 3, RD: 4 };

/** Stable roster order within a team: lines in order (slot by slot), then everyone else by
 * position group and name; ties broken by id so identical names still sort deterministically. */
export function compareRosterOrder(a: PlayerSummaryDTO, b: PlayerSummaryDTO): number {
  const lineA = a.line ?? Number.POSITIVE_INFINITY;
  const lineB = b.line ?? Number.POSITIVE_INFINITY;
  if (lineA !== lineB) return lineA - lineB;
  if (a.line !== null && b.line !== null)
    return (SLOT_ORDER[a.position ?? ""] ?? 9) - (SLOT_ORDER[b.position ?? ""] ?? 9);
  const group =
    POSITION_GROUP_ORDER.indexOf(positionGroup(a.position)) -
    POSITION_GROUP_ORDER.indexOf(positionGroup(b.position));
  if (group !== 0) return group;
  if (a.rosterStatus !== b.rosterStatus) return a.rosterStatus === "ACTIVE" ? -1 : 1;
  return a.fullName.localeCompare(b.fullName) || a.id.localeCompare(b.id);
}
