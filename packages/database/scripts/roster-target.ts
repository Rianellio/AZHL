/**
 * Deployment-target identity of the database in DATABASE_URL.
 *
 *   pnpm --filter @azhl/database roster:target                                   # show
 *   pnpm --filter @azhl/database roster:target --set <name> --current none       # first stamp
 *   pnpm --filter @azhl/database roster:target --set <name> --current <old name> # re-stamp a restored clone
 *
 * `--current` must state the identity being replaced, so stamping is always deliberate. The
 * identity binds reviewed plans to one deployment; it is not an access control.
 */
import { parseArgs } from "node:util";
import { readDeploymentTarget, setDeploymentTarget } from "../src/roster";
import { describeDatabase, runCli } from "./cli-common";

const { values } = parseArgs({
  options: { set: { type: "string" }, current: { type: "string" } },
  strict: true,
});

await runCli(async (prisma) => {
  const database = describeDatabase();
  if (values.set === undefined) {
    if (values.current !== undefined) {
      console.error("--current is only valid with --set.");
      return 2;
    }
    const name = await readDeploymentTarget(prisma);
    console.log(`${database}: deployment target ${name === null ? "NOT SET" : `"${name}"`}`);
    return name === null ? 1 : 0;
  }
  if (values.current === undefined) {
    console.error("--set requires --current <name|none> naming the identity being replaced.");
    return 2;
  }
  await setDeploymentTarget(prisma, values.set, values.current === "none" ? null : values.current);
  console.log(`${database}: deployment target is now "${values.set}".`);
  return 0;
});
