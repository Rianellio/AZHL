/**
 * Roster-only recovery — the default response to a failed or wrong roster publication. Never a
 * whole-database restore (that would discard every later game, schedule and news write).
 * Dry-run by default; the season must be in maintenance to apply.
 *
 *   pnpm --filter @azhl/database roster:recover --target <name> --operation <sequence|id>
 *   pnpm --filter @azhl/database roster:recover --target <name> --operation <sequence|id> --apply --plan <checksum> --reason "<why>"
 *
 *   # Identity repair: detach an import key from an identity with no roster history
 *   pnpm --filter @azhl/database roster:recover --target <name> --detach-identity <playerId>
 *   pnpm --filter @azhl/database roster:recover --target <name> --detach-identity <playerId> --apply --plan <checksum> --reason "<why>"
 *
 * See docs/runbooks/azhl-001-roster-rollout.md §11.
 */
import { parseArgs } from "node:util";
import {
  ROSTER_2026_27_DRAFT_V1,
  applyRecovery,
  detachIdentity,
  loadRosterState,
  planIdentityDetach,
  planRecovery,
} from "../src/roster";
import { describeDatabase, exclusiveMode, runCli } from "./cli-common";

const { values } = parseArgs({
  options: {
    target: { type: "string" },
    operation: { type: "string" },
    "detach-identity": { type: "string" },
    apply: { type: "boolean", default: false },
    plan: { type: "string" },
    reason: { type: "string" },
  },
  strict: true,
});

await runCli(async (prisma) => {
  const mode = exclusiveMode(
    {
      operation: values.operation !== undefined,
      "detach-identity": values["detach-identity"] !== undefined,
    },
    "none",
  );
  if (mode === null) return 2;
  if (mode === "none" || !values.target) {
    console.error(
      "Usage: roster:recover --target <name> (--operation <sequence|id> | --detach-identity <playerId>) [--apply --plan <checksum> --reason <text>]",
    );
    return 2;
  }
  if (values.apply && (!values.plan || !values.reason?.trim())) {
    console.error("--apply requires --plan <checksum> from the reviewed dry-run and a --reason.");
    return 2;
  }
  if (!values.apply && values.plan !== undefined) {
    console.error("--plan is only valid with --apply.");
    return 2;
  }
  const target = values.target;
  const database = describeDatabase();

  if (mode === "operation") {
    if (!values.apply) {
      const plan = await planRecovery(prisma, { operation: values.operation!, target });
      console.log(
        `Recovery of operation #${plan.operation.sequence} (${plan.operation.kind} ${plan.operation.version}, attempt ${plan.operation.attempt}) on ${database} (target ${target}): ${plan.status}`,
      );
      for (const b of plan.blockers) console.log(`  ✗ ${b}`);
      for (const p of plan.restorePlayers)
        console.log(
          `  ~ player ${p.id}: restore ${p.fields.join(", ")}${p.identityRepair ? "  (audited identity repair)" : ""}`,
        );
      for (const id of plan.retainedCreatedPlayers)
        console.log(
          `  = player ${id}: created by the operation — retained (identities are never deleted), memberships removed`,
        );
      console.log(
        `  memberships: ${plan.deleteMemberships.length} removed, ${plan.restoreMemberships.length} restored, ${plan.recreateMemberships.length} recreated`,
      );
      console.log(
        "  untouched: games, schedules, standings, news, seasons, teams, biography fields",
      );
      console.log(`PLAN CHECKSUM: ${plan.planChecksum}`);
      if (plan.status === "READY")
        console.log(
          `\nDRY-RUN — nothing written. Apply with: roster:recover --target ${target} --operation ${plan.operation.sequence} --apply --plan ${plan.planChecksum} --reason "<why>"`,
        );
      return plan.status === "BLOCKED" ? 1 : 0;
    }
    const result = await applyRecovery(prisma, {
      operation: values.operation!,
      target,
      planChecksum: values.plan!,
      reason: values.reason!,
    });
    console.log(
      `Reverted operation #${result.operation.sequence} atomically (recovery operation ${result.recoveryOperationId}). ` +
        "Verify with roster:import --verify, then re-apply a corrected plan or publish.",
    );
    return 0;
  }

  const state = await loadRosterState(prisma, ROSTER_2026_27_DRAFT_V1);
  const options = { playerId: values["detach-identity"]!, seasonId: state.season.id, target };
  if (!values.apply) {
    const plan = await planIdentityDetach(prisma, options);
    console.log(
      `Identity repair on ${database} (target ${target}): detach ${plan.importKey ?? "∅"} from player ${plan.playerId}: ${plan.status}`,
    );
    for (const b of plan.blockers) console.log(`  ✗ ${b}`);
    console.log(`PLAN CHECKSUM: ${plan.planChecksum}`);
    return plan.status === "BLOCKED" ? 1 : 0;
  }
  const result = await detachIdentity(prisma, {
    ...options,
    planChecksum: values.plan!,
    reason: values.reason!,
  });
  console.log(
    `Detached ${result.importKey} from player ${result.playerId} (operation ${result.operationId}); the row and its id are kept.`,
  );
  return 0;
});
