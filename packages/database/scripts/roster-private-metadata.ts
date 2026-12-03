/**
 * Import verified private biography metadata from a file OUTSIDE the repository. Dry-run by
 * default. Output lists import keys and field names only — never values, and errors never
 * quote the file (see cli-common's allowlisted diagnostics).
 *
 *   pnpm --filter @azhl/database roster:private-metadata <path-outside-repo.json> --target <name> [--apply]
 *
 * File format: { "version": "2026-27-private-001", "league": "azhl", "season": "2026-27",
 *   "players": [{ "importKey": "azhl-p0000", "birthDate": "YYYY-MM-DD", "ageDisplayAuthorized": false }] }
 * Per field: omitted = unchanged, null = cleared. Every player must be on the named season's
 * roster. Public age display is disabled for this release regardless of ageDisplayAuthorized.
 */
import { parseArgs } from "node:util";
import {
  applyPrivateMetadata,
  assertOutsideRepository,
  parsePrivateMetadata,
  planPrivateMetadata,
} from "../src/roster";
import { REPOSITORY_ROOT, describeDatabase, readJsonFile, runCli } from "./cli-common";

const { values, positionals } = parseArgs({
  options: { target: { type: "string" }, apply: { type: "boolean", default: false } },
  allowPositionals: true,
  strict: true,
});

await runCli(async (prisma) => {
  const file = positionals[0];
  if (!file || positionals.length > 1 || !values.target) {
    console.error(
      "Usage: roster:private-metadata <path-outside-repo.json> --target <name> [--apply]",
    );
    return 2;
  }
  assertOutsideRepository(file, REPOSITORY_ROOT);
  const metadata = parsePrivateMetadata(readJsonFile(file));
  const plan = values.apply
    ? await applyPrivateMetadata(prisma, metadata, { target: values.target })
    : await planPrivateMetadata(prisma, metadata, { target: values.target });

  console.log(
    `Private metadata ${metadata.version} → ${describeDatabase()} (target ${values.target}): ${values.apply ? "APPLIED" : `DRY-RUN (${plan.status})`}`,
  );
  for (const b of plan.blockers) console.log(`  ✗ ${b}`);
  for (const c of plan.changes) console.log(`  ${c.importKey}: ${c.fields.join(", ")}`);
  if (!values.apply && plan.status === "READY")
    console.log("\nNothing written. Re-run with --apply to write these fields.");
  return plan.status === "BLOCKED" ? 1 : 0;
});
