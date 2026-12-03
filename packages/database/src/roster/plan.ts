import type { Prisma } from "@prisma/client";
import { resolveTeamNumbers, type NumberRequest, type NumberSource } from "./allocate-numbers";
import { canonicalJson, sha256, shortChecksum } from "./canonical";
import { looksLikeLegacyGeneratedName, nameSimilarity } from "./legacy";
import { compareExpectedState, type ExpectedEntry, type ExpectedState } from "./snapshot";
import { summarizeManifest, validateManifest } from "./validate-manifest";
import { actualExpectedState, latestApprovedOperation } from "./verify";
import type {
  HandednessValue,
  JerseyStatusValue,
  ManifestPlayer,
  ReconciliationFile,
  RosterManifest,
  RosterPositionValue,
  RosterStatusValue,
} from "./types";

export type Db = Prisma.TransactionClient;

// ---------------------------------------------------------------------------------------------
// Database state — the only inputs the plan depends on besides the manifest and reconciliation.
// Private biography values are reduced to presence flags at load time and never leave this file.
// ---------------------------------------------------------------------------------------------

export type StatePlayer = {
  id: string;
  importKey: string | null;
  fullName: string;
  status: "ACTIVE" | "ARCHIVED";
  shoots: HandednessValue | null;
  hasPortrait: boolean;
  hasBiography: boolean;
  legacyTeamId: string | null;
  legacyJerseyNumber: number | null;
  legacyPosition: string | null;
  /** Memberships in seasons other than the target one — dependent data. */
  otherSeasonMemberships: number;
};

export type StateMembership = {
  id: string;
  playerId: string;
  teamId: string;
  jerseyNumber: number | null;
  jerseyNumberStatus: JerseyStatusValue | null;
  position: RosterPositionValue | null;
  line: number | null;
  rosterStatus: RosterStatusValue;
};

export type StateOperation = {
  id: string;
  sequence: number;
  kind: string;
  version: string;
  attempt: number;
  inputChecksum: string;
  reverted: boolean;
  appliedAt: string;
};

export type RosterDbState = {
  league: { id: string; slug: string };
  season: { id: string; label: string };
  teams: { id: string; abbreviation: string }[];
  players: StatePlayer[];
  memberships: StateMembership[];
  operations: StateOperation[];
  /** The season roster as the latest non-reverted roster operation approved it (`state` is
   * null for an operation that predates recorded approved states). */
  approved: { sequence: number; state: ExpectedState | null } | null;
  /** The season roster as it actually is, in the same shape. */
  actual: ExpectedState;
  /** The latest non-reverted manifest import: the approved facts a successor merges against. */
  previousManifest: {
    version: string;
    manifest: RosterManifest | null;
    approvedState: ExpectedState | null;
  } | null;
};

export class PrerequisiteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PrerequisiteError";
  }
}

