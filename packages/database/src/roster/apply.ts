import type { Prisma, PrismaClient } from "@prisma/client";
import { ROSTER_TRANSACTION_OPTIONS, acquireRosterLock } from "./lock";
import {
  buildImportPlan,
  loadRosterState,
  type Db,
  type ImportPlan,
  type RosterDbState,
} from "./plan";
import { assertMaintenance } from "./publication";
import {
  compareExpectedState,
  diffRosterRows,
  expectedStateOf,
  loadRosterRows,
  restrictChangeSet,
  type ExpectedEntry,
  type ExpectedState,
  type RosterRows,
} from "./snapshot";
import { assertDeploymentTarget } from "./target";
import {
  PostconditionError,
  RosterPlanBlockedError,
  StalePlanError,
  isGoaltender,
  type ReconciliationFile,
  type RosterManifest,
} from "./types";

export { ROSTER_LOCK_KEY, ROSTER_TRANSACTION_OPTIONS, acquireRosterLock } from "./lock";

export type ApplyOptions = {
  /** Deployment-target identity the plan was reviewed for; must match the database's. */
  target: string;
  /** PLAN CHECKSUM of the reviewed dry-run. Every apply needs one: there is no unreviewed mode. */
  planChecksum: string;
  /** Test-only fault injection and interleaving points. Not reachable from the CLI. */
  testHooks?: {
    failAfterStep?: "players" | "memberships";
    /** Runs after archiving, before any other write — lets a test interleave another writer. */
    afterArchive?: (tx: Db) => Promise<void>;
    /** Runs after all writes, before postconditions — simulates an out-of-band writer. */
    afterWrites?: (tx: Db) => Promise<void>;
  };
};

export type ApplyResult = { applied: boolean; plan: ImportPlan };

export async function planRosterImport(
  prisma: PrismaClient | Db,
  manifest: RosterManifest,
  reconciliation: ReconciliationFile,
  options: { target: string },
): Promise<ImportPlan> {
  await assertDeploymentTarget(prisma as Db, options.target);
  const state = await loadRosterState(prisma as Db, manifest);
  return buildImportPlan(manifest, reconciliation, state, options);
}

export async function applyRosterImport(
  prisma: PrismaClient,
  manifest: RosterManifest,
  reconciliation: ReconciliationFile,
  options: ApplyOptions,
): Promise<ApplyResult> {
  if (!options.planChecksum)
    throw new RosterPlanBlockedError([
      "an apply needs the PLAN CHECKSUM of a reviewed dry-run (there is no unreviewed apply)",
    ]);
  return prisma.$transaction(async (tx) => {
    await acquireRosterLock(tx);
    await assertDeploymentTarget(tx, options.target);
    // Re-plan inside the lock: what gets written is always derived from committed state.
    const state = await loadRosterState(tx, manifest);
    const plan = buildImportPlan(manifest, reconciliation, state, { target: options.target });

    if (plan.status === "BLOCKED") throw new RosterPlanBlockedError(plan.blockers);
    // Same version, same manifest: nothing to write, whatever plan the caller reviewed.
    if (plan.status === "ALREADY_APPLIED") return { applied: false, plan };
    if (plan.planChecksum !== options.planChecksum)
      throw new StalePlanError(options.planChecksum, plan.planChecksum);
    await assertMaintenance(tx, plan.target.seasonId);

    const seasonId = plan.target.seasonId;
    const before = await loadRosterRows(tx, seasonId);
    await executeImportPlan(tx, plan, options);
    await options.testHooks?.afterWrites?.(tx);
    const after = await loadRosterRows(tx, seasonId);
    const abbrByTeamId = new Map(state.teams.map((t) => [t.id, t.abbreviation]));
    // The next approved state is derived from the reviewed plan (applied to the state the plan
    // was checked against), not read back from the database: another writer's concurrent
    // change to any roster row then fails this comparison instead of being approved.
    const next = plannedApprovedState(plan, state, after);
    const violations = [
      ...(await verifyRosterState(tx, plan.effectiveManifest, seasonId)),
      ...plannedValueViolations(plan, after),
      ...compareExpectedState(next, expectedStateOf(after, seasonId, abbrByTeamId)).map(
        (d) => `the roster after the import is not the reviewed plan's roster: ${d}`,
      ),
    ];
    if (violations.length > 0) throw new PostconditionError(violations);

    await tx.rosterOperation.create({
      data: {
        kind: "MANIFEST_IMPORT",
        seasonId,
        version: manifest.version,
        attempt: plan.attempt,
        targetName: options.target,
        inputChecksum: plan.manifestChecksum,
        planChecksum: plan.planChecksum,
        summary: operationSummary(plan),
        input: manifest as unknown as Prisma.InputJsonValue,
        changeSet: restrictChangeSet(
          diffRosterRows(before, after),
          writtenRows(plan, before, after, next),
        ) as unknown as Prisma.InputJsonValue,
        expectedState: next as unknown as Prisma.InputJsonValue,
      },
    });
    return { applied: true, plan };
  }, ROSTER_TRANSACTION_OPTIONS);
}

