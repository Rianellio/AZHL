import type { Prisma, PrismaClient } from "@prisma/client";
import { PrerequisiteError } from "./plan";
import { RosterPlanBlockedError } from "./types";

type Db = Prisma.TransactionClient;

/**
 * Deployment-target identity. Every roster command names the deployment it is meant for
 * (`--target azhl-production`) and the database carries its own identity row; they must match,
 * and the name is part of every plan checksum. A clone restored somewhere else is re-stamped
 * as that environment (runbook §2), so a plan reviewed for production can't be applied to it.
 *
 * This is a guard against applying the right plan to the wrong database — not authentication.
 * Who may run roster commands is decided by operator access and database privileges.
 */

export const TARGET_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{1,62}$/;

export async function readDeploymentTarget(db: Db | PrismaClient): Promise<string | null> {
  const row = await db.rosterDeploymentTarget.findUnique({ where: { id: 1 } });
  return row?.name ?? null;
}

/** Throws unless the database's identity is exactly `expected`. */
export async function assertDeploymentTarget(
  db: Db | PrismaClient,
  expected: string,
): Promise<void> {
  if (!TARGET_NAME_PATTERN.test(expected))
    throw new PrerequisiteError("--target must be a deployment-target name like azhl-production");
  const actual = await readDeploymentTarget(db);
  if (actual === null)
    throw new PrerequisiteError(
      "this database has no deployment-target identity — set one with roster:target (runbook §2) before any roster command",
    );
  if (actual !== expected)
    throw new PrerequisiteError(
      `this database identifies as deployment target "${actual}", not "${expected}" — refusing to plan or apply`,
    );
}

/**
 * Sets the identity. `expectCurrent` must name the current identity (null = none), so a
 * re-stamp is always a deliberate statement about which database this is.
 */
export async function setDeploymentTarget(
  prisma: PrismaClient,
  name: string,
  expectCurrent: string | null,
): Promise<void> {
  if (!TARGET_NAME_PATTERN.test(name))
    throw new PrerequisiteError("target name must be lowercase letters, digits and dashes");
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`LOCK TABLE "roster_deployment_target" IN EXCLUSIVE MODE`;
    const current = await readDeploymentTarget(tx);
    if (current !== expectCurrent)
      throw new RosterPlanBlockedError([
        `current deployment target is ${current === null ? "unset" : `"${current}"`}, not ${expectCurrent === null ? "unset" : `"${expectCurrent}"`}`,
      ]);
    await tx.rosterDeploymentTarget.upsert({
      where: { id: 1 },
      create: { id: 1, name },
      update: { name },
    });
  });
}
