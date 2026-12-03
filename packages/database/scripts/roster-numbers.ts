/**
 * Confirm official jersey numbers. Dry-run by default.
 *
 *   pnpm --filter @azhl/database roster:numbers <batch.json> --target <name>
 *   pnpm --filter @azhl/database roster:numbers <batch.json> --target <name> --apply --plan <checksum>
 *
 * Batch format: { "version": "2026-27-numbers-001", "league": "azhl", "season": "2026-27",
 *                 "updates": [{ "importKey": "azhl-p0001", "number": 10 }] }
 */
import { parseArgs } from "node:util";
import { applyJerseyUpdate, parseJerseyUpdateBatch, planJerseyUpdate } from "../src/roster";
import { describeDatabase, readJsonFile, runCli } from "./cli-common";

const { values, positionals } = parseArgs({
  options: {
    target: { type: "string" },
    apply: { type: "boolean", default: false },
    plan: { type: "string" },
  },
  allowPositionals: true,
  strict: true,
});

await runCli(async (prisma) => {
  const file = positionals[0];
  if (!file || positionals.length > 1 || !values.target) {
    console.error("Usage: roster:numbers <batch.json> --target <name> [--apply --plan <checksum>]");
    return 2;
  }
  if (values.plan !== undefined && !values.apply) {
    console.error("--plan is only valid with --apply.");
    return 2;
  }
  const batch = parseJerseyUpdateBatch(readJsonFile(file));
  const database = describeDatabase();

  if (!values.apply) {
    const plan = await planJerseyUpdate(prisma, batch, { target: values.target });
    console.log(
      `Jersey update ${batch.version} → ${database} (target ${values.target}, ${batch.league} / ${batch.season}): ${plan.status}`,
    );
    for (const b of plan.blockers) console.log(`  ✗ ${b}`);
    for (const c of plan.changes) {
      console.log(
        `  ${c.team} ${c.importKey} ${c.fullName}: #${c.from.number ?? "—"} ${c.from.status ?? ""} → #${c.to.number} ${c.to.status}` +
          `${c.kind === "displaced" ? `  (DISPLACED: ${c.reason})` : ""}`,
      );
    }
    console.log(`PLAN CHECKSUM: ${plan.planChecksum}`);
    if (plan.status === "READY")
      console.log(
        `\nDRY-RUN — nothing written. Apply with: roster:numbers <same file> --target ${values.target} --apply --plan ${plan.planChecksum}`,
      );
    return plan.status === "BLOCKED" ? 1 : 0;
  }
  if (!values.plan) {
    console.error("--apply requires --plan <checksum> from a reviewed dry-run.");
    return 2;
  }
  const plan = await applyJerseyUpdate(prisma, batch, {
    target: values.target,
    planChecksum: values.plan,
  });
  console.log(
    plan.status === "ALREADY_APPLIED"
      ? `${batch.version} already applied — nothing to do.`
      : `Applied ${plan.changes.length} number change(s) atomically. Public pages read the roster live, so they show it on the next request.`,
  );
  return 0;
});
