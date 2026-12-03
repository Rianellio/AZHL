/**
 * Reconcile existing fixtures with the league's confirmed calendar. Dry-run by default.
 *
 *   pnpm --filter @azhl/database calendar:reconcile <calendar.json> --target <name>
 *   pnpm --filter @azhl/database calendar:reconcile <calendar.json> --target <name> --apply --plan <checksum>
 *
 * Nothing is deleted: VOID / UNCONFIRM hide a fixture, CONFIRM sets its confirmed start time.
 */
import { parseArgs } from "node:util";
import { applyCalendarReconcile, parseCalendarFile, planCalendarReconcile } from "../src/matches";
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
    console.error(
      "Usage: calendar:reconcile <calendar.json> --target <name> [--apply --plan <checksum>]",
    );
    return 2;
  }
  if (values.apply !== (values.plan !== undefined)) {
    console.error("--apply and --plan <checksum> go together.");
    return 2;
  }
  const calendar = parseCalendarFile(readJsonFile(file));
  const plan = values.apply
    ? await applyCalendarReconcile(prisma, calendar, {
        target: values.target,
        planChecksum: values.plan!,
      })
    : await prisma.$transaction((tx) =>
        planCalendarReconcile(tx, calendar, { target: values.target! }),
      );
  console.log(`Calendar ${calendar.version} → ${describeDatabase()} (target ${values.target})`);
  for (const b of plan.blockers) console.log(`  ✗ ${b}`);
  for (const c of plan.changes) console.log(`  ${c.action.padEnd(9)} ${c.label}`);
  for (const u of plan.unmentioned) console.log(`  untouched ${u}`);
  console.log(`${values.apply ? "RESULT" : "STATUS"}: ${plan.status}`);
  console.log(`PLAN CHECKSUM: ${plan.planChecksum}`);
  if (!values.apply && plan.status === "READY")
    console.log(`\nDRY-RUN — nothing written. Re-run with --apply --plan ${plan.planChecksum}`);
  return plan.status === "BLOCKED" ? 1 : 0;
});
