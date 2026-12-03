/**
 * Import a match protocol as a DRAFT revision of its game. Dry-run by default.
 *
 *   pnpm --filter @azhl/database match:import <protocol.json> --target <name>
 *   pnpm --filter @azhl/database match:import <protocol.json> --target <name> --apply --plan <checksum>
 *
 * Nothing is public until match:publish. Re-importing the same content is a no-op.
 */
import { parseArgs } from "node:util";
import { applyProtocolImport, parseProtocol, planProtocolImport } from "../src/matches";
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
      "Usage: match:import <protocol.json> --target <name> [--apply --plan <checksum>]",
    );
    return 2;
  }
  if (values.plan !== undefined && !values.apply) {
    console.error("--plan is only valid with --apply.");
    return 2;
  }
  const protocol = parseProtocol(readJsonFile(file));
  if (values.apply && !values.plan) {
    console.error("--apply requires --plan <checksum> from a reviewed dry-run.");
    return 2;
  }
  const plan = values.apply
    ? await applyProtocolImport(prisma, protocol, {
        target: values.target,
        planChecksum: values.plan!,
      })
    : await prisma.$transaction((tx) =>
        planProtocolImport(tx, protocol, { target: values.target! }),
      );

  const g = protocol.game;
  console.log(
    `Protocol ${protocol.version} → ${describeDatabase()} (target ${values.target}): ${g.stage} ${g.home}–${g.away} ${g.start}`,
  );
  console.log(
    `  result ${protocol.result.home}–${protocol.result.away} ${protocol.result.decidedBy}; ` +
      `${plan.summary.goals} goals, ${plan.summary.assists} assists, ${plan.summary.penalties} penalties (${plan.summary.penaltyMinutes} PIM), ` +
      `${plan.summary.participants > 0 ? `${plan.summary.participants} verified participants` : "no verified lineup"}`,
  );
  for (const b of plan.blockers) console.log(`  ✗ ${b}`);
  for (const h of plan.historicalReferences)
    console.log(`  historical (as recorded earlier): ${h}`);
  for (const n of plan.newReferences)
    console.log(`  REVIEW new identity in a correction (today's roster): ${n}`);
  if (plan.status === "READY")
    console.log(`  → new DRAFT revision ${plan.revision} of game ${plan.gameId}`);
  console.log(`${values.apply ? "RESULT" : "STATUS"}: ${plan.status}`);
  console.log(`PLAN CHECKSUM: ${plan.planChecksum}`);
  if (!values.apply && plan.status === "READY")
    console.log(
      `\nDRY-RUN — nothing written. Apply with: match:import <same file> --target ${values.target} --apply --plan ${plan.planChecksum}`,
    );
  return plan.status === "BLOCKED" ? 1 : 0;
});
