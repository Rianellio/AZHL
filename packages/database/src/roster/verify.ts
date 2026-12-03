import type { Prisma } from "@prisma/client";
import {
  compareExpectedState,
  expectedStateOf,
  loadRosterRows,
  type ExpectedState,
} from "./snapshot";

type Db = Prisma.TransactionClient;

/** Operation kinds that change roster rows (PRIVATE_METADATA only touches biography columns). */
export const ROSTER_OPERATION_KINDS = [
  "MANIFEST_IMPORT",
  "JERSEY_UPDATE",
  "ROSTER_RECOVERY",
  "IDENTITY_REPAIR",
  "ROSTER_ADOPTION",
] as const;

export async function latestApprovedOperation(db: Db, seasonId: string) {
  return db.rosterOperation.findFirst({
    where: { seasonId, revertedAt: null, kind: { in: [...ROSTER_OPERATION_KINDS] } },
    orderBy: { sequence: "desc" },
  });
}

export type ApprovedBaseline =
  | { ok: true; sequence: number | null; state: ExpectedState }
  | { ok: false; sequence: number; reason: string };

/**
 * The approved roster every new operation builds on: the latest non-reverted roster operation's
 * recorded state (an empty roster when the season has none yet). An operation records
 * `baseline + exactly its reviewed changes` as the next approved state — never what the database
 * happens to contain — so drift that exists before (or appears during) an operation stays
 * detectable instead of being approved along with it.
 */
export async function approvedBaseline(db: Db, seasonId: string): Promise<ApprovedBaseline> {
  const latest = await latestApprovedOperation(db, seasonId);
  if (!latest) return { ok: true, sequence: null, state: { seasonId, entries: [] } };
  if (latest.expectedState === null)
    return {
      ok: false,
      sequence: latest.sequence,
      reason: `the latest roster operation (#${latest.sequence} ${latest.kind} ${latest.version}) predates recorded approved states — establish one with a reviewed adoption first (roster:import --adopt)`,
    };
  return {
    ok: true,
    sequence: latest.sequence,
    state: latest.expectedState as unknown as ExpectedState,
  };
}

/** The season's actual roster, in the same shape as an approved expected state. */
export async function actualExpectedState(db: Db, seasonId: string): Promise<ExpectedState> {
  const [rows, teams] = await Promise.all([
    loadRosterRows(db, seasonId),
    db.team.findMany({ select: { id: true, abbreviation: true } }),
  ]);
  return expectedStateOf(rows, seasonId, new Map(teams.map((t) => [t.id, t.abbreviation])));
}

export type ApprovedStateVerification = {
  /** Unexplained drift between the database and the latest approved operation's state. */
  violations: string[];
  latestSequence: number | null;
  approvedEntries: number;
  /** Approved operations after the latest manifest import (legitimate later corrections). */
  corrections: { sequence: number; kind: string; version: string }[];
};

/**
 * Compares the season roster field by field (identity, name, handedness, team, number, number
 * status, position, line, reserve status, publication eligibility) with the expected state the
 * latest non-reverted roster operation recorded when it was applied. Legitimate corrections are
 * themselves approved operations, so they are part of that state; anything else is drift.
 */
export async function verifyApprovedState(
  db: Db,
  seasonId: string,
): Promise<ApprovedStateVerification> {
  const latest = await latestApprovedOperation(db, seasonId);
  const actual = await actualExpectedState(db, seasonId);
  const corrections = latest
    ? await db.rosterOperation.findMany({
        where: {
          seasonId,
          revertedAt: null,
          kind: { in: ["JERSEY_UPDATE", "ROSTER_RECOVERY", "IDENTITY_REPAIR", "ROSTER_ADOPTION"] },
          sequence: {
            gt:
              (
                await db.rosterOperation.findFirst({
                  where: { seasonId, revertedAt: null, kind: "MANIFEST_IMPORT" },
                  orderBy: { sequence: "desc" },
                  select: { sequence: true },
                })
              )?.sequence ?? 0,
          },
        },
        orderBy: { sequence: "asc" },
        select: { sequence: true, kind: true, version: true },
      })
    : [];

  if (!latest) {
    return {
      violations:
        actual.entries.length > 0
          ? [`${actual.entries.length} membership(s) exist without any approved roster operation`]
          : [],
      latestSequence: null,
      approvedEntries: 0,
      corrections: [],
    };
  }
  if (latest.expectedState === null) {
    return {
      violations: [
        `operation #${latest.sequence} (${latest.kind} ${latest.version}) predates recorded approved states — it can't be verified until a reviewed adoption establishes one (roster:import --adopt)`,
      ],
      latestSequence: latest.sequence,
      approvedEntries: 0,
      corrections,
    };
  }
  const approved = latest.expectedState as unknown as ExpectedState;
  return {
    violations: compareExpectedState(approved, actual),
    latestSequence: latest.sequence,
    approvedEntries: approved.entries.length,
    corrections,
  };
}
