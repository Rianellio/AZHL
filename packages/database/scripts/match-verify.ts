/**
 * Verify published match data and standings for a season. Read-only; exit 0 = consistent.
 *
 *   pnpm --filter @azhl/database match:verify --target <name> [--league azhl --season 2026-27]
 *     [--expected src/matches/data/expected/2026-27-regular-season.expected.json]
 */
import { parseArgs } from "node:util";
import { resolveSeason, verifyMatchData, type ExpectedResults } from "../src/matches";
import { describeDatabase, readJsonFile, runCli } from "./cli-common";

const { values } = parseArgs({
  options: {
    target: { type: "string" },
    league: { type: "string", default: "azhl" },
    season: { type: "string", default: "2026-27" },
    expected: { type: "string" },
  },
  strict: true,
});

await runCli(async (prisma) => {
  if (!values.target) {
    console.error("Usage: match:verify --target <name> [--league <slug> --season <label>]");
    return 2;
  }
  const seasonId = await prisma.$transaction((tx) =>
    resolveSeason(tx, values.league, values.season),
  );
  const expected = values.expected ? (readJsonFile(values.expected) as ExpectedResults) : undefined;
  const result = await verifyMatchData(prisma, {
    target: values.target,
    seasonId,
    ...(expected ? { expected } : {}),
  });
  console.log(
    `Match data ${values.league} / ${values.season} on ${describeDatabase()} (target ${values.target})`,
  );
  for (const note of result.notes) console.log(`  note: ${note}`);
  for (const problem of result.problems) console.log(`  ✗ ${problem}`);
  console.log(
    result.problems.length === 0
      ? `OK — ${result.published} published protocol(s) match their games; standings match the FINAL regular-season games.`
      : `FAILED — ${result.problems.length} problem(s).`,
  );
  return result.problems.length === 0 ? 0 : 1;
});
