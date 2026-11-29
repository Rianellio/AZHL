import type { Prisma, PrismaClient } from "@prisma/client";
import { sha256, shortChecksum } from "./canonical";
import { ROSTER_TRANSACTION_OPTIONS, acquireRosterLock } from "./lock";
import { loadRosterState, manifestChecksum, type Db } from "./plan";
import { assertMaintenance } from "./publication";
import { compareExpectedState, type ExpectedEntry, type ExpectedState } from "./snapshot";
import { assertDeploymentTarget } from "./target";
import {
  PostconditionError,
  RosterPlanBlockedError,
  StalePlanError,
  isGoaltender,
  type JerseyStatusValue,
  type RosterManifest,
} from "./types";
import { ROSTER_OPERATION_KINDS } from "./verify";

/**
 * Reviewed adoption of a predecessor roster: a database imported by the original AZHL-001 tooling
 * holds a valid roster but no recorded approved state, so verification and publication are
 * blocked. Adoption establishes that approved state without rewriting anything:
 *
 *   * nothing is created, re-created, deleted or modified — every player id, membership and
 *     operation stays as it is; one ROSTER_ADOPTION operation is appended;
 *   * the recorded MANIFEST_IMPORT must be exactly the authoritative manifest (same version and
 *     manifest checksum), and later operations may only be recorded number batches (the
 *     documented approved corrections, taken from their recorded summaries);
 *   * the roster is compared field by field with the manifest plus those corrections; every
 *     discrepancy is listed and blocks the adoption — the database is never declared approved
 *     just because it is what it is;
 *   * facts the manifest doesn't assert (provisional numbers allocated by the importer, unknown
 *     handedness) are listed for review; the apply needs the reviewed PLAN CHECKSUM, a reason
 *     and MAINTENANCE, and a database that already has an approved state is a no-op.
 */

export type AdoptionPlan = {
  status: "READY" | "NOT_NEEDED" | "BLOCKED";
  blockers: string[];
  /** Differences between the database and the manifest + recorded corrections. */
  discrepancies: string[];
  /** Roster facts not asserted by the manifest or a correction, adopted as they are. */
  unasserted: string[];
  deploymentTarget: string;
  seasonId: string;
  datasetVersion: string;
  /** The recorded predecessor import this adoption approves. */
  predecessor: { sequence: number; version: string } | null;
  corrections: { sequence: number; version: string; entries: number }[];
  /** The approved state the adoption records (the verified roster). */
  adoptedState: ExpectedState;
  planChecksum: string;
};

type Correction = { importKey: string; to: { number: number; status: JerseyStatusValue } };

function parseCorrections(summary: unknown): Correction[] | null {
  if (!Array.isArray(summary)) return null;
  const out: Correction[] = [];
  for (const raw of summary) {
    const e = raw as { importKey?: unknown; to?: { number?: unknown; status?: unknown } };
    if (
      typeof e?.importKey !== "string" ||
      !Number.isInteger(e.to?.number) ||
      (e.to?.status !== "CONFIRMED" && e.to?.status !== "PROVISIONAL")
    )
      return null;
    out.push({
      importKey: e.importKey,
      to: { number: e.to.number as number, status: e.to.status as JerseyStatusValue },
    });
  }
  return out;
}

