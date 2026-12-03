import type { Prisma, PrismaClient } from "@prisma/client";
import { resolveTeamNumbers, type NumberRequest } from "./allocate-numbers";
import { sha256, shortChecksum } from "./canonical";
import { ROSTER_TRANSACTION_OPTIONS, acquireRosterLock } from "./lock";
import { PrerequisiteError, type Db } from "./plan";
import {
  compareExpectedState,
  diffRosterRows,
  expectedStateOf,
  loadRosterRows,
  restrictChangeSet,
  type ExpectedState,
} from "./snapshot";
import { assertDeploymentTarget } from "./target";
import { actualExpectedState, approvedBaseline, latestApprovedOperation } from "./verify";
import {
  IMPORT_KEY_PATTERN,
  JERSEY_MAX,
  JERSEY_MIN,
  PostconditionError,
  RosterPlanBlockedError,
  RosterValidationError,
  StalePlanError,
  type JerseyStatusValue,
} from "./types";

/**
 * Confirming official jersey numbers after the initial import. Every entry in a batch is a
 * CONFIRMED number from the league; the batch is applied atomically or not at all.
 */

export type JerseyUpdateBatch = {
  /** Unique per season, e.g. "2026-27-numbers-001". Same version + same content = no-op. */
  version: string;
  league: string;
  season: string;
  updates: readonly { importKey: string; number: number }[];
};

export function parseJerseyUpdateBatch(input: unknown): JerseyUpdateBatch {
  const problems: string[] = [];
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isRecord(input))
    throw new RosterValidationError("Jersey update batch is not an object", ["expected an object"]);
  for (const key of Object.keys(input))
    if (!["version", "league", "season", "updates"].includes(key))
      problems.push(`unsupported field "${key}"`);
  if (typeof input.version !== "string" || !/^[0-9]{4}-[0-9]{2}-[a-z0-9-]+$/.test(input.version))
    problems.push("version must look like 2026-27-numbers-001");
  if (typeof input.league !== "string") problems.push("league must be a league slug");
  if (typeof input.season !== "string") problems.push("season must be a season label");
  const updates: { importKey: string; number: number }[] = [];
  if (!Array.isArray(input.updates) || input.updates.length === 0)
    problems.push("updates must be a non-empty list");
  else
    input.updates.forEach((u, i) => {
      if (!isRecord(u)) return problems.push(`updates[${i}]: not an object`);
      for (const key of Object.keys(u))
        if (!["importKey", "number"].includes(key))
          problems.push(`updates[${i}]: unsupported field "${key}"`);
      if (typeof u.importKey !== "string" || !IMPORT_KEY_PATTERN.test(u.importKey))
        problems.push(`updates[${i}]: invalid importKey`);
      if (
        !Number.isInteger(u.number) ||
        (u.number as number) < JERSEY_MIN ||
        (u.number as number) > JERSEY_MAX
      ) {
        problems.push(`updates[${i}]: number must be an integer ${JERSEY_MIN}-${JERSEY_MAX}`);
      }
      updates.push({ importKey: u.importKey as string, number: u.number as number });
    });
  const keys = updates.map((u) => u.importKey);
  for (const key of new Set(keys))
    if (keys.filter((k) => k === key).length > 1) problems.push(`${key} appears more than once`);
  if (problems.length > 0)
    throw new RosterValidationError("Malformed jersey update batch", problems);
  return {
    version: input.version as string,
    league: input.league as string,
    season: input.season as string,
    updates,
  };
}

export type JerseyChange = {
  importKey: string;
  fullName: string;
  team: string;
  membershipId: string;
  from: { number: number | null; status: JerseyStatusValue | null };
  to: { number: number; status: JerseyStatusValue };
  /** "confirmed" for batch entries; "displaced" for provisional numbers moved out of the way. */
  kind: "confirmed" | "displaced";
  reason: string | null;
};

export type JerseyUpdatePlan = {
  status: "READY" | "ALREADY_APPLIED" | "BLOCKED";
  blockers: string[];
  version: string;
  seasonId: string;
  deploymentTarget: string;
  /** > 1 only when re-applying a version whose earlier attempts were all reverted. */
  attempt: number;
  inputChecksum: string;
  planChecksum: string;
  changes: JerseyChange[];
};

