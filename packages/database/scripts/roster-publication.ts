/**
 * Roster publication state of a season (default: the roster manifest's league/season).
 *
 *   pnpm --filter @azhl/database roster:publication --target <name>                                  # show
 *   pnpm --filter @azhl/database roster:publication --target <name> maintenance --reason "<why>"
 *   pnpm --filter @azhl/database roster:publication --target <name> publish --reason "<why>"
 *
 * `maintenance` switches every public player surface to its "rosters are being updated" state
 * on the next request. `publish` first verifies the roster field by field against the latest
 * approved operation and refuses on any drift or an empty roster.
 */
import { parseArgs } from "node:util";
import {
  ROSTER_2026_27_DRAFT_V1,
  assertDeploymentTarget,
  loadRosterState,
  readPublicationState,
  setPublicationState,
} from "../src/roster";
import { describeDatabase, runCli } from "./cli-common";

const { values, positionals } = parseArgs({
  options: { target: { type: "string" }, reason: { type: "string" } },
  allowPositionals: true,
  strict: true,
});

await runCli(async (prisma) => {
  const action = positionals[0];
  if (
    !values.target ||
    positionals.length > 1 ||
    (action && !["maintenance", "publish"].includes(action))
  ) {
    console.error(
      "Usage: roster:publication --target <name> [maintenance|publish --reason <text>]",
    );
    return 2;
  }
  const state = await loadRosterState(prisma, ROSTER_2026_27_DRAFT_V1);
  const label = `${ROSTER_2026_27_DRAFT_V1.league} / ${ROSTER_2026_27_DRAFT_V1.season} on ${describeDatabase()}`;
  if (!action) {
    await assertDeploymentTarget(prisma, values.target);
    console.log(`${label}: ${await readPublicationState(prisma, state.season.id)}`);
    return 0;
  }
  if (!values.reason?.trim()) {
    console.error("--reason is required when changing publication state.");
    return 2;
  }
  const result = await setPublicationState(prisma, {
    seasonId: state.season.id,
    target: values.target,
    state: action === "publish" ? "PUBLISHED" : "MAINTENANCE",
    reason: values.reason,
  });
  console.log(
    result.state === "PUBLISHED"
      ? `${label}: PUBLISHED (verified against approved operation #${result.verifiedSequence}).`
      : `${label}: MAINTENANCE — public player surfaces show the maintenance state.`,
  );
  return 0;
});