export async function planRosterAdoption(
  db: Db,
  manifest: RosterManifest,
  options: { target: string },
): Promise<AdoptionPlan> {
  await assertDeploymentTarget(db, options.target);
  const state = await loadRosterState(db, manifest);
  const seasonId = state.season.id;
  const blockers: string[] = [];
  const discrepancies: string[] = [];
  const unasserted: string[] = [];
  const corrections: AdoptionPlan["corrections"] = [];
  let predecessor: AdoptionPlan["predecessor"] = null;

  const live = await db.rosterOperation.findMany({
    where: { seasonId, revertedAt: null, kind: { in: [...ROSTER_OPERATION_KINDS] } },
    orderBy: { sequence: "asc" },
    select: {
      sequence: true,
      kind: true,
      version: true,
      inputChecksum: true,
      summary: true,
      expectedState: true,
    },
  });
  const base = {
    deploymentTarget: options.target,
    seasonId,
    datasetVersion: manifest.version,
    adoptedState: state.actual,
  };
  const checksum = (extra: unknown) =>
    shortChecksum(
      sha256({
        target: options.target,
        manifest: manifestChecksum(manifest),
        operations: live.map((o) => [o.sequence, o.kind, o.version, o.inputChecksum]),
        actual: state.actual,
        extra,
      }),
    );

  const latest = live.at(-1);
  if (latest?.expectedState) {
    // Already has an approved state (adopted earlier, or imported by the current tooling).
    return {
      status: "NOT_NEEDED",
      blockers,
      discrepancies,
      unasserted,
      predecessor,
      corrections,
      ...base,
      planChecksum: checksum("not-needed"),
    };
  }

  let importIndex = -1;
  live.forEach((o, i) => {
    if (o.kind === "MANIFEST_IMPORT") importIndex = i;
  });
  const imported = importIndex >= 0 ? live[importIndex]! : null;
  if (!latest || !imported) {
    blockers.push(
      `no recorded ${manifest.season} manifest import to adopt — use a reviewed import (roster:import)`,
    );
  } else {
    predecessor = { sequence: imported.sequence, version: imported.version };
    if (imported.version !== manifest.version)
      blockers.push(
        `the recorded import #${imported.sequence} is ${imported.version}, not ${manifest.version} — adopt it with its own manifest`,
      );
    else if (imported.inputChecksum !== manifestChecksum(manifest))
      blockers.push(
        `the recorded import #${imported.sequence} was applied with different ${manifest.version} content (checksum ${shortChecksum(imported.inputChecksum)}) — it is not this authoritative manifest`,
      );
    if (manifest.previousVersion !== null)
      blockers.push(
        `adoption covers a first-version import only; ${manifest.version} supersedes ${manifest.previousVersion}`,
      );
    for (const o of live.slice(0, importIndex))
      if (o.expectedState !== null || o.kind !== "MANIFEST_IMPORT")
        blockers.push(
          `operation #${o.sequence} (${o.kind} ${o.version}) precedes the import and is still live — adopt manually`,
        );
    for (const o of live.slice(importIndex + 1)) {
      const parsed = o.kind === "JERSEY_UPDATE" ? parseCorrections(o.summary) : null;
      if (!parsed)
        blockers.push(
          `operation #${o.sequence} (${o.kind} ${o.version}) after the import is not a recorded number batch — it can't be adopted automatically`,
        );
      else corrections.push({ sequence: o.sequence, version: o.version, entries: parsed.length });
    }
  }

  // Expected facts: the manifest, then every recorded correction in order.
  const numberByKey = new Map<string, { number: number; status: JerseyStatusValue } | null>();
  for (const p of manifest.players)
    numberByKey.set(p.importKey, p.jersey?.status === "CONFIRMED" ? p.jersey : null);
  const correctedKeys = new Set<string>();
  for (const o of live.slice(importIndex + 1))
    for (const c of (o.kind === "JERSEY_UPDATE" ? parseCorrections(o.summary) : null) ?? []) {
      numberByKey.set(c.importKey, c.to);
      correctedKeys.add(c.importKey);
    }

  const entryByKey = new Map<string, ExpectedEntry>();
  for (const e of state.actual.entries) {
    if (!e.importKey) {
      discrepancies.push(`membership ${e.membershipId} belongs to unkeyed player ${e.playerId}`);
      continue;
    }
    entryByKey.set(e.importKey, e);
  }
  const manifestKeys = new Set(manifest.players.map((p) => p.importKey));
  for (const e of entryByKey.values())
    if (!manifestKeys.has(e.importKey!))
      discrepancies.push(
        `${e.importKey}: membership ${e.membershipId} is not in manifest ${manifest.version}`,
      );
  const differs = (key: string, field: string, actual: unknown, expected: unknown) =>
    discrepancies.push(
      `${key}: ${field} is ${String(actual ?? "∅")}, ${manifest.version}${correctedKeys.has(key) && field.startsWith("jersey") ? " + recorded corrections" : ""} says ${String(expected ?? "∅")}`,
    );
  for (const mp of manifest.players) {
    const e = entryByKey.get(mp.importKey);
    if (!e) {
      discrepancies.push(`${mp.importKey}: no ${manifest.season} membership`);
      continue;
    }
    if (e.status !== "ACTIVE") differs(mp.importKey, "status", e.status, "ACTIVE");
    if (e.fullName !== mp.fullName) differs(mp.importKey, "fullName", e.fullName, mp.fullName);
    if (mp.shoots !== null && e.shoots !== mp.shoots)
      differs(mp.importKey, "shoots", e.shoots, mp.shoots);
    if (mp.shoots === null && e.shoots !== null)
      unasserted.push(`${mp.importKey}: handedness ${e.shoots} (not asserted by the manifest)`);
    if (e.team !== mp.team) differs(mp.importKey, "team", e.team, mp.team);
    if (e.position !== mp.position) differs(mp.importKey, "position", e.position, mp.position);
    if (e.line !== mp.line) differs(mp.importKey, "line", e.line, mp.line);
    if (e.rosterStatus !== mp.rosterStatus)
      differs(mp.importKey, "rosterStatus", e.rosterStatus, mp.rosterStatus);
    const wanted = numberByKey.get(mp.importKey) ?? null;
    if (wanted) {
      if (e.jerseyNumber !== wanted.number || e.jerseyNumberStatus !== wanted.status)
        differs(
          mp.importKey,
          "jersey",
          e.jerseyNumber === null ? null : `${e.jerseyNumberStatus} #${e.jerseyNumber}`,
          `${wanted.status} #${wanted.number}`,
        );
    } else if (e.jerseyNumber === null || e.jerseyNumberStatus !== "PROVISIONAL") {
      differs(
        mp.importKey,
        "jersey",
        e.jerseyNumber === null ? null : `${e.jerseyNumberStatus} #${e.jerseyNumber}`,
        "a provisional number",
      );
    } else {
      unasserted.push(
        `${mp.importKey}: provisional #${e.jerseyNumber} on ${e.team} (allocated by the importer${mp.jersey ? `, manifest hint #${mp.jersey.number}` : ""})`,
      );
    }
  }
  for (const [abbr, expected] of Object.entries(manifest.expectations.teams)) {
    const team = state.actual.entries.filter((e) => e.team === abbr && e.status === "ACTIVE");
    if (team.length !== expected.players)
      discrepancies.push(`${abbr} has ${team.length} roster players, expected ${expected.players}`);
    const goalies = team.filter((e) => isGoaltender(e.position)).length;
    if (goalies !== expected.goaltenders)
      discrepancies.push(`${abbr} has ${goalies} goaltenders, expected ${expected.goaltenders}`);
  }
  const unreconciled = state.players.filter((p) => p.status === "ACTIVE" && !p.importKey).length;
  if (unreconciled > 0)
    discrepancies.push(`${unreconciled} active player record(s) have no import key`);

  return {
    status: blockers.length > 0 || discrepancies.length > 0 ? "BLOCKED" : "READY",
    blockers,
    discrepancies,
    unasserted,
    predecessor,
    corrections,
    ...base,
    planChecksum: checksum({ blockers, discrepancies, unasserted }),
  };
}

