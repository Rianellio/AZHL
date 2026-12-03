/**
 * Roster importer CLI. Dry-run by default — writes nothing unless --apply is given, and every
 * apply needs the PLAN CHECKSUM of a reviewed dry-run (there is no unreviewed mode). Every mode
 * names the deployment target it is meant for; it must match the database's identity.
 *
 *   pnpm --filter @azhl/database roster:import --target <name> [--manifest <version>] [--reconciliation <file>] [--json <new file>]
 *   (versions: 2026-27-draft-v1 [default], 2026-27-draft-v2 — apply them in order)
 *   pnpm --filter @azhl/database roster:import --target <name> --apply --plan <checksum> [--reconciliation <file>]
 *   pnpm --filter @azhl/database roster:import --target <name> --verify
 *   pnpm --filter @azhl/database roster:import --target <name> --write-reconciliation-template <new file>
 *
 *   # A database imported before approved states were recorded (runbook §13):
 *   pnpm --filter @azhl/database roster:import --target <name> --adopt
 *   pnpm --filter @azhl/database roster:import --target <name> --adopt --apply --plan <checksum> --reason "<why>"
 *
 * Reconciliation files, templates and --json reports carry production ids and names: they must
 * live outside the repository worktree (enforced). See docs/runbooks/azhl-001-roster-rollout.md.
 */
import { parseArgs } from "node:util";
import {
  EMPTY_RECONCILIATION,
  ROSTER_2026_27_DRAFT_V1,
  ROSTER_2026_27_DRAFT_V2,
  applyRosterAdoption,
  applyRosterImport,
  assertDeploymentTarget,
  assertOutsideRepository,
  formatImportPlan,
  loadRosterState,
  parseManifest,
  parseReconciliation,
  planRosterAdoption,
  planRosterImport,
  prepareOutsideRepositoryOutput,
  verifyApprovedState,
  writeOutsideRepository,
  type RosterManifest,
} from "../src/roster";
import {
  REPOSITORY_ROOT,
  describeDatabase,
  exclusiveMode,
  readJsonFile,
  runCli,
} from "./cli-common";

// Every version stays importable: a fresh database applies them in order (v1, then each
// successor). Re-running the latest applied version is a no-op; a superseded one is refused. The
// default stays the first version so that ordered bootstrap (and its historical tests) never
// change meaning.
const MANIFESTS: Record<string, RosterManifest> = {
  [ROSTER_2026_27_DRAFT_V1.version]: ROSTER_2026_27_DRAFT_V1,
  [ROSTER_2026_27_DRAFT_V2.version]: ROSTER_2026_27_DRAFT_V2,
};

const { values } = parseArgs({
  options: {
    target: { type: "string" },
    manifest: { type: "string", default: ROSTER_2026_27_DRAFT_V1.version },
    reconciliation: { type: "string" },
    apply: { type: "boolean", default: false },
    plan: { type: "string" },
    verify: { type: "boolean", default: false },
    json: { type: "string" },
    "write-reconciliation-template": { type: "string" },
    adopt: { type: "boolean", default: false },
    reason: { type: "string" },
  },
  strict: true,
});