async function loadSeasonMemberships(db: Db, batch: JerseyUpdateBatch) {
  const league = await db.league.findUnique({
    where: { slug: batch.league },
    select: { id: true },
  });
  if (!league) throw new PrerequisiteError(`League "${batch.league}" does not exist`);
  const seasons = await db.season.findMany({
    where: { leagueId: league.id, label: batch.season },
    select: { id: true },
  });
  if (seasons.length !== 1)
    throw new PrerequisiteError(
      `Expected exactly one "${batch.season}" season, found ${seasons.length}`,
    );
  const seasonId = seasons[0]!.id;
  // EVERY membership of the season — archived and unkeyed holders still occupy their numbers
  // in the (season, team, number) unique index, so the plan must see them.
  const memberships = await db.rosterMembership.findMany({
    where: { seasonId },
    include: {
      player: { select: { importKey: true, fullName: true, status: true } },
      team: { select: { abbreviation: true } },
    },
    orderBy: { id: "asc" },
  });
  const operations = await db.rosterOperation.findMany({
    where: { seasonId, kind: "JERSEY_UPDATE", version: batch.version },
    select: { attempt: true, inputChecksum: true, revertedAt: true },
  });
  const [approved, actual] = await Promise.all([
    latestApprovedOperation(db, seasonId),
    actualExpectedState(db, seasonId),
  ]);
  return { seasonId, memberships, operations, approved, actual };
}

export async function planJerseyUpdate(
  db: Db,
  batch: JerseyUpdateBatch,
  options: { target: string },
): Promise<JerseyUpdatePlan> {
  await assertDeploymentTarget(db, options.target);
  const { seasonId, memberships, operations, approved, actual } = await loadSeasonMemberships(
    db,
    batch,
  );
  const inputChecksum = sha256(batch);
  const blockers: string[] = [];
  const snapshot = memberships.map((m) => ({
    id: m.id,
    key: m.player.importKey,
    status: m.player.status,
    team: m.teamId,
    n: m.jerseyNumber,
    s: m.jerseyNumberStatus,
  }));
  const planChecksum = shortChecksum(
    sha256({
      inputChecksum,
      snapshot,
      operations: operations.map((o) => [o.attempt, o.inputChecksum, o.revertedAt !== null]),
      approvedSequence: approved?.sequence ?? null,
      target: options.target,
    }),
  );
  const attempt = Math.max(0, ...operations.map((o) => o.attempt)) + 1;
  const base = {
    version: batch.version,
    seasonId,
    deploymentTarget: options.target,
    attempt,
    inputChecksum,
    planChecksum,
  };

  if (operations.some((o) => o.inputChecksum !== inputChecksum))
    blockers.push(
      `batch ${batch.version} was already applied with different content; use a new version`,
    );
  else if (operations.some((o) => o.revertedAt === null))
    return { status: "ALREADY_APPLIED", blockers, changes: [], ...base };

  if (!approved?.expectedState)
    blockers.push(
      approved
        ? `the latest roster operation (#${approved.sequence}) predates recorded approved states — establish one with a reviewed adoption first (roster:import --adopt)`
        : `no approved ${batch.season} roster exists yet — numbers are confirmed after the import`,
    );
  else
    blockers.push(
      ...compareExpectedState(approved.expectedState as unknown as ExpectedState, actual).map(
        (d) => `unexplained drift from the approved roster: ${d}`,
      ),
    );

  // Update targets: active, keyed players. Everyone else is a number holder only.
  const eligible = (m: (typeof memberships)[number]) =>
    m.player.importKey !== null && m.player.status === "ACTIVE";
  const byKey = new Map(memberships.filter(eligible).map((m) => [m.player.importKey!, m]));
  for (const u of batch.updates)
    if (!byKey.has(u.importKey))
      blockers.push(`${u.importKey} has no active ${batch.season} roster membership`);

  const changes: JerseyChange[] = [];
  const teams = new Set(
    batch.updates.flatMap((u) => (byKey.get(u.importKey) ? [byKey.get(u.importKey)!.teamId] : [])),
  );
  for (const teamId of teams) {
    const teamMemberships = memberships.filter((m) => m.teamId === teamId && eligible(m));
    const abbr = teamMemberships[0]?.team.abbreviation ?? teamId;
    const reserved = new Map<number, string>();
    for (const m of memberships)
      if (m.teamId === teamId && !eligible(m) && m.jerseyNumber !== null)
        reserved.set(
          m.jerseyNumber,
          `membership ${m.id} (${m.player.importKey ?? "unkeyed player"}${m.player.status === "ARCHIVED" ? ", archived" : ""})`,
        );
    const requests: NumberRequest[] = teamMemberships.map((m) => {
      const update = batch.updates.find((u) => u.importKey === m.player.importKey);
      return {
        key: m.player.importKey!,
        current:
          m.jerseyNumber !== null && m.jerseyNumberStatus !== null
            ? { number: m.jerseyNumber, status: m.jerseyNumberStatus }
            : null,
        asserted: update ? { number: update.number, status: "CONFIRMED" } : null,
      };
    });
    const { resolutions, conflicts } = resolveTeamNumbers(abbr, requests, reserved);
    blockers.push(...conflicts.map((c) => `number conflict: ${c}`));
    for (const r of resolutions) {
      const m = byKey.get(r.key)!;
      if (m.jerseyNumber === r.number && m.jerseyNumberStatus === r.status) continue;
      const confirmedByBatch = batch.updates.some((u) => u.importKey === r.key);
      changes.push({
        importKey: r.key,
        fullName: m.player.fullName,
        team: abbr,
        membershipId: m.id,
        from: { number: m.jerseyNumber, status: m.jerseyNumberStatus },
        to: { number: r.number, status: r.status },
        kind: confirmedByBatch ? "confirmed" : "displaced",
        reason: r.reason,
      });
    }
  }

  return { status: blockers.length > 0 ? "BLOCKED" : "READY", blockers, changes, ...base };
}

