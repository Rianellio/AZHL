import type { Prisma } from "@prisma/client";
import { canonicalJson } from "./canonical";
import type {
  HandednessValue,
  JerseyStatusValue,
  RosterPositionValue,
  RosterStatusValue,
} from "./types";

/**
 * Row images of everything a roster operation may change — and nothing private. Recovery
 * reverses an operation from its change set; verification compares the database with the last
 * approved expected state. Biography columns (birthDate, birthYear, ageDisplayAuthorized) and
 * portraits are never written by roster operations, so they never appear here.
 */

type Db = Prisma.TransactionClient;

export type PlayerImage = {
  importKey: string | null;
  fullName: string;
  shoots: HandednessValue | null;
  status: "ACTIVE" | "ARCHIVED";
  archivedAt: string | null;
  archiveReason: string | null;
};

export type MembershipImage = {
  playerId: string;
  seasonId: string;
  teamId: string;
  jerseyNumber: number | null;
  jerseyNumberStatus: JerseyStatusValue | null;
  position: RosterPositionValue | null;
  line: number | null;
  rosterStatus: RosterStatusValue;
};

export type RosterRows = {
  players: Record<string, PlayerImage>;
  memberships: Record<string, MembershipImage>;
};

/** null `before` = created by the operation; null `after` = deleted by it. */
export type ChangeSet = {
  players: { id: string; before: PlayerImage | null; after: PlayerImage | null }[];
  memberships: { id: string; before: MembershipImage | null; after: MembershipImage | null }[];
};

/** One season roster entry as approved — public roster facts only. */
export type ExpectedEntry = {
  playerId: string;
  importKey: string | null;
  fullName: string;
  shoots: HandednessValue | null;
  /** Publication eligibility: only ACTIVE players are ever public. */
  status: "ACTIVE" | "ARCHIVED";
  membershipId: string;
  team: string;
  jerseyNumber: number | null;
  jerseyNumberStatus: JerseyStatusValue | null;
  position: RosterPositionValue | null;
  line: number | null;
  rosterStatus: RosterStatusValue;
};

export type ExpectedState = { seasonId: string; entries: ExpectedEntry[] };

export const PLAYER_IMAGE_SELECT = {
  id: true,
  importKey: true,
  fullName: true,
  shoots: true,
  status: true,
  archivedAt: true,
  archiveReason: true,
} as const;

export const MEMBERSHIP_IMAGE_SELECT = {
  id: true,
  playerId: true,
  seasonId: true,
  teamId: true,
  jerseyNumber: true,
  jerseyNumberStatus: true,
  position: true,
  line: true,
  rosterStatus: true,
} as const;

export function playerImage(p: {
  importKey: string | null;
  fullName: string;
  shoots: HandednessValue | null;
  status: "ACTIVE" | "ARCHIVED";
  archivedAt: Date | null;
  archiveReason: string | null;
}): PlayerImage {
  return {
    importKey: p.importKey,
    fullName: p.fullName,
    shoots: p.shoots,
    status: p.status,
    archivedAt: p.archivedAt ? p.archivedAt.toISOString() : null,
    archiveReason: p.archiveReason,
  };
}

export function membershipImage(m: MembershipImage & { id?: string }): MembershipImage {
  return {
    playerId: m.playerId,
    seasonId: m.seasonId,
    teamId: m.teamId,
    jerseyNumber: m.jerseyNumber,
    jerseyNumberStatus: m.jerseyNumberStatus,
    position: m.position,
    line: m.line,
    rosterStatus: m.rosterStatus,
  };
}

/** Every player (identity fields only) and every membership of the season. */
export async function loadRosterRows(db: Db, seasonId: string): Promise<RosterRows> {
  const [players, memberships] = await Promise.all([
    db.player.findMany({ select: PLAYER_IMAGE_SELECT, orderBy: { id: "asc" } }),
    db.rosterMembership.findMany({
      where: { seasonId },
      select: MEMBERSHIP_IMAGE_SELECT,
      orderBy: { id: "asc" },
    }),
  ]);
  return {
    players: Object.fromEntries(players.map((p) => [p.id, playerImage(p)])),
    memberships: Object.fromEntries(memberships.map((m) => [m.id, membershipImage(m)])),
  };
}