/**
 * The roster the reviewed plan produces: one entry per manifest player, each field either written
 * by the plan or carried over from the state the plan was built (and drift-checked) on.
 */
function plannedApprovedState(
  plan: ImportPlan,
  state: RosterDbState,
  after: RosterRows,
): ExpectedState {
  const seasonId = plan.target.seasonId;
  const playerByKey = new Map(
    state.players.filter((p) => p.importKey).map((p) => [p.importKey!, p]),
  );
  const playerById = new Map(state.players.map((p) => [p.id, p]));
  const linkByKey = new Map(plan.linkPlayers.map((l) => [l.importKey, l]));
  const createdIdByKey = new Map(
    Object.entries(after.players)
      .filter(([id, p]) => p.importKey && !playerById.has(id))
      .map(([id, p]) => [p.importKey!, id]),
  );
  const membershipByPlayer = new Map(state.memberships.map((m) => [m.playerId, m]));
  const createdMembershipByPlayer = new Map(
    Object.entries(after.memberships)
      .filter(([, m]) => m.seasonId === seasonId)
      .map(([id, m]) => [m.playerId, id]),
  );
  const planned = new Map(
    [...plan.createMemberships, ...plan.updateMemberships].map((m) => [m.importKey, m]),
  );
  const abbrByTeamId = new Map(state.teams.map((t) => [t.id, t.abbreviation]));
  const entries: ExpectedEntry[] = plan.effectiveManifest.players.map((mp) => {
    const existing = playerByKey.get(mp.importKey);
    const linked = linkByKey.get(mp.importKey);
    const playerId = existing?.id ?? linked?.playerId ?? createdIdByKey.get(mp.importKey) ?? "?";
    const row = playerById.get(playerId);
    const current = membershipByPlayer.get(playerId);
    const m = planned.get(mp.importKey);
    return {
      playerId,
      importKey: mp.importKey,
      fullName: mp.fullName,
      shoots: mp.shoots ?? row?.shoots ?? null,
      status: "ACTIVE",
      membershipId: current?.id ?? createdMembershipByPlayer.get(playerId) ?? "?",
      team: m?.team ?? (current ? (abbrByTeamId.get(current.teamId) ?? current.teamId) : "?"),
      jerseyNumber: m ? m.jerseyNumber : (current?.jerseyNumber ?? null),
      jerseyNumberStatus: m ? m.jerseyNumberStatus : (current?.jerseyNumberStatus ?? null),
      position: m ? m.position : (current?.position ?? null),
      line: m ? m.line : (current?.line ?? null),
      rosterStatus: m ? m.rosterStatus : (current?.rosterStatus ?? "ACTIVE"),
    };
  });
  entries.sort((a, b) => a.playerId.localeCompare(b.playerId));
  return { seasonId, entries };
}

/** Player and membership rows the plan itself writes (for its change set). */
function writtenRows(plan: ImportPlan, before: RosterRows, after: RosterRows, next: ExpectedState) {
  const players = new Set<string>([
    ...plan.linkPlayers.map((l) => l.playerId),
    ...plan.updatePlayers.map((u) => u.playerId),
    ...plan.archivePlayers.map((a) => a.playerId),
  ]);
  const created = new Set(plan.createPlayers.map((p) => p.importKey));
  for (const [id, p] of Object.entries(after.players))
    if (!before.players[id] && p.importKey && created.has(p.importKey)) players.add(id);
  const memberships = new Set<string>(
    plan.updateMemberships.flatMap((m) => (m.existingId ? [m.existingId] : [])),
  );
  const createdFor = new Set(
    plan.createMemberships.flatMap((m) => {
      const e = next.entries.find((x) => x.importKey === m.importKey);
      return e ? [e.playerId] : [];
    }),
  );
  for (const [id, m] of Object.entries(after.memberships))
    if (!before.memberships[id] && createdFor.has(m.playerId)) memberships.add(id);
  return { players, memberships };
}

