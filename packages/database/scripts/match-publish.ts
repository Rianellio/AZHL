/**
 * Publish (or withdraw) an imported protocol revision. Dry-run by default.
 *
 *   pnpm --filter @azhl/database match:publish <protocol.json> --target <name>
 *   pnpm --filter @azhl/database match:publish <protocol.json> --target <name> --apply --plan <checksum>
 *   pnpm --filter @azhl/database match:publish <protocol.json> --target <name> --withdraw --reason "<why>" [--apply --plan <checksum>]
 *
 * Publishing sets the game FINAL with the protocol's result, supersedes the previously published
 * revision and recomputes standings in one transaction.
 */
import { parseArgs } from "node:util";
import { applyProtocolPublication, parseProtocol, planProtocolPublication } from "../src/matches";
import { describeDatabase, readJsonFile, runCli } from "./cli-common";

const { values, positionals } = parseArgs({
  options: {
    target: { type: "string" },
    apply: { type: "boolean", default: false },
    plan: { type: "string" },
    withdraw: { type: "boolean", default: false },
    reason: { type: "string" },
  },
  allowPositionals: true,
  strict: true,
});

await runCli(async (prisma) => {
  const file = positionals[0];
  if (!file || positionals.length > 1 || !values.target) {
    console.error(
      'Usage: match:publish <protocol.json> --target <name> [--withdraw --reason "<why>"] [--apply --plan <checksum>]',
    );
    return 2;
  }
  if (values.apply !== (values.plan !== undefined)) {
    console.error("--apply and --plan <checksum> go together.");
    return 2;
  }
  const protocol = parseProtocol(readJsonFile(file));
  const action = values.withdraw ? "withdraw" : "publish";
  const options = { target: values.target, action, reason: values.reason } as const;
  const plan = values.apply
    ? await applyProtocolPublication(prisma, protocol, { ...options, planChecksum: values.plan! })
    : await prisma.$transaction((tx) => planProtocolPublication(tx, protocol, options));

  console.log(
    `${action === "publish" ? "Publish" : "Withdraw"} protocol ${protocol.version} → ${describeDatabase()} (target ${values.target})`,
  );
  for (const b of plan.blockers) console.log(`  ✗ ${b}`);
  if (plan.revision !== null) console.log(`  revision ${plan.revision} of game ${plan.gameId}`);
  if (plan.supersedes !== null) console.log(`  supersedes published revision ${plan.supersedes}`);
  console.log(`${values.apply ? "RESULT" : "STATUS"}: ${plan.status}`);
  console.log(`PLAN CHECKSUM: ${plan.planChecksum}`);
  if (!values.apply && plan.status === "READY")
    console.log(`\nDRY-RUN — nothing written. Re-run with --apply --plan ${plan.planChecksum}`);
  return plan.status === "BLOCKED" ? 1 : 0;
});