/** Resolves league → season → teams strictly (never by `isCurrent`, never creating anything). */
export async function loadRosterState(
  db: Db,
  target: { league: string; season: string; teams: readonly string[] },
): Promise<RosterDbState> {
  const league = await db.league.findUnique({
    where: { slug: target.league },
    select: { id: true, slug: true },
  });
  if (!league)
    throw new PrerequisiteError(
      `League "${target.league}" does not exist — bootstrap it first (pnpm db:seed). The importer never creates leagues.`,
    );

  const seasons = await db.season.findMany({
    where: { leagueId: league.id, label: target.season },
    select: { id: true, label: true },
  });
  if (seasons.length !== 1) {
    throw new PrerequisiteError(
      `Expected exactly one "${target.season}" season in league "${target.league}", found ${seasons.length}. The importer never creates or guesses seasons.`,
    );
  }
  const season = seasons[0]!;

  const teams = await db.team.findMany({
    where: { abbreviation: { in: [...target.teams] } },
    select: { id: true, abbreviation: true },
  });
  const missing = target.teams.filter((abbr) => !teams.some((t) => t.abbreviation === abbr));
  if (missing.length > 0)
    throw new PrerequisiteError(
      `Missing teams: ${missing.join(", ")}. The importer never creates teams.`,
    );

  const [players, memberships, otherCounts, operations] = await Promise.all([
    db.player.findMany({
      select: {
        id: true,
        importKey: true,
        fullName: true,
        status: true,
        shoots: true,
        portraitUrl: true,
        birthDate: true,
        birthYear: true,
        legacyTeamId: true,
        legacyJerseyNumber: true,
        legacyPosition: true,
      },
      orderBy: { id: "asc" },
    }),
    db.rosterMembership.findMany({ where: { seasonId: season.id }, orderBy: { id: "asc" } }),
    db.rosterMembership.groupBy({
      by: ["playerId"],
      where: { seasonId: { not: season.id } },
      _count: { _all: true },
    }),
    db.rosterOperation.findMany({
      where: { seasonId: season.id },
      orderBy: { sequence: "asc" },
      select: {
        id: true,
        sequence: true,
        kind: true,
        version: true,
        attempt: true,
        inputChecksum: true,
        revertedAt: true,
        appliedAt: true,
      },
    }),
  ]);
  const otherByPlayer = new Map(otherCounts.map((row) => [row.playerId, row._count._all]));
  const [latest, actual, previousImport] = await Promise.all([
    latestApprovedOperation(db, season.id),
    actualExpectedState(db, season.id),
    db.rosterOperation.findFirst({
      where: { seasonId: season.id, kind: "MANIFEST_IMPORT", revertedAt: null },
      orderBy: { sequence: "desc" },
      select: { sequence: true, version: true, input: true, expectedState: true },
    }),
  ]);
  // An import recorded before approved states existed is approved by a later reviewed adoption,
  // which recorded the manifest and the approved roster on its behalf.
  const adoption =
    previousImport && previousImport.expectedState === null
      ? await db.rosterOperation.findFirst({
          where: {
            seasonId: season.id,
            kind: "ROSTER_ADOPTION",
            version: `adopt-${previousImport.version}`,
            revertedAt: null,
            sequence: { gt: previousImport.sequence },
          },
          orderBy: { sequence: "desc" },
          select: { input: true, expectedState: true },
        })
      : null;

  return {
    league,
    season,
    teams: teams.sort((a, b) => a.abbreviation.localeCompare(b.abbreviation)),
    players: players.map((p) => ({
      id: p.id,
      importKey: p.importKey,
      fullName: p.fullName,
      status: p.status,
      shoots: p.shoots,
      hasPortrait: p.portraitUrl !== null,
      hasBiography: p.birthDate !== null || p.birthYear !== null,
      legacyTeamId: p.legacyTeamId,
      legacyJerseyNumber: p.legacyJerseyNumber,
      legacyPosition: p.legacyPosition,
      otherSeasonMemberships: otherByPlayer.get(p.id) ?? 0,
    })),
    memberships: memberships.map((m) => ({
      id: m.id,
      playerId: m.playerId,
      teamId: m.teamId,
      jerseyNumber: m.jerseyNumber,
      jerseyNumberStatus: m.jerseyNumberStatus,
      position: m.position,
      line: m.line,
      rosterStatus: m.rosterStatus,
    })),
    operations: operations.map((o) => ({
      id: o.id,
      sequence: o.sequence,
      kind: o.kind,
      version: o.version,
      attempt: o.attempt,
      inputChecksum: o.inputChecksum,
      reverted: o.revertedAt !== null,
      appliedAt: o.appliedAt.toISOString(),
    })),
    approved: latest
      ? {
          sequence: latest.sequence,
          state: latest.expectedState as unknown as ExpectedState | null,
        }
      : null,
    actual,
    previousManifest: previousImport
      ? {
          version: previousImport.version,
          manifest: (previousImport.input ??
            adoption?.input ??
            null) as unknown as RosterManifest | null,
          approvedState: (previousImport.expectedState ??
            adoption?.expectedState ??
            null) as unknown as ExpectedState | null,
        }
      : null,
  };
}

/** Fields a manifest asserts per player. */
export type MergedField =
  "fullName" | "shoots" | "team" | "jersey" | "position" | "line" | "rosterStatus";

/**
 * Successor manifests are merged against the previous approved manifest, field by field. A
 * field the new version leaves exactly as the previous version had it is NOT asserted: the
 * current approved value — including later approved corrections such as a confirmed jersey
 * number — is kept, so a copied manifest under a new version can never restore old values.
 * Only fields the new version actually changes are applied; if such a field was also corrected
 * after the previous version (database value ≠ value approved with that version) and the two
 * disagree, the plan is blocked until a new version resolves it explicitly.
 *
 * Unasserted fields are expressed in the manifest's own "keep" vocabulary (null jersey /
 * position / handedness; current name, team, line and status), so the rest of the planner and
 * the postconditions work unchanged on the effective manifest.
 */