/** Every row the plan writes must hold exactly the planned values before commit. */
function plannedValueViolations(plan: ImportPlan, after: RosterRows): string[] {
  const violations: string[] = [];
  const playerByKey = new Map(
    Object.entries(after.players)
      .filter(([, p]) => p.importKey)
      .map(([id, p]) => [p.importKey!, { id, ...p }]),
  );
  const membershipOf = (playerId: string) =>
    Object.values(after.memberships).find(
      (m) => m.playerId === playerId && m.seasonId === plan.target.seasonId,
    );
  for (const p of [
    ...plan.createPlayers,
    ...plan.linkPlayers.map((l) => ({ ...l, fullName: l.toName })),
  ]) {
    const row = playerByKey.get(p.importKey);
    if (!row || row.fullName !== p.fullName || (p.shoots !== null && row.shoots !== p.shoots))
      violations.push(`${p.importKey} identity does not hold the planned name/handedness`);
  }
  for (const u of plan.updatePlayers) {
    const row = playerByKey.get(u.importKey);
    if (
      !row ||
      (u.data.fullName !== undefined && row.fullName !== u.data.fullName) ||
      (u.data.shoots !== undefined && row.shoots !== u.data.shoots)
    )
      violations.push(`${u.importKey} identity does not hold the planned update`);
  }
  for (const m of [...plan.createMemberships, ...plan.updateMemberships]) {
    const row = playerByKey.get(m.importKey);
    const membership = row ? membershipOf(row.id) : undefined;
    if (
      !membership ||
      membership.teamId !== m.teamId ||
      membership.jerseyNumber !== m.jerseyNumber ||
      membership.jerseyNumberStatus !== m.jerseyNumberStatus ||
      membership.position !== m.position ||
      membership.line !== m.line ||
      membership.rosterStatus !== m.rosterStatus
    )
      violations.push(`${m.importKey} membership does not hold the planned values`);
  }
  for (const a of plan.archivePlayers)
    if (after.players[a.playerId]?.status !== "ARCHIVED")
      violations.push(`${a.playerId} was planned for archival but is not archived`);
  return violations;
}

async function executeImportPlan(tx: Db, plan: ImportPlan, options: ApplyOptions): Promise<void> {
  const now = new Date();
  // Archival is also guarded by the database (players_archive_guard / membership guard): if a
  // membership for this player is committed by anyone at any point, this UPDATE fails.
  for (const a of plan.archivePlayers) {
    await tx.player.update({
      where: { id: a.playerId },
      data: { status: "ARCHIVED", archivedAt: now, archiveReason: a.reason },
    });
  }
  await options.testHooks?.afterArchive?.(tx);

  // Explicit field lists only — nothing from the input object is spread into a Prisma write.
  const playerIdByKey = new Map<string, string>();
  for (const link of plan.linkPlayers) {
    await tx.player.update({
      where: { id: link.playerId },
      data: {
        importKey: link.importKey,
        fullName: link.toName,
        ...(link.shoots ? { shoots: link.shoots } : {}),
      },
    });
    playerIdByKey.set(link.importKey, link.playerId);
  }
  for (const p of plan.createPlayers) {
    const created = await tx.player.create({
      data: { importKey: p.importKey, fullName: p.fullName, shoots: p.shoots },
      select: { id: true },
    });
    playerIdByKey.set(p.importKey, created.id);
  }
  for (const u of plan.updatePlayers) {
    await tx.player.update({ where: { id: u.playerId }, data: u.data });
    playerIdByKey.set(u.importKey, u.playerId);
  }
  if (options.testHooks?.failAfterStep === "players")
    throw new Error("Injected failure after player writes");

  // Stage: clear numbers and line slots that move, so swaps never trip the unique indexes
  // mid-update (PostgreSQL checks non-deferrable uniqueness per statement).
  const staged = plan.updateMemberships.filter((m) =>
    m.changes.some((c) => ["jerseyNumber", "line", "position", "team"].includes(c.field)),
  );
  for (const m of staged) {
    await tx.rosterMembership.update({
      where: { id: m.existingId! },
      data: { jerseyNumber: null, jerseyNumberStatus: null, line: null },
    });
  }
  for (const m of plan.updateMemberships) {
    await tx.rosterMembership.update({
      where: { id: m.existingId! },
      data: {
        teamId: m.teamId,
        jerseyNumber: m.jerseyNumber,
        jerseyNumberStatus: m.jerseyNumberStatus,
        position: m.position,
        line: m.line,
        rosterStatus: m.rosterStatus,
      },
    });
  }
  for (const m of plan.createMemberships) {
    const playerId =
      playerIdByKey.get(m.importKey) ??
      (
        await tx.player.findUniqueOrThrow({
          where: { importKey: m.importKey },
          select: { id: true },
        })
      ).id;
    await tx.rosterMembership.create({
      data: {
        playerId,
        seasonId: plan.target.seasonId,
        teamId: m.teamId,
        jerseyNumber: m.jerseyNumber,
        jerseyNumberStatus: m.jerseyNumberStatus,
        position: m.position,
        line: m.line,
        rosterStatus: m.rosterStatus,
      },
    });
  }
  if (options.testHooks?.failAfterStep === "memberships")
    throw new Error("Injected failure after membership writes");
}

