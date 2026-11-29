import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { sha256, shortChecksum } from "./canonical";
import { ROSTER_TRANSACTION_OPTIONS, acquireRosterLock } from "./lock";
import { PrerequisiteError, type Db } from "./plan";
import { assertMaintenance, readPublicationState } from "./publication";
import {
  compareExpectedState,
  diffRosterRows,
  expectedStateOf,
  loadRosterRows,
  restrictChangeSet,
  sameImage,
  type ChangeSet,
  type ExpectedState,
  type MembershipImage,
  type PlayerImage,
  type RosterRows,
} from "./snapshot";
import { assertDeploymentTarget } from "./target";
import { ROSTER_OPERATION_KINDS, actualExpectedState, approvedBaseline } from "./verify";
import { PostconditionError, RosterPlanBlockedError, StalePlanError } from "./types";

/**
 * Roster-only recovery. Reverses exactly one reviewed roster operation from the before/after
 * images it recorded, inside one transaction, touching nothing but players (identity fields),
 * roster memberships, the operation log and identity-repair audit rows — games, seasons, teams,
 * standings and news are never read for writing. Guarantees:
 *
 *   * only the latest non-reverted roster operation of its season can be reverted; anything
 *     applied after it must be undone (or corrected forward) first, never silently overwritten;
 *   * every row the operation changed must still hold exactly the operation's after-image —
 *     any later or out-of-band change blocks the recovery (a reviewed forward repair is then
 *     required instead of blindly restoring older values);
 *   * identities are never deleted: players the operation created are retained (they lose only
 *     the memberships it created, so they are no longer public), and a link it made to a
 *     legacy row is reversed through an audited identity repair;
 *   * the season must be in MAINTENANCE, the plan checksum must match the reviewed dry-run, and
 *     the post-recovery state is verified against the computed expected state before COMMIT.
 *
 * `detachIdentity` is the narrowly scoped repair for an import key on the wrong identity when
 * no operation can be reverted: only for a keyed player with no roster history at all.
 */

const REVERSIBLE_KINDS = ["MANIFEST_IMPORT", "JERSEY_UPDATE", "IDENTITY_REPAIR"] as const;

export type RecoveryPlan = {
  status: "READY" | "BLOCKED";
  blockers: string[];
  deploymentTarget: string;
  operation: { id: string; sequence: number; kind: string; version: string; attempt: number };
  seasonId: string;
  planChecksum: string;
  restorePlayers: { id: string; fields: string[]; identityRepair: boolean }[];
  retainedCreatedPlayers: string[];
  deleteMemberships: string[];
  restoreMemberships: string[];
  recreateMemberships: string[];
  /** The season roster rows the recovery must leave behind. */
  expectedRows: RosterRows;
  /** The roster approved before the reverted operation — recorded as the next approved state
   * (null when it isn't recorded; the plan is then blocked). */
  restoredState: ExpectedState | null;
};

function changedFields(a: object | null, b: object | null): string[] {
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...keys].filter(
    (k) =>
      JSON.stringify((a as Record<string, unknown> | null)?.[k] ?? null) !==
      JSON.stringify((b as Record<string, unknown> | null)?.[k] ?? null),
  );
}

async function findOperation(db: Db, operation: string) {
  const op = /^\d+$/.test(operation)
    ? await db.rosterOperation.findUnique({ where: { sequence: Number(operation) } })
    : await db.rosterOperation.findUnique({ where: { id: operation } });
  if (!op) throw new PrerequisiteError("no roster operation with that id or sequence number");
  return op;
}

