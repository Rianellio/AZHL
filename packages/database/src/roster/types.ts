/**
 * Roster manifest contract — the typed, versioned input to the roster importer. See
 * .claude/player-registry.md for field ownership and omission-vs-clearing semantics.
 */

export const ROSTER_POSITIONS = ["LW", "C", "RW", "F", "LD", "RD", "D", "G"] as const;
export type RosterPositionValue = (typeof ROSTER_POSITIONS)[number];

/** Positions that can occupy an official skater-line slot — one player per (team, line, slot). */
export const LINE_SLOT_POSITIONS = ["LW", "C", "RW", "LD", "RD"] as const;
export type LineSlotPosition = (typeof LINE_SLOT_POSITIONS)[number];

export const HANDEDNESS = ["L", "R"] as const;
export type HandednessValue = (typeof HANDEDNESS)[number];

export const ROSTER_STATUSES = ["ACTIVE", "RESERVE"] as const;
export type RosterStatusValue = (typeof ROSTER_STATUSES)[number];

export const JERSEY_STATUSES = ["CONFIRMED", "PROVISIONAL"] as const;
export type JerseyStatusValue = (typeof JERSEY_STATUSES)[number];

/** Release assumption, mirrored by the roster_memberships_jersey_range_chk constraint. */
export const JERSEY_MIN = 1;
export const JERSEY_MAX = 99;
/** Structural ice-hockey bound, mirrored by roster_memberships_line_range_chk. */
export const LINE_MIN = 1;
export const LINE_MAX = 4;

export const IMPORT_KEY_PATTERN = /^azhl-p\d{4}$/;

export type ManifestJersey = {
  number: number;
  /** PROVISIONAL here means "unverified hint" (e.g. a number seen on the old website). */
  status: JerseyStatusValue;
};

export type ManifestPlayer = {
  /** Opaque, immutable identity key — never derived from name, team, number or order. */
  importKey: string;
  fullName: string;
  /** Existing team abbreviation (QAR/ULD/GAL/BUT). */
  team: string;
  /** null = TBD: not asserted, never clears an existing number. */
  jersey: ManifestJersey | null;
  /** null = not confirmed: never clears an existing position. */
  position: RosterPositionValue | null;
  /** null = unknown: never clears an existing value. */
  shoots: HandednessValue | null;
  /** null = unassigned line. Authoritative (the official line document lists every line). */
  line: number | null;
  rosterStatus: RosterStatusValue;
};

export type TeamExpectation = { players: number; goaltenders: number };

/** Dataset acceptance criteria — checked against the manifest and, after apply, the database. */
export type ManifestExpectations = {
  totalPlayers: number;
  distinctFullNames: number;
  goaltenders: number;
  nonGoaltenders: number;
  reserves: number;
  confirmedNumbers: number;
  /** Every team must have lines 1..N with all five skater slots filled. */
  completeLinesPerTeam: number;
  teams: Record<string, TeamExpectation>;
};

export type AllowedDuplicateName = {
  fullName: string;
  importKeys: readonly string[];
  evidence: string;
};

export type RosterManifest = {
  version: string;
  /** The version this one supersedes (null for the first import) — rejects stale/out-of-order runs. */
  previousVersion: string | null;
  league: string;
  season: string;
  teams: readonly string[];
  allowedDuplicateNames: readonly AllowedDuplicateName[];
  expectations: ManifestExpectations;
  players: readonly ManifestPlayer[];
};

/** Operator-reviewed mapping for pre-existing (legacy) player rows. Kept outside version control
 * when it references production IDs — see the runbook. */
export type ReconciliationFile = {
  datasetVersion: string;
  season: string;
  /** Existing real player rows that ARE a manifest player: the row (and its profile URL) is kept. */
  link: readonly { playerId: string; importKey: string; evidence: string }[];
  /** Existing rows explicitly verified as demo/fabricated: archived (never deleted). */
  archive: readonly { playerId: string; reason: string }[];
};

export const EMPTY_RECONCILIATION = (manifest: RosterManifest): ReconciliationFile => ({
  datasetVersion: manifest.version,
  season: manifest.season,
  link: [],
  archive: [],
});

export class RosterValidationError extends Error {
  constructor(
    message: string,
    readonly problems: readonly string[],
  ) {
    super(`${message}\n  - ${problems.join("\n  - ")}`);
    this.name = "RosterValidationError";
  }
}

export class RosterPlanBlockedError extends Error {
  constructor(readonly blockers: readonly string[]) {
    super(`Roster operation blocked:\n  - ${blockers.join("\n  - ")}`);
    this.name = "RosterPlanBlockedError";
  }
}

export class StalePlanError extends Error {
  constructor(expected: string, actual: string) {
    super(
      `Reviewed plan ${expected} no longer matches the current plan ${actual} — the manifest, ` +
        `reconciliation file or database changed since the dry-run. Re-run the dry-run and review it again.`,
    );
    this.name = "StalePlanError";
  }
}

export class PostconditionError extends Error {
  constructor(readonly violations: readonly string[]) {
    super(`Postconditions failed — transaction rolled back:\n  - ${violations.join("\n  - ")}`);
    this.name = "PostconditionError";
  }
}

export function isGoaltender(position: RosterPositionValue | null): boolean {
  return position === "G";
}