await runCli(async (prisma) => {
  const mode = exclusiveMode(
    {
      apply: values.apply && !values.adopt,
      adopt: values.adopt,
      verify: values.verify,
      "write-reconciliation-template": values["write-reconciliation-template"] !== undefined,
    },
    "dry-run",
  );
  if (mode === null) return 2;
  if (!values.target) {
    console.error("--target <deployment-target> is required (see roster:target and the runbook).");
    return 2;
  }
  if (values.plan !== undefined && !values.apply) {
    console.error("--plan is only valid with --apply.");
    return 2;
  }
  if (values.reason !== undefined && mode !== "adopt") {
    console.error("--reason is only valid with --adopt.");
    return 2;
  }
  if (mode === "adopt" && (values.json !== undefined || values.reconciliation !== undefined)) {
    console.error("--adopt takes neither --json nor --reconciliation.");
    return 2;
  }
  if (mode === "adopt" && values.apply && (!values.plan || !values.reason?.trim())) {
    console.error(
      "--adopt --apply requires --plan <checksum> from the reviewed dry-run and a --reason.",
    );
    return 2;
  }
  if (values.json !== undefined && mode !== "dry-run") {
    console.error("--json is only valid for a dry-run.");
    return 2;
  }
  if (mode === "apply" && !values.plan) {
    console.error("--apply requires --plan <checksum> from a reviewed dry-run.");
    return 2;
  }
  const source = MANIFESTS[values.manifest];
  if (!source) {
    console.error(`Unknown manifest. Known: ${Object.keys(MANIFESTS).join(", ")}`);
    return 2;
  }
  const target = values.target;
  // Round-trip through JSON and the strict parser: the typed manifest gets the same boundary
  // checks a hand-written JSON manifest would.
  const manifest = parseManifest(JSON.parse(JSON.stringify(source)));
  if (values.reconciliation) assertOutsideRepository(values.reconciliation, REPOSITORY_ROOT);
  // Output destinations are validated before anything is read from the database or printed: a
  // refused report must not have emitted the production inventory it would have contained.
  for (const output of [values.json, values["write-reconciliation-template"]])
    if (output !== undefined) prepareOutsideRepositoryOutput(output, REPOSITORY_ROOT);
  const reconciliation = values.reconciliation
    ? parseReconciliation(readJsonFile(values.reconciliation))
    : EMPTY_RECONCILIATION(manifest);
  const database = describeDatabase();

  if (mode === "verify") {
    await assertDeploymentTarget(prisma, target);
    const state = await loadRosterState(prisma, manifest);
    const result = await verifyApprovedState(prisma, state.season.id);
    console.log(
      `Verifying ${manifest.league} / ${manifest.season} on ${database} (target ${target}) against the approved roster` +
        (result.latestSequence !== null ? ` (operation #${result.latestSequence})` : ""),
    );
    if (result.corrections.length > 0)
      console.log(
        `  approved corrections since the latest manifest import: ${result.corrections.map((c) => `#${c.sequence} ${c.kind} ${c.version}`).join(", ")}`,
      );
    if (result.latestSequence === null) console.log("  ✗ no approved roster operation exists");
    if (result.violations.length === 0 && result.latestSequence !== null)
      console.log(
        `OK — ${result.approvedEntries} memberships match the approved roster field by field.`,
      );
    else for (const v of result.violations) console.log(`  ✗ ${v}`);
    return result.violations.length === 0 && result.latestSequence !== null ? 0 : 1;
  }

  if (mode === "adopt") {
    if (!values.apply) {
      const plan = await planRosterAdoption(prisma, manifest, { target });
      console.log(
        `AZHL roster adoption — ${plan.status} — ${manifest.league} / ${manifest.season} on ${database} (target ${target})`,
      );
      if (plan.predecessor)
        console.log(
          `  recorded import: #${plan.predecessor.sequence} ${plan.predecessor.version} (no recorded approved state)`,
        );
      for (const c of plan.corrections)
        console.log(`  recorded correction: #${c.sequence} ${c.version} (${c.entries} number(s))`);
      for (const b of plan.blockers) console.log(`  ✗ ${b}`);
      if (plan.discrepancies.length > 0)
        console.log(`
== DISCREPANCIES (${plan.discrepancies.length}) — adoption is blocked`);
      for (const d of plan.discrepancies) console.log(`  ✗ ${d}`);
      console.log(
        `
== Facts not asserted by the manifest, adopted as they are (${plan.unasserted.length}) — review each`,
      );
      for (const u of plan.unasserted) console.log(`  ? ${u}`);
      console.log(`
${plan.adoptedState.entries.length} memberships would be adopted unchanged.`);
      console.log(`PLAN CHECKSUM: ${plan.planChecksum}`);
      if (plan.status === "NOT_NEEDED")
        console.log("The season already has a recorded approved state — nothing to adopt.");
      if (plan.status === "READY")
        console.log(
          `\nDRY-RUN — nothing written. After review: roster:import --target ${target} --adopt --apply --plan ${plan.planChecksum} --reason "<why>"`,
        );
      return plan.status === "BLOCKED" ? 1 : 0;
    }
    const result = await applyRosterAdoption(prisma, manifest, {
      target,
      planChecksum: values.plan!,
      reason: values.reason!,
    });
    console.log(
      result.adopted
        ? `Adopted ${result.adoptedState.entries.length} memberships of ${manifest.version} as the approved roster on ${database}; no roster row was changed. Verify, then publish.`
        : `${database} already has a recorded approved roster — nothing to adopt.`,
    );
    return 0;
  }

  if (mode === "write-reconciliation-template") {
    const plan = await planRosterImport(prisma, manifest, reconciliation, { target });
    const template = {
      datasetVersion: manifest.version,
      season: manifest.season,
      link: [],
      archive: [],
      _review: plan.legacyInventory.map((r) => ({
        playerId: r.playerId,
        fullName: r.fullName,
        classification: r.classification,
        candidates: r.candidates,
        evidence: r.evidence,
      })),
    };
    // Production player IDs and names are operational data — never inside the public worktree.
    writeOutsideRepository(
      values["write-reconciliation-template"]!,
      REPOSITORY_ROOT,
      `${JSON.stringify(template, null, 2)}\n`,
    );
    console.log(`Wrote ${plan.legacyInventory.length} legacy record(s) for review.`);
    console.log(
      "Move each into `link` (with evidence) or `archive` (with a reason), then delete `_review` before use.",
    );
    return 0;
  }

  if (mode === "dry-run") {
    const plan = await planRosterImport(prisma, manifest, reconciliation, { target });
    console.log(formatImportPlan(plan, { database }));
    if (values.json)
      writeOutsideRepository(values.json, REPOSITORY_ROOT, `${JSON.stringify(plan, null, 2)}\n`);
    if (plan.status === "READY") {
      console.log("\nDRY-RUN — no changes were written. After review, apply exactly this plan:");
      console.log(
        `  pnpm --filter @azhl/database roster:import --target ${target} --apply --plan ${plan.planChecksum}${values.reconciliation ? " --reconciliation <same file>" : ""}`,
      );
    }
    return plan.status === "BLOCKED" ? 1 : 0;
  }

  const { applied, plan } = await applyRosterImport(prisma, manifest, reconciliation, {
    target,
    planChecksum: values.plan!,
  });
  if (!applied) {
    console.log(`Version ${manifest.version} is already applied to ${database} — nothing to do.`);
    return 0;
  }
  console.log(
    `Applied ${manifest.version} attempt ${plan.attempt} (plan ${plan.planChecksum}) to ${database}: ` +
      `${plan.createPlayers.length} created, ${plan.linkPlayers.length} reconciled, ${plan.updatePlayers.length} updated, ` +
      `${plan.archivePlayers.length} archived players; ${plan.createMemberships.length} memberships created, ` +
      `${plan.updateMemberships.length} updated. Postconditions verified before commit.`,
  );
  console.log(
    "Player surfaces stay in maintenance until you verify and publish (roster:publication publish).",
  );
  return 0;
});