/** Key-order independent: images read back from JSONB come with PostgreSQL's key order. */
export function sameImage(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

export function diffRosterRows(before: RosterRows, after: RosterRows): ChangeSet {
  const changes: ChangeSet = { players: [], memberships: [] };
  const ids = (a: object, b: object) => [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  for (const id of ids(before.players, after.players)) {
    const b = before.players[id] ?? null;
    const a = after.players[id] ?? null;
    if (!sameImage(b, a)) changes.players.push({ id, before: b, after: a });
  }
  for (const id of ids(before.memberships, after.memberships)) {
    const b = before.memberships[id] ?? null;
    const a = after.memberships[id] ?? null;
    if (!sameImage(b, a)) changes.memberships.push({ id, before: b, after: a });
  }
  return changes;
}

/**
 * Only the rows the operation itself wrote. A concurrent writer's change to some other row may be
 * visible between the before and after reads; it is not part of the reviewed operation, so it must
 * never enter its change set (a later recovery would otherwise "restore" it).
 */
export function restrictChangeSet(
  changes: ChangeSet,
  written: { players: ReadonlySet<string>; memberships: ReadonlySet<string> },
): ChangeSet {
  return {
    players: changes.players.filter((c) => written.players.has(c.id)),
    memberships: changes.memberships.filter((c) => written.memberships.has(c.id)),
  };
}

export function expectedStateOf(
  rows: RosterRows,
  seasonId: string,
  abbrByTeamId: ReadonlyMap<string, string>,
): ExpectedState {
  const entries: ExpectedEntry[] = Object.entries(rows.memberships)
    .filter(([, m]) => m.seasonId === seasonId)
    .map(([membershipId, m]) => {
      const p = rows.players[m.playerId]!;
      return {
        playerId: m.playerId,
        importKey: p.importKey,
        fullName: p.fullName,
        shoots: p.shoots,
        status: p.status,
        membershipId,
        team: abbrByTeamId.get(m.teamId) ?? m.teamId,
        jerseyNumber: m.jerseyNumber,
        jerseyNumberStatus: m.jerseyNumberStatus,
        position: m.position,
        line: m.line,
        rosterStatus: m.rosterStatus,
      };
    })
    .sort((a, b) => a.playerId.localeCompare(b.playerId));
  return { seasonId, entries };
}

const COMPARED_FIELDS = [
  "importKey",
  "fullName",
  "shoots",
  "status",
  "membershipId",
  "team",
  "jerseyNumber",
  "jerseyNumberStatus",
  "position",
  "line",
  "rosterStatus",
] as const satisfies readonly (keyof ExpectedEntry)[];

/** Field-level differences between the approved state and the actual one (public facts only). */
export function compareExpectedState(approved: ExpectedState, actual: ExpectedState): string[] {
  const problems: string[] = [];
  const label = (e: ExpectedEntry) => e.importKey ?? `player ${e.playerId}`;
  const actualById = new Map(actual.entries.map((e) => [e.playerId, e]));
  const approvedIds = new Set(approved.entries.map((e) => e.playerId));
  for (const want of approved.entries) {
    const have = actualById.get(want.playerId);
    if (!have) {
      problems.push(`${label(want)}: approved membership is missing`);
      continue;
    }
    for (const field of COMPARED_FIELDS) {
      if (want[field] !== have[field])
        problems.push(
          `${label(want)}: ${field} is ${String(have[field] ?? "∅")}, approved ${String(want[field] ?? "∅")}`,
        );
    }
  }
  for (const have of actual.entries)
    if (!approvedIds.has(have.playerId))
      problems.push(`${label(have)}: membership ${have.membershipId} is not in the approved state`);
  return problems;
}