export function mergeSuccessorManifest(
  manifest: RosterManifest,
  previous: RosterManifest,
  approvedAtPrevious: ExpectedState,
  actual: ExpectedState,
): {
  players: ManifestPlayer[];
  conflicts: string[];
  changed: { importKey: string; field: MergedField }[];
} {
  const previousByKey = new Map(previous.players.map((p) => [p.importKey, p]));
  const approvedByKey = new Map(
    approvedAtPrevious.entries.filter((e) => e.importKey).map((e) => [e.importKey!, e]),
  );
  const actualByKey = new Map(
    actual.entries.filter((e) => e.importKey).map((e) => [e.importKey!, e]),
  );
  const conflicts: string[] = [];
  const changed: { importKey: string; field: MergedField }[] = [];

  const players = manifest.players.map((mp): ManifestPlayer => {
    const prev = previousByKey.get(mp.importKey);
    const approved = approvedByKey.get(mp.importKey);
    const current = actualByKey.get(mp.importKey);
    if (!prev || !approved || !current) return mp; // new to the roster: everything is asserted
    const eff: ManifestPlayer = { ...mp };
    const conflict = (name: MergedField, detail: string) =>
      conflicts.push(
        `${mp.importKey} ${name}: ${manifest.version} changes it (${detail}), but it was corrected after ${previous.version} by a later approved operation — resolve it explicitly in a new manifest version`,
      );
    /** unchanged → keep(); changed → asserted, conflicting if corrected since and different. */
    const merge = <K extends keyof ExpectedEntry>(
      name: MergedField,
      key: K,
      unchanged: boolean,
      wanted: ExpectedEntry[K] | null,
      keep: () => void,
      detail: string,
    ) => {
      if (unchanged || wanted === null) return keep(); // a null assertion never clears
      changed.push({ importKey: mp.importKey, field: name });
      if (current[key] !== approved[key] && current[key] !== wanted) conflict(name, detail);
    };

    merge(
      "fullName",
      "fullName",
      mp.fullName === prev.fullName,
      mp.fullName,
      () => (eff.fullName = current.fullName),
      `${prev.fullName} → ${mp.fullName}`,
    );
    merge(
      "shoots",
      "shoots",
      mp.shoots === prev.shoots,
      mp.shoots,
      () => (eff.shoots = null),
      `${prev.shoots ?? "∅"} → ${mp.shoots ?? "∅"}`,
    );
    merge(
      "team",
      "team",
      mp.team === prev.team,
      mp.team,
      () => (eff.team = current.team),
      `${prev.team} → ${mp.team}`,
    );
    merge(
      "position",
      "position",
      mp.position === prev.position,
      mp.position,
      () => (eff.position = null),
      `${prev.position ?? "∅"} → ${mp.position ?? "∅"}`,
    );
    merge(
      "line",
      "line",
      mp.line === prev.line,
      mp.line,
      () => (eff.line = current.line),
      `${prev.line ?? "none"} → ${mp.line ?? "none"}`,
    );
    merge(
      "rosterStatus",
      "rosterStatus",
      mp.rosterStatus === prev.rosterStatus,
      mp.rosterStatus,
      () => (eff.rosterStatus = current.rosterStatus),
      `${prev.rosterStatus} → ${mp.rosterStatus}`,
    );

    // Jersey: an unchanged assertion is not re-asserted (the held — possibly later corrected —
    // number is kept). A changed provisional hint or TBD keeps its normal meaning (never
    // overrides a held number). A changed CONFIRMED number applies unless it contradicts a
    // correction made after the previous version.
    if (canonicalJson(mp.jersey) === canonicalJson(prev.jersey)) eff.jersey = null;
    else if (mp.jersey?.status === "CONFIRMED") {
      changed.push({ importKey: mp.importKey, field: "jersey" });
      const corrected =
        current.jerseyNumber !== approved.jerseyNumber ||
        current.jerseyNumberStatus !== approved.jerseyNumberStatus;
      const agrees =
        current.jerseyNumber === mp.jersey.number && current.jerseyNumberStatus === "CONFIRMED";
      if (corrected && !agrees)
        conflict(
          "jersey",
          `${prev.jersey ? `#${prev.jersey.number}` : "TBD"} → confirmed #${mp.jersey.number}`,
        );
    }
    return eff;
  });
  return { players, conflicts, changed };
}

// ---------------------------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------------------------

export type FieldChange = {
  field: string;
  from: string | number | null;
  to: string | number | null;
};

export type LegacyClassification =
  "EXPLICIT_REAL" | "VERIFIED_DEMO" | "POTENTIAL_MATCH" | "UNKNOWN";