export async function applyRosterAdoption(
  prisma: PrismaClient,
  manifest: RosterManifest,
  options: { target: string; planChecksum: string; reason: string },
): Promise<AdoptionPlan & { adopted: boolean }> {
  if (!options.planChecksum)
    throw new RosterPlanBlockedError(["an adoption needs the PLAN CHECKSUM of a reviewed dry-run"]);
  if (!options.reason.trim()) throw new RosterPlanBlockedError(["an adoption needs a --reason"]);
  return prisma.$transaction(async (tx) => {
    await acquireRosterLock(tx);
    const plan = await planRosterAdoption(tx, manifest, { target: options.target });
    if (plan.status === "NOT_NEEDED") return { ...plan, adopted: false };
    if (plan.status === "BLOCKED")
      throw new RosterPlanBlockedError([...plan.blockers, ...plan.discrepancies]);
    if (plan.planChecksum !== options.planChecksum)
      throw new StalePlanError(options.planChecksum, plan.planChecksum);
    await assertMaintenance(tx, plan.seasonId);

    const version = `adopt-${manifest.version}`;
    const attempts = await tx.rosterOperation.count({
      where: { seasonId: plan.seasonId, kind: "ROSTER_ADOPTION", version },
    });
    await tx.rosterOperation.create({
      data: {
        kind: "ROSTER_ADOPTION",
        seasonId: plan.seasonId,
        version,
        attempt: attempts + 1,
        targetName: options.target,
        inputChecksum: manifestChecksum(manifest),
        planChecksum: plan.planChecksum,
        input: manifest as unknown as Prisma.InputJsonValue,
        summary: {
          reason: options.reason,
          adoptedOperation: plan.predecessor,
          corrections: plan.corrections,
          entries: plan.adoptedState.entries.length,
          unasserted: plan.unasserted.length,
        },
        changeSet: { players: [], memberships: [] },
        expectedState: plan.adoptedState as unknown as Prisma.InputJsonValue,
      },
    });
    // Nothing was written to the roster: the latest approved state must now verify exactly.
    const recheck = await planRosterAdoption(tx, manifest, { target: options.target });
    const violations = compareExpectedState(plan.adoptedState, recheck.adoptedState);
    if (recheck.status !== "NOT_NEEDED" || violations.length > 0)
      throw new PostconditionError(
        violations.length > 0 ? violations : ["the adopted state was not recorded"],
      );
    return { ...plan, adopted: true };
  }, ROSTER_TRANSACTION_OPTIONS);
}
