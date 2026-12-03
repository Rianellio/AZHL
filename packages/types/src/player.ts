/** Season roster position. "F"/"D" mean forward/defenseman with the exact position unknown. An
 * unconfirmed position is `null` — never a guessed value. Mirrors Prisma's `RosterPosition`. */
export type PlayerPosition = "LW" | "C" | "RW" | "F" | "LD" | "RD" | "D" | "G";

export type Handedness = "L" | "R";

/** Independent of position: a reserve keeps their real position; an unassigned player isn't a reserve. */
export type RosterStatus = "ACTIVE" | "RESERVE";

/**
 * Public roster entry — only what public pages render. Deliberately absent: birth dates,
 * import keys, reconciliation data and provisional jersey numbers (a provisional number is never
 * presented as official, so it never leaves the server). Official portrait URLs carry a random
 * public id and a content hash, never the import key (AZHL-004).
 */
export interface PlayerSummaryDTO {
  id: string;
  fullName: string;
  teamId: string;
  /** Confirmed number only; null while the league hasn't confirmed one. */
  jerseyNumber: number | null;
  position: PlayerPosition | null;
  /** Official skater line, or null when unassigned (goaltenders never have one). */
  line: number | null;
  rosterStatus: RosterStatus;
  shoots: Handedness | null;
  /** Site-relative large portrait (800×1000), or null for the team-themed placeholder. */
  portraitUrl: string | null;
  /** Site-relative compact portrait (256×256) for small avatars, or null for the placeholder. */
  avatarUrl: string | null;
}

/**
 * Public profile. Deliberately carries no age, birth date, birth year or age-derived category:
 * public age publication is disabled for the initial release until a reliable consent and
 * revocation mechanism exists (AZHL-001-R1). Private biography stays in the database only.
 */
export type PlayerProfileDTO = PlayerSummaryDTO;