export type LegacyRecord = {
  playerId: string;
  fullName: string;
  status: "ACTIVE" | "ARCHIVED";
  legacyTeam: string | null;
  legacyJerseyNumber: number | null;
  legacyPosition: string | null;
  classification: LegacyClassification;
  /** Manifest players this row might be — a hint for the operator, never acted on automatically. */
  candidates: { importKey: string; fullName: string }[];
  dependents: { otherSeasonMemberships: number; hasPortrait: boolean; hasBiography: boolean };
  evidence: string[];
};

export type PlannedMembership = {
  importKey: string;
  team: string;
  existingId: string | null;
  teamId: string;
  jerseyNumber: number;
  jerseyNumberStatus: JerseyStatusValue;
  numberSource: NumberSource;
  position: RosterPositionValue | null;
  line: number | null;
  rosterStatus: RosterStatusValue;
  changes: FieldChange[];
};

export type ImportPlan = {
  status: "READY" | "ALREADY_APPLIED" | "BLOCKED";
  blockers: string[];
  warnings: string[];
  target: { league: string; season: string; seasonId: string };
  /** Deployment-target identity this plan was built for (part of the plan checksum). */
  deploymentTarget: string;
  datasetVersion: string;
  /** 1 for a first application; n+1 when re-applying a version whose earlier attempts were
   * all reverted by a guarded recovery. */
  attempt: number;
  /** The manifest with every unasserted successor field in "keep" form (see mergeSuccessorManifest).
   * Equal to the manifest for a first import. Postconditions run against it. */
  effectiveManifest: RosterManifest;
  /** Fields this version explicitly changes relative to its previous approved version. */
  successorChanges: { importKey: string; field: MergedField }[];
  manifestChecksum: string;
  reconciliationChecksum: string;
  /** Binds an apply to this exact manifest + reconciliation + database state. */
  planChecksum: string;
  existingCounts: Record<string, { memberships: number; legacyActivePlayers: number }>;
  expectedCounts: Record<string, { players: number; goaltenders: number }>;
  createPlayers: { importKey: string; fullName: string; shoots: HandednessValue | null }[];
  linkPlayers: {
    playerId: string;
    importKey: string;
    fromName: string;
    toName: string;
    shoots: HandednessValue | null;
    evidence: string;
  }[];
  updatePlayers: {
    playerId: string;
    importKey: string;
    data: { fullName?: string; shoots?: HandednessValue };
    changes: FieldChange[];
  }[];
  archivePlayers: { playerId: string; fullName: string; reason: string }[];
  createMemberships: PlannedMembership[];
  updateMemberships: PlannedMembership[];
  numberAllocations: {
    importKey: string;
    team: string;
    number: number;
    source: NumberSource;
    reason: string | null;
  }[];
  numberConflicts: string[];
  legacyInventory: LegacyRecord[];
  unexpectedRecords: string[];
  preserved: string[];
};

/** Order-insensitive: a manifest with its players (or teams) reordered is the same dataset. */
export function manifestChecksum(manifest: RosterManifest): string {
  return sha256({
    ...manifest,
    teams: [...manifest.teams].sort(),
    allowedDuplicateNames: [...manifest.allowedDuplicateNames]
      .map((d) => ({ ...d, importKeys: [...d.importKeys].sort() }))
      .sort((a, b) => a.fullName.localeCompare(b.fullName)),
    players: [...manifest.players].sort((a, b) => a.importKey.localeCompare(b.importKey)),
  });
}