/**
 * Read-only check that the database holds exactly the roster the manifest describes. Runs
 * inside the apply transaction (any violation rolls back) and standalone via `--verify`.
 */
export async function verifyRosterState(
  db: Db,
  manifest: RosterManifest,
  seasonId: string,
): Promise<string[]> {
  const violations: string[] = [];
  const memberships = await db.rosterMembership.findMany({
    where: { seasonId },
    include: {
      player: { select: { id: true, importKey: true, status: true, fullName: true } },
      team: { select: { abbreviation: true } },
    },
  });
  const byKey = new Map(
    memberships.filter((m) => m.player.importKey).map((m) => [m.player.importKey!, m]),
  );
  const manifestKeys = new Set(manifest.players.map((p) => p.importKey));

  for (const mp of manifest.players) {
    const m = byKey.get(mp.importKey);
    if (!m) {
      violations.push(`${mp.importKey} has no ${manifest.season} membership`);
      continue;
    }
    if (m.player.status !== "ACTIVE") violations.push(`${mp.importKey} is not ACTIVE`);
    if (m.team.abbreviation !== mp.team)
      violations.push(`${mp.importKey} is on ${m.team.abbreviation}, manifest says ${mp.team}`);
    if (m.rosterStatus !== mp.rosterStatus)
      violations.push(
        `${mp.importKey} roster status ${m.rosterStatus}, manifest says ${mp.rosterStatus}`,
      );
    if (m.line !== mp.line)
      violations.push(
        `${mp.importKey} line ${m.line ?? "none"}, manifest says ${mp.line ?? "none"}`,
      );
    if (mp.position !== null && m.position !== mp.position)
      violations.push(
        `${mp.importKey} position ${m.position ?? "unknown"}, manifest says ${mp.position}`,
      );
    if (
      mp.jersey?.status === "CONFIRMED" &&
      (m.jerseyNumber !== mp.jersey.number || m.jerseyNumberStatus !== "CONFIRMED")
    ) {
      violations.push(`${mp.importKey} should hold confirmed #${mp.jersey.number}`);
    }
    if (m.jerseyNumber === null) violations.push(`${mp.importKey} has no jersey number`);
  }
  for (const m of memberships) {
    if (!m.player.importKey || !manifestKeys.has(m.player.importKey))
      violations.push(
        `membership ${m.id} (player ${m.player.id}) is not in manifest ${manifest.version}`,
      );
  }
  for (const [abbr, expected] of Object.entries(manifest.expectations.teams)) {
    const team = memberships.filter(
      (m) => m.team.abbreviation === abbr && m.player.status === "ACTIVE",
    );
    if (team.length !== expected.players)
      violations.push(
        `${abbr} has ${team.length} active roster players, expected ${expected.players}`,
      );
    const goalies = team.filter((m) => isGoaltender(m.position)).length;
    if (goalies !== expected.goaltenders)
      violations.push(`${abbr} has ${goalies} goaltenders, expected ${expected.goaltenders}`);
  }
  const unreconciled = await db.player.count({ where: { status: "ACTIVE", importKey: null } });
  if (unreconciled > 0)
    violations.push(
      `${unreconciled} active player record(s) are still unreconciled (no import key)`,
    );
  return violations;
}

/** Human-readable audit summary (the change set holds the exact row images) — never private data. */
function operationSummary(plan: ImportPlan): Prisma.InputJsonValue {
  return {
    datasetVersion: plan.datasetVersion,
    attempt: plan.attempt,
    deploymentTarget: plan.deploymentTarget,
    successorChanges: plan.successorChanges,
    reconciliationChecksum: plan.reconciliationChecksum,
    createdPlayerKeys: plan.createPlayers.map((p) => p.importKey),
    linkedPlayers: plan.linkPlayers.map((l) => ({
      playerId: l.playerId,
      importKey: l.importKey,
      previousName: l.fromName,
    })),
    updatedPlayers: plan.updatePlayers.map((u) => ({ playerId: u.playerId, changes: u.changes })),
    archivedPlayerIds: plan.archivePlayers.map((a) => a.playerId),
    createdMemberships: plan.createMemberships.length,
    updatedMemberships: plan.updateMemberships.map((m) => ({
      importKey: m.importKey,
      changes: m.changes,
    })),
    numberAllocations: plan.numberAllocations,
  };
}