export async function planRecovery(
  db: Db,
  options: { operation: string; target: string },
): Promise<RecoveryPlan> {
  await assertDeploymentTarget(db, options.target);
  const op = await findOperation(db, options.operation);
  const blockers: string[] = [];
  const summary = {
    id: op.id,
    sequence: op.sequence,
    kind: op.kind,
    version: op.version,
    attempt: op.attempt,
  };
  if (!(REVERSIBLE_KINDS as readonly string[]).includes(op.kind))
    blockers.push(
      `${op.kind} operations are not reverted by recovery (private metadata is corrected with a new metadata batch; a recovery is corrected forward)`,
    );
  if (op.revertedAt) blockers.push(`operation #${op.sequence} was already reverted`);
  if (!op.changeSet)
    blockers.push(
      `operation #${op.sequence} predates recorded before-images and can't be reverted`,
    );

  // Later live roster operations — except recoveries that cancelled an operation which itself
  // came after this one (that pair is net-zero for the rows involved).
  const later = (
    await db.rosterOperation.findMany({
      where: {
        seasonId: op.seasonId,
        revertedAt: null,
        kind: { in: [...ROSTER_OPERATION_KINDS] },
        sequence: { gt: op.sequence },
      },
      orderBy: { sequence: "asc" },
      include: { reverts: { select: { sequence: true } } },
    })
  ).find((o) => !(o.kind === "ROSTER_RECOVERY" && (o.reverts?.sequence ?? 0) > op.sequence));
  if (later)
    blockers.push(
      `operation #${later.sequence} (${later.kind} ${later.version}) was applied after #${op.sequence}; reverting #${op.sequence} would overwrite it — revert that first or apply a reviewed forward repair`,
    );

  const current = await loadRosterRows(db, op.seasonId);
  const teams = await db.team.findMany({ select: { id: true, abbreviation: true } });
  const abbrByTeamId = new Map(teams.map((t) => [t.id, t.abbreviation]));

  // Unrelated drift: the recovery records the roster approved before the operation, so any other
  // difference from the current approved state must be repaired by a reviewed operation first
  // rather than silently carried into (or dropped from) the approved history.
  const baseline = await approvedBaseline(db, op.seasonId);
  if (!baseline.ok) blockers.push(baseline.reason);
  else
    blockers.push(
      ...compareExpectedState(
        baseline.state,
        expectedStateOf(current, op.seasonId, abbrByTeamId),
      ).map((d) => `unexplained drift from the approved roster: ${d}`),
    );
  const previous = await db.rosterOperation.findFirst({
    where: {
      seasonId: op.seasonId,
      revertedAt: null,
      kind: { in: [...ROSTER_OPERATION_KINDS] },
      sequence: { lt: op.sequence },
    },
    orderBy: { sequence: "desc" },
  });
  const restoredState: ExpectedState | null = previous
    ? (previous.expectedState as unknown as ExpectedState | null)
    : { seasonId: op.seasonId, entries: [] };
  if (previous && restoredState === null)
    blockers.push(
      `the roster approved before #${op.sequence} (operation #${previous.sequence}) predates recorded approved states, so the recovered roster can't be verified`,
    );

  const expectedRows: RosterRows = structuredClone(current);
  const changeSet = (op.changeSet ?? { players: [], memberships: [] }) as unknown as ChangeSet;
  const plan: Omit<RecoveryPlan, "status" | "planChecksum"> = {
    blockers,
    deploymentTarget: options.target,
    operation: summary,
    seasonId: op.seasonId,
    restorePlayers: [],
    retainedCreatedPlayers: [],
    deleteMemberships: [],
    restoreMemberships: [],
    recreateMemberships: [],
    expectedRows,
    restoredState,
  };

  for (const change of changeSet.players) {
    const now = current.players[change.id] ?? null;
    if (!sameImage(now, change.after)) {
      blockers.push(
        `player ${change.id} changed after operation #${op.sequence} (${changedFields(now, change.after).join(", ")}) — a reviewed forward repair is required`,
      );
      continue;
    }
    if (change.before === null) {
      plan.retainedCreatedPlayers.push(change.id); // never deleted; loses only its memberships
      continue;
    }
    expectedRows.players[change.id] = change.before;
    plan.restorePlayers.push({
      id: change.id,
      fields: changedFields(change.after, change.before),
      identityRepair: change.before.importKey !== change.after?.importKey,
    });
  }
  for (const change of changeSet.memberships) {
    const now = current.memberships[change.id] ?? null;
    if (!sameImage(now, change.after)) {
      blockers.push(
        `membership ${change.id} changed after operation #${op.sequence} (${changedFields(now, change.after).join(", ")}) — a reviewed forward repair is required`,
      );
      continue;
    }
    if (change.before === null) {
      delete expectedRows.memberships[change.id];
      plan.deleteMemberships.push(change.id);
    } else {
      expectedRows.memberships[change.id] = change.before;
      (change.after === null ? plan.recreateMemberships : plan.restoreMemberships).push(change.id);
    }
  }

  if (restoredState)
    blockers.push(
      ...compareExpectedState(
        restoredState,
        expectedStateOf(expectedRows, op.seasonId, abbrByTeamId),
      ).map(
        (d) => `the recovery would not reproduce the roster approved before #${op.sequence}: ${d}`,
      ),
    );

  const planChecksum = shortChecksum(
    sha256({
      target: options.target,
      baseline: baseline.sequence,
      operation: summary,
      changeSet,
      current: {
        players: Object.fromEntries(
          changeSet.players.map((c) => [c.id, current.players[c.id] ?? null]),
        ),
        memberships: Object.fromEntries(
          changeSet.memberships.map((c) => [c.id, current.memberships[c.id] ?? null]),
        ),
      },
      later: later?.sequence ?? null,
    }),
  );
  return { ...plan, status: blockers.length > 0 ? "BLOCKED" : "READY", planChecksum };
}