export function buildImportPlan(
  manifest: RosterManifest,
  reconciliation: ReconciliationFile,
  state: RosterDbState,
  options: { target: string },
): ImportPlan {
  const blockers: string[] = [];
  const warnings: string[] = [];
  const mChecksum = manifestChecksum(manifest);
  const rChecksum = sha256(reconciliation);

  blockers.push(...validateManifest(manifest).map((p) => `manifest: ${p}`));
  if (reconciliation.datasetVersion !== manifest.version)
    blockers.push(
      `reconciliation file targets ${reconciliation.datasetVersion}, manifest is ${manifest.version}`,
    );
  if (reconciliation.season !== manifest.season)
    blockers.push(
      `reconciliation file targets season ${reconciliation.season}, manifest is ${manifest.season}`,
    );

  const teamIdByAbbr = new Map(state.teams.map((t) => [t.abbreviation, t.id]));
  const abbrByTeamId = new Map(state.teams.map((t) => [t.id, t.abbreviation]));
  const playerById = new Map(state.players.map((p) => [p.id, p]));
  const playerByKey = new Map(
    state.players.filter((p) => p.importKey).map((p) => [p.importKey!, p]),
  );
  const membershipByPlayer = new Map(state.memberships.map((m) => [m.playerId, m]));
  const manifestKeys = new Set(manifest.players.map((p) => p.importKey));

  // --- Version history: same version must mean same content; versions apply in order. A
  // version whose earlier attempts were all reverted by a guarded recovery may be re-applied
  // (as the next attempt) — but only with exactly the same content. ---
  const imports = state.operations.filter((o) => o.kind === "MANIFEST_IMPORT");
  const sameVersion = imports.filter((o) => o.version === manifest.version);
  const liveSameVersion = sameVersion.find((o) => !o.reverted);
  const attempt = Math.max(0, ...sameVersion.map((o) => o.attempt)) + 1;
  let alreadyApplied = false;
  const differing = sameVersion.find((o) => o.inputChecksum !== mChecksum);
  if (differing)
    blockers.push(
      `version ${manifest.version} was already applied with a different manifest (checksum ${shortChecksum(differing.inputChecksum)}); publish changes as a new version`,
    );
  else if (liveSameVersion) alreadyApplied = true;
  if (!liveSameVersion) {
    const latest = imports.filter((o) => !o.reverted).at(-1)?.version ?? null;
    if (manifest.previousVersion !== latest) {
      blockers.push(
        latest === null
          ? `manifest declares previousVersion ${manifest.previousVersion}, but no manifest is currently applied to ${manifest.season}`
          : `manifest supersedes ${manifest.previousVersion ?? "nothing"}, but the latest applied version is ${latest} — obsolete or out-of-order manifest`,
      );
    }
  }

  // --- The database must hold exactly the last approved roster: unexplained drift is never
  // silently adopted (or overwritten) by a new import. ---
  if (!alreadyApplied) {
    if (state.approved === null) {
      if (state.actual.entries.length > 0)
        blockers.push(
          `${state.actual.entries.length} ${manifest.season} membership(s) exist without any approved roster operation — unexplained drift`,
        );
    } else if (state.approved.state === null) {
      blockers.push(
        `the latest roster operation (#${state.approved.sequence}) predates recorded approved states — establish one with a reviewed adoption first (roster:import --adopt)`,
      );
    } else {
      blockers.push(
        ...compareExpectedState(state.approved.state, state.actual).map(
          (d) => `unexplained drift from the approved roster: ${d}`,
        ),
      );
    }
  }

  // --- Successor manifests merge against the previous approved version. ---
  let effectivePlayers: readonly ManifestPlayer[] = manifest.players;
  let successorChanges: ImportPlan["successorChanges"] = [];
  if (!alreadyApplied && manifest.previousVersion !== null && state.previousManifest) {
    const previous = state.previousManifest;
    if (previous.version !== manifest.previousVersion) {
      // already reported by the version-order check above
    } else if (previous.manifest === null || previous.approvedState === null) {
      blockers.push(
        `the approved content of ${previous.version} is not recorded, so ${manifest.version} can't be merged against it safely`,
      );
    } else {
      const merged = mergeSuccessorManifest(
        manifest,
        previous.manifest,
        previous.approvedState,
        state.actual,
      );
      effectivePlayers = merged.players;
      successorChanges = merged.changed;
      blockers.push(...merged.conflicts.map((c) => `correction conflict: ${c}`));
    }
  }
  const effectiveManifest: RosterManifest = { ...manifest, players: effectivePlayers };

  // --- Reconciliation mapping: explicit, one-to-one, consistent. ---
  const linkByPlayer = new Map<string, ReconciliationFile["link"][number]>();
  const linkByKey = new Map<string, ReconciliationFile["link"][number]>();
  for (const link of reconciliation.link) {
    const player = playerById.get(link.playerId);
    if (linkByPlayer.has(link.playerId))
      blockers.push(`reconciliation links player ${link.playerId} more than once`);
    if (linkByKey.has(link.importKey))
      blockers.push(`reconciliation links ${link.importKey} to more than one player`);
    linkByPlayer.set(link.playerId, link);
    linkByKey.set(link.importKey, link);
    if (!manifestKeys.has(link.importKey))
      blockers.push(
        `reconciliation links ${link.playerId} to ${link.importKey}, which is not in the manifest`,
      );
    if (!player) {
      blockers.push(`reconciliation links unknown player id ${link.playerId}`);
      continue;
    }
    if (player.importKey && player.importKey !== link.importKey)
      blockers.push(
        `player ${link.playerId} already has import key ${player.importKey}; cannot relink to ${link.importKey}`,
      );
    const keyed = playerByKey.get(link.importKey);
    if (keyed && keyed.id !== link.playerId)
      blockers.push(
        `${link.importKey} already belongs to player ${keyed.id}; cannot link ${link.playerId}`,
      );
    if (player.status === "ARCHIVED")
      blockers.push(
        `player ${link.playerId} is archived — reactivation is a separate, explicit operator decision`,
      );
  }
  const archiveByPlayer = new Map<string, ReconciliationFile["archive"][number]>();
  for (const entry of reconciliation.archive) {
    const player = playerById.get(entry.playerId);
    if (archiveByPlayer.has(entry.playerId))
      blockers.push(`reconciliation archives player ${entry.playerId} more than once`);
    archiveByPlayer.set(entry.playerId, entry);
    if (!player) {
      blockers.push(`reconciliation archives unknown player id ${entry.playerId}`);
      continue;
    }
    if (linkByPlayer.has(entry.playerId))
      blockers.push(`player ${entry.playerId} is both linked and archived`);
    if (player.importKey && manifestKeys.has(player.importKey))
      blockers.push(
        `player ${entry.playerId} is manifest player ${player.importKey}; it cannot be archived as a demo record`,
      );
    if (membershipByPlayer.has(entry.playerId) || player.otherSeasonMemberships > 0) {
      blockers.push(
        `player ${entry.playerId} has roster memberships (dependent data); review manually before archiving`,
      );
    }
  }

  // --- Legacy inventory: every pre-existing row without an import key. ---
  const legacyInventory: LegacyRecord[] = state.players
    .filter((p) => p.importKey === null)
    .map((p) => {
      const candidates = manifest.players
        .filter((m) => nameSimilarity(p.fullName, m.fullName).similar)
        .map((m) => ({ importKey: m.importKey, fullName: m.fullName }));
      const evidence: string[] = [];
      const link = linkByPlayer.get(p.id);
      const archive = archiveByPlayer.get(p.id);
      if (link) evidence.push(`operator link → ${link.importKey}: ${link.evidence}`);
      if (archive) evidence.push(`operator archive: ${archive.reason}`);
      if (looksLikeLegacyGeneratedName(p.fullName))
        evidence.push(
          "name matches the old seed's generated-name pattern (evidence only, never sufficient alone)",
        );
      if (candidates.length > 0)
        evidence.push(
          `name resembles ${candidates.map((c) => `${c.fullName} (${c.importKey})`).join(", ")}`,
        );
      const classification: LegacyClassification = link
        ? "EXPLICIT_REAL"
        : archive
          ? "VERIFIED_DEMO"
          : candidates.length > 0
            ? "POTENTIAL_MATCH"
            : "UNKNOWN";
      return {
        playerId: p.id,
        fullName: p.fullName,
        status: p.status,
        legacyTeam: p.legacyTeamId ? (abbrByTeamId.get(p.legacyTeamId) ?? p.legacyTeamId) : null,
        legacyJerseyNumber: p.legacyJerseyNumber,
        legacyPosition: p.legacyPosition,
        classification,
        candidates,
        dependents: {
          otherSeasonMemberships: p.otherSeasonMemberships,
          hasPortrait: p.hasPortrait,
          hasBiography: p.hasBiography,
        },
        evidence,
      };
    });

  if (!alreadyApplied) {
    const unclassified = legacyInventory.filter(
      (r) =>
        r.status === "ACTIVE" &&
        (r.classification === "UNKNOWN" || r.classification === "POTENTIAL_MATCH"),
    );
    if (unclassified.length > 0) {
      blockers.push(
        `${unclassified.length} active pre-existing player record(s) are not covered by the reconciliation file ` +
          `(${unclassified.filter((r) => r.classification === "POTENTIAL_MATCH").length} potential matches, ` +
          `${unclassified.filter((r) => r.classification === "UNKNOWN").length} unknown). Each must be explicitly linked or archived — see the legacy inventory.`,
      );
    }
  }

  // --- Keyed records outside the manifest. ---
  const unexpectedRecords: string[] = [];
  for (const p of state.players) {
    if (!p.importKey || manifestKeys.has(p.importKey)) continue;
    const m = membershipByPlayer.get(p.id);
    if (m)
      blockers.push(
        `player ${p.importKey} (${p.id}) has a ${manifest.season} membership but is not in manifest ${manifest.version}`,
      );
    else
      unexpectedRecords.push(
        `player ${p.importKey} (${p.id}, ${p.status}) is not in this manifest and has no ${manifest.season} membership — left untouched`,
      );
  }
  for (const m of state.memberships) {
    const p = playerById.get(m.playerId);
    if (p && !p.importKey && !linkByPlayer.has(p.id))
      blockers.push(`membership ${m.id} belongs to unkeyed player ${p.id}`);
  }
  for (const mp of alreadyApplied ? [] : manifest.players) {
    const existing = playerByKey.get(mp.importKey);
    if (existing?.status === "ARCHIVED")
      blockers.push(
        `${mp.importKey} (${existing.id}) is archived; an old or reissued manifest never reactivates a player automatically`,
      );
  }

  // --- Player rows: create / link / update. ---
  const createPlayers: ImportPlan["createPlayers"] = [];
  const linkPlayers: ImportPlan["linkPlayers"] = [];
  const updatePlayers: ImportPlan["updatePlayers"] = [];
  for (const mp of effectivePlayers) {
    const existing = playerByKey.get(mp.importKey);
    const link = linkByKey.get(mp.importKey);
    if (existing) {
      if (alreadyApplied) continue;
      const data: { fullName?: string; shoots?: HandednessValue } = {};
      const changes: FieldChange[] = [];
      if (existing.fullName !== mp.fullName) {
        data.fullName = mp.fullName;
        changes.push({ field: "fullName", from: existing.fullName, to: mp.fullName });
      }
      if (mp.shoots !== null && existing.shoots !== mp.shoots) {
        data.shoots = mp.shoots;
        changes.push({ field: "shoots", from: existing.shoots, to: mp.shoots });
      }
      if (changes.length > 0)
        updatePlayers.push({ playerId: existing.id, importKey: mp.importKey, data, changes });
    } else if (link) {
      const row = playerById.get(link.playerId);
      linkPlayers.push({
        playerId: link.playerId,
        importKey: mp.importKey,
        fromName: row?.fullName ?? "?",
        toName: mp.fullName,
        shoots: mp.shoots,
        evidence: link.evidence,
      });
    } else {
      createPlayers.push({ importKey: mp.importKey, fullName: mp.fullName, shoots: mp.shoots });
    }
  }

  // --- Memberships + numbers, per team. ---
  const createMemberships: PlannedMembership[] = [];
  const updateMemberships: PlannedMembership[] = [];
  const numberAllocations: ImportPlan["numberAllocations"] = [];
  const numberConflicts: string[] = [];

  // Every player id this plan positions; any other membership holding a number in a team keeps
  // occupying it (the database unique index counts every membership), so it is reserved.
  const plannedPlayerIds = new Set(
    effectivePlayers.flatMap((mp) => {
      const id = playerByKey.get(mp.importKey)?.id ?? linkByKey.get(mp.importKey)?.playerId;
      return id ? [id] : [];
    }),
  );
  if (!alreadyApplied) {
    for (const abbr of manifest.teams) {
      const teamId = teamIdByAbbr.get(abbr);
      if (!teamId) continue;
      const teamPlayers = effectivePlayers.filter((p) => p.team === abbr);
      const reserved = new Map<number, string>();
      for (const m of state.memberships) {
        if (m.teamId !== teamId || m.jerseyNumber === null || plannedPlayerIds.has(m.playerId))
          continue;
        const holder = playerById.get(m.playerId);
        reserved.set(
          m.jerseyNumber,
          `membership ${m.id} (${holder?.importKey ?? `unkeyed player ${m.playerId}`}${holder?.status === "ARCHIVED" ? ", archived" : ""})`,
        );
      }
      const requests: NumberRequest[] = teamPlayers.map((mp) => {
        const playerId = playerByKey.get(mp.importKey)?.id ?? linkByKey.get(mp.importKey)?.playerId;
        const current = playerId ? membershipByPlayer.get(playerId) : undefined;
        // A number only carries over within the same team: a confirmed number is team-specific.
        const held =
          current &&
          current.teamId === teamId &&
          current.jerseyNumber !== null &&
          current.jerseyNumberStatus !== null
            ? { number: current.jerseyNumber, status: current.jerseyNumberStatus }
            : null;
        return { key: mp.importKey, current: held, asserted: mp.jersey };
      });
      const { resolutions, conflicts } = resolveTeamNumbers(abbr, requests, reserved);
      numberConflicts.push(...conflicts);
      const byKey = new Map(resolutions.map((r) => [r.key, r]));

      for (const mp of teamPlayers) {
        const resolution = byKey.get(mp.importKey);
        if (!resolution) continue;
        if (resolution.source !== "KEPT") {
          numberAllocations.push({
            importKey: mp.importKey,
            team: abbr,
            number: resolution.number,
            source: resolution.source,
            reason: resolution.reason,
          });
        }
        const playerId = playerByKey.get(mp.importKey)?.id ?? linkByKey.get(mp.importKey)?.playerId;
        const current = playerId ? membershipByPlayer.get(playerId) : undefined;
        const planned: PlannedMembership = {
          importKey: mp.importKey,
          team: abbr,
          existingId: current?.id ?? null,
          teamId,
          jerseyNumber: resolution.number,
          jerseyNumberStatus: resolution.status,
          numberSource: resolution.source,
          position: mp.position ?? current?.position ?? null,
          line: mp.line,
          rosterStatus: mp.rosterStatus,
          changes: [],
        };
        if (!current) {
          createMemberships.push(planned);
          continue;
        }
        const diff = (field: string, from: string | number | null, to: string | number | null) => {
          if (from !== to) planned.changes.push({ field, from, to });
        };
        diff("team", abbrByTeamId.get(current.teamId) ?? current.teamId, abbr);
        diff("jerseyNumber", current.jerseyNumber, planned.jerseyNumber);
        diff("jerseyNumberStatus", current.jerseyNumberStatus, planned.jerseyNumberStatus);
        diff("position", current.position, planned.position);
        diff("line", current.line, planned.line);
        diff("rosterStatus", current.rosterStatus, planned.rosterStatus);
        if (planned.changes.length > 0) updateMemberships.push(planned);
      }
    }
  }
  blockers.push(...numberConflicts.map((c) => `number conflict: ${c}`));

  const archivePlayers = alreadyApplied
    ? []
    : reconciliation.archive.flatMap((a) => {
        const p = playerById.get(a.playerId);
        return p && p.status === "ACTIVE"
          ? [{ playerId: a.playerId, fullName: p.fullName, reason: a.reason }]
          : [];
      });
  for (const a of reconciliation.archive) {
    if (playerById.get(a.playerId)?.status === "ARCHIVED")
      warnings.push(`player ${a.playerId} is already archived — no change`);
  }

  const existingCounts: ImportPlan["existingCounts"] = {};
  for (const t of state.teams) {
    existingCounts[t.abbreviation] = {
      memberships: state.memberships.filter((m) => m.teamId === t.id).length,
      legacyActivePlayers: state.players.filter(
        (p) => p.legacyTeamId === t.id && p.status === "ACTIVE" && p.importKey === null,
      ).length,
    };
  }

  const summary = summarizeManifest(manifest);
  const keptConfirmed = [...createMemberships, ...updateMemberships].filter(
    (m) => m.jerseyNumberStatus === "CONFIRMED" && m.numberSource === "KEPT",
  ).length;
  const preserved = [
    "portraitUrl — never written by the importer (media/operator workflow)",
    "birthDate / birthYear / ageDisplayAuthorized — never written by the importer (private metadata workflow)",
    "statistics — no statistics are created or modified",
    "league, season, teams, games, standings, news — read-only for the importer",
    "a held jersey number is kept unless a CONFIRMED number is asserted; a TBD (null) number never clears one",
    "a null position or handedness in the manifest never clears a known value",
    `${keptConfirmed} existing confirmed number(s) kept as-is`,
  ];
  if (summary.unknownPositions > 0)
    warnings.push(
      `${summary.unknownPositions} player(s) have an unconfirmed position — rendered as "position not confirmed", never guessed`,
    );

  const status: ImportPlan["status"] =
    blockers.length > 0 ? "BLOCKED" : alreadyApplied ? "ALREADY_APPLIED" : "READY";
  const planChecksum = shortChecksum(
    sha256({ manifest: mChecksum, reconciliation: rChecksum, state, target: options.target }),
  );

  return {
    status,
    blockers,
    warnings,
    target: { league: state.league.slug, season: state.season.label, seasonId: state.season.id },
    deploymentTarget: options.target,
    datasetVersion: manifest.version,
    attempt,
    effectiveManifest,
    successorChanges,
    manifestChecksum: mChecksum,
    reconciliationChecksum: rChecksum,
    planChecksum,
    existingCounts,
    expectedCounts: manifest.expectations.teams,
    createPlayers,
    linkPlayers,
    updatePlayers,
    archivePlayers,
    createMemberships,
    updateMemberships,
    numberAllocations,
    numberConflicts,
    legacyInventory,
    unexpectedRecords,
    preserved,
  };
}