export async function applyJerseyUpdate(
  prisma: PrismaClient,
  batch: JerseyUpdateBatch,
  options: {
    target: string;
    planChecksum: string;
    /** Test-only interleaving points (not reachable from the CLI). */
    testHooks?: {
      /** After the number writes, before the postcondition read. */
      afterWrites?: () => Promise<void>;
      /** After the postcondition read, before the operation is recorded. */
      afterPostconditions?: () => Promise<void>;
    };
  },
): Promise<JerseyUpdatePlan> {
  if (!options.planChecksum)
    throw new RosterPlanBlockedError(["an apply needs the PLAN CHECKSUM of a reviewed dry-run"]);
  return prisma.$transaction(async (tx) => {
    await acquireRosterLock(tx);
    const plan = await planJerseyUpdate(tx, batch, { target: options.target });
    if (plan.status === "BLOCKED") throw new RosterPlanBlockedError(plan.blockers);
    if (plan.planChecksum !== options.planChecksum)
      throw new StalePlanError(options.planChecksum, plan.planChecksum);
    if (plan.status === "ALREADY_APPLIED") return plan;
    const before = await loadRosterRows(tx, plan.seasonId);

    // Two-phase write: free every moving number first, then assign — a swap (or a longer cycle)
    // never has two rows holding the same number between statements.
    for (const c of plan.changes) {
      await tx.rosterMembership.update({
        where: { id: c.membershipId },
        data: { jerseyNumber: null, jerseyNumberStatus: null },
      });
    }
    for (const c of plan.changes) {
      await tx.rosterMembership.update({
        where: { id: c.membershipId },
        data: { jerseyNumber: c.to.number, jerseyNumberStatus: c.to.status },
      });
    }
    // The next approved state is the previous one plus exactly the reviewed number changes —
    // never the rows as read back, which could include another writer's concurrent change.
    const approved = await approvedBaseline(tx, plan.seasonId);
    if (!approved.ok) throw new RosterPlanBlockedError([approved.reason]);
    const next = withNumberChanges(approved.state, plan.changes);
    await options.testHooks?.afterWrites?.();
    const after = await loadRosterRows(tx, plan.seasonId);
    const teams = await tx.team.findMany({ select: { id: true, abbreviation: true } });
    const violations = compareExpectedState(
      next,
      expectedStateOf(after, plan.seasonId, new Map(teams.map((t) => [t.id, t.abbreviation]))),
    ).map((d) => `the roster after the update is not the approved roster plus this batch: ${d}`);
    if (violations.length > 0) throw new PostconditionError(violations);
    await options.testHooks?.afterPostconditions?.();
    await tx.rosterOperation.create({
      data: {
        kind: "JERSEY_UPDATE",
        seasonId: plan.seasonId,
        version: batch.version,
        attempt: plan.attempt,
        targetName: options.target,
        inputChecksum: plan.inputChecksum,
        planChecksum: plan.planChecksum,
        input: batch as unknown as Prisma.InputJsonValue,
        changeSet: restrictChangeSet(diffRosterRows(before, after), {
          players: new Set(),
          memberships: new Set(plan.changes.map((c) => c.membershipId)),
        }) as unknown as Prisma.InputJsonValue,
        expectedState: next as unknown as Prisma.InputJsonValue,
        summary: plan.changes.map((c) => ({
          importKey: c.importKey,
          team: c.team,
          from: c.from,
          to: c.to,
          kind: c.kind,
          reason: c.reason,
        })),
      },
    });
    return plan;
  }, ROSTER_TRANSACTION_OPTIONS);
}

/** `state` with each change's membership holding its new number (everything else unchanged). */
function withNumberChanges(state: ExpectedState, changes: readonly JerseyChange[]): ExpectedState {
  const byMembership = new Map(changes.map((c) => [c.membershipId, c]));
  return {
    seasonId: state.seasonId,
    entries: state.entries.map((e) => {
      const c = byMembership.get(e.membershipId);
      return c ? { ...e, jerseyNumber: c.to.number, jerseyNumberStatus: c.to.status } : e;
    }),
  };
}