export type RecoveryTestHooks = {
  failAfterStep?: "players" | "memberships";
};

export async function applyRecovery(
  prisma: PrismaClient,
  options: {
    operation: string;
    target: string;
    planChecksum: string;
    reason: string;
    testHooks?: RecoveryTestHooks;
  },
): Promise<RecoveryPlan & { recoveryOperationId: string }> {
  if (!options.planChecksum)
    throw new RosterPlanBlockedError(["a recovery needs the PLAN CHECKSUM of a reviewed dry-run"]);
  if (!options.reason.trim()) throw new RosterPlanBlockedError(["a recovery needs a --reason"]);
  return prisma.$transaction(async (tx) => {
    await acquireRosterLock(tx);
    const op = await findOperation(tx, options.operation);
    // Row locks first, so a non-cooperating writer can't change an affected row between the
    // after-image check and the restore.
    const changeSet = (op.changeSet ?? { players: [], memberships: [] }) as unknown as ChangeSet;
    const playerIds = changeSet.players.map((c) => c.id);
    const membershipIds = changeSet.memberships.map((c) => c.id);
    await tx.$queryRaw`SELECT "id" FROM "players" WHERE "id" = ANY(${playerIds}) ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "roster_memberships" WHERE "id" = ANY(${membershipIds}) ORDER BY "id" FOR UPDATE`;

    const plan = await planRecovery(tx, { operation: options.operation, target: options.target });
    if (plan.status === "BLOCKED") throw new RosterPlanBlockedError(plan.blockers);
    if (plan.planChecksum !== options.planChecksum)
      throw new StalePlanError(options.planChecksum, plan.planChecksum);
    await assertMaintenance(tx, plan.seasonId);

    const before = await loadRosterRows(tx, plan.seasonId);
    const teams = await tx.team.findMany({ select: { id: true, abbreviation: true } });
    const abbrByTeamId = new Map(teams.map((t) => [t.id, t.abbreviation]));
    const restoredState = plan.restoredState!; // READY implies it is recorded
    const recovery = await tx.rosterOperation.create({
      data: {
        kind: "ROSTER_RECOVERY",
        seasonId: plan.seasonId,
        version: `recovery-of-${op.sequence}`,
        targetName: options.target,
        inputChecksum: sha256({ operation: op.id, changeSet }),
        planChecksum: plan.planChecksum,
        input: { revertedOperationId: op.id, reason: options.reason },
        summary: {
          revertedOperation: plan.operation,
          reason: options.reason,
          restoredPlayers: plan.restorePlayers,
          retainedCreatedPlayers: plan.retainedCreatedPlayers,
          deletedMemberships: plan.deleteMemberships,
          restoredMemberships: plan.restoreMemberships,
          recreatedMemberships: plan.recreateMemberships,
        },
        changeSet: restrictChangeSet(diffRosterRows(before, plan.expectedRows), {
          players: new Set(playerIds),
          memberships: new Set(membershipIds),
        }) as unknown as Prisma.InputJsonValue,
        expectedState: restoredState as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    await tx.rosterOperation.update({
      where: { id: op.id },
      data: { revertedAt: new Date(), revertedByOperationId: recovery.id },
    });

    // 1. Identities (archival last, after memberships are gone).
    const toArchive: { id: string; image: PlayerImage }[] = [];
    for (const p of plan.restorePlayers) {
      const target = plan.expectedRows.players[p.id]!;
      const now = before.players[p.id]!;
      if (target.status === "ARCHIVED" && now.status !== "ARCHIVED") {
        toArchive.push({ id: p.id, image: target });
        continue;
      }
      await restorePlayer(tx, p.id, now, target, recovery.id, options.reason);
    }
    if (options.testHooks?.failAfterStep === "players")
      throw new Error("Injected failure after player restores");

    // 2. Memberships: delete what the operation created, free moving numbers/slots, restore.
    for (const id of plan.deleteMemberships) await tx.rosterMembership.delete({ where: { id } });
    for (const id of plan.restoreMemberships)
      await tx.rosterMembership.update({
        where: { id },
        data: { jerseyNumber: null, jerseyNumberStatus: null, line: null },
      });
    for (const id of plan.restoreMemberships)
      await tx.rosterMembership.update({
        where: { id },
        data: membershipData(plan.expectedRows.memberships[id]!),
      });
    for (const id of plan.recreateMemberships) {
      const m = plan.expectedRows.memberships[id]!;
      await tx.rosterMembership.create({
        data: { id, playerId: m.playerId, seasonId: m.seasonId, ...membershipData(m) },
      });
    }
    if (options.testHooks?.failAfterStep === "memberships")
      throw new Error("Injected failure after membership restores");
    for (const a of toArchive)
      await restorePlayer(tx, a.id, before.players[a.id]!, a.image, recovery.id, options.reason);

    // 3. Postconditions: exactly the computed rows, and exactly the roster that was approved
    // before the reverted operation (which is what this recovery records as approved).
    const after = await loadRosterRows(tx, plan.seasonId);
    const violations = rowDifferences(plan.expectedRows, after);
    violations.push(
      ...compareExpectedState(
        restoredState,
        expectedStateOf(after, plan.seasonId, abbrByTeamId),
      ).map((d) => `not the roster approved before #${op.sequence}: ${d}`),
    );
    if (violations.length > 0) throw new PostconditionError(violations);
    return { ...plan, recoveryOperationId: recovery.id };
  }, ROSTER_TRANSACTION_OPTIONS);
}

function membershipData(m: MembershipImage) {
  return {
    teamId: m.teamId,
    jerseyNumber: m.jerseyNumber,
    jerseyNumberStatus: m.jerseyNumberStatus,
    position: m.position,
    line: m.line,
    rosterStatus: m.rosterStatus,
  };
}

async function authorizeIdentityRepair(
  tx: Db,
  playerId: string,
  from: string | null,
  to: string | null,
  reason: string,
  operationId: string,
): Promise<void> {
  // The identity trigger accepts the key change only because this row exists in this transaction.
  await tx.$executeRaw`
    INSERT INTO "player_identity_repairs"
      ("id", "playerId", "fromImportKey", "toImportKey", "reason", "operationId", "transactionId")
    VALUES (${randomUUID()}, ${playerId}, ${from}, ${to}, ${reason}, ${operationId}, txid_current())`;
}

async function restorePlayer(
  tx: Db,
  id: string,
  now: PlayerImage,
  target: PlayerImage,
  operationId: string,
  reason: string,
): Promise<void> {
  if (now.importKey !== target.importKey && now.importKey !== null)
    await authorizeIdentityRepair(tx, id, now.importKey, target.importKey, reason, operationId);
  await tx.player.update({
    where: { id },
    data: {
      importKey: target.importKey,
      fullName: target.fullName,
      shoots: target.shoots,
      status: target.status,
      archivedAt: target.archivedAt ? new Date(target.archivedAt) : null,
      archiveReason: target.archiveReason,
    },
  });
}

function rowDifferences(expected: RosterRows, actual: RosterRows): string[] {
  const out: string[] = [];
  const diff = diffRosterRows(expected, actual);
  for (const p of diff.players)
    out.push(`player ${p.id} does not hold the expected identity fields`);
  for (const m of diff.memberships)
    out.push(`membership ${m.id} does not hold the expected values`);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Identity detachment
// ---------------------------------------------------------------------------------------------

export type DetachPlan = {
  status: "READY" | "BLOCKED";
  blockers: string[];
  playerId: string;
  importKey: string | null;
  seasonId: string;
  deploymentTarget: string;
  planChecksum: string;
};

export async function planIdentityDetach(
  db: Db,
  options: { playerId: string; seasonId: string; target: string },
): Promise<DetachPlan> {
  await assertDeploymentTarget(db, options.target);
  const player = await db.player.findUnique({
    where: { id: options.playerId },
    select: { id: true, importKey: true, status: true, _count: { select: { memberships: true } } },
  });
  const blockers: string[] = [];
  if (!player) throw new PrerequisiteError("no player with that id");
  if (player.importKey === null) blockers.push("the player has no import key to detach");
  if (player._count.memberships > 0)
    blockers.push(
      `the player has ${player._count.memberships} roster membership(s); detach only applies to an identity with no roster history — revert the operation that created them first`,
    );
  // Same rules as every reviewed roster operation: maintenance only, and it records the current
  // approved roster unchanged (the identity has no memberships) — so existing drift blocks it
  // instead of being approved along with it.
  if ((await readPublicationState(db, options.seasonId)) !== "MAINTENANCE")
    blockers.push(
      "the season roster is PUBLISHED — switch player surfaces to maintenance first (roster:publication maintenance)",
    );
  const baseline = await approvedBaseline(db, options.seasonId);
  if (!baseline.ok) blockers.push(baseline.reason);
  else
    blockers.push(
      ...compareExpectedState(baseline.state, await actualExpectedState(db, options.seasonId)).map(
        (d) => `unexplained drift from the approved roster: ${d}`,
      ),
    );
  const planChecksum = shortChecksum(
    sha256({
      target: options.target,
      player,
      seasonId: options.seasonId,
      baseline: baseline.sequence,
      kind: "detach",
    }),
  );
  return {
    status: blockers.length > 0 ? "BLOCKED" : "READY",
    blockers,
    playerId: player.id,
    importKey: player.importKey,
    seasonId: options.seasonId,
    deploymentTarget: options.target,
    planChecksum,
  };
}

/**
 * Removes the import key from an identity that was wrongly keyed (e.g. created where a legacy
 * row should have been linked). The row, its id and any biography stay; only the key goes, so
 * the next reviewed import can attach it to the right identity. Audited twice: an
 * IDENTITY_REPAIR operation and a player_identity_repairs row.
 */
export async function detachIdentity(
  prisma: PrismaClient,
  options: {
    playerId: string;
    seasonId: string;
    target: string;
    planChecksum: string;
    reason: string;
  },
): Promise<DetachPlan & { operationId: string }> {
  if (!options.reason.trim())
    throw new RosterPlanBlockedError(["an identity repair needs a --reason"]);
  return prisma.$transaction(async (tx) => {
    await acquireRosterLock(tx);
    await tx.$queryRaw`SELECT "id" FROM "players" WHERE "id" = ${options.playerId} FOR UPDATE`;
    await assertMaintenance(tx, options.seasonId);
    const plan = await planIdentityDetach(tx, options);
    if (plan.status === "BLOCKED") throw new RosterPlanBlockedError(plan.blockers);
    if (plan.planChecksum !== options.planChecksum)
      throw new StalePlanError(options.planChecksum, plan.planChecksum);
    const baseline = await approvedBaseline(tx, options.seasonId);
    if (!baseline.ok) throw new RosterPlanBlockedError([baseline.reason]);

    const before = await loadRosterRows(tx, options.seasonId);
    const expectedRows: RosterRows = structuredClone(before);
    expectedRows.players[plan.playerId] = { ...before.players[plan.playerId]!, importKey: null };
    const version = `detach-${plan.importKey}-${plan.playerId}`;
    const attempts = await tx.rosterOperation.count({
      where: { seasonId: options.seasonId, kind: "IDENTITY_REPAIR", version },
    });
    const teams = await tx.team.findMany({ select: { id: true, abbreviation: true } });
    const operation = await tx.rosterOperation.create({
      data: {
        kind: "IDENTITY_REPAIR",
        seasonId: options.seasonId,
        version,
        attempt: attempts + 1,
        targetName: options.target,
        inputChecksum: sha256({ playerId: plan.playerId, importKey: plan.importKey }),
        planChecksum: plan.planChecksum,
        input: {
          playerId: plan.playerId,
          detachedImportKey: plan.importKey,
          reason: options.reason,
        },
        summary: {
          playerId: plan.playerId,
          detachedImportKey: plan.importKey,
          reason: options.reason,
        },
        changeSet: restrictChangeSet(diffRosterRows(before, expectedRows), {
          players: new Set([plan.playerId]),
          memberships: new Set(),
        }) as unknown as Prisma.InputJsonValue,
        expectedState: baseline.state as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    await authorizeIdentityRepair(
      tx,
      plan.playerId,
      plan.importKey,
      null,
      options.reason,
      operation.id,
    );
    await tx.player.update({ where: { id: plan.playerId }, data: { importKey: null } });
    const after = await loadRosterRows(tx, options.seasonId);
    const violations = [
      ...(sameImage(after.players[plan.playerId], expectedRows.players[plan.playerId])
        ? []
        : [`player ${plan.playerId} does not hold the expected identity fields`]),
      ...compareExpectedState(
        baseline.state,
        expectedStateOf(after, options.seasonId, new Map(teams.map((t) => [t.id, t.abbreviation]))),
      ).map((d) => `not the approved roster: ${d}`),
    ];
    if (violations.length > 0) throw new PostconditionError(violations);
    return { ...plan, operationId: operation.id };
  }, ROSTER_TRANSACTION_OPTIONS);
}
