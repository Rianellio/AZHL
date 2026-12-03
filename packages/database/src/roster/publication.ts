import type { Prisma, PrismaClient } from "@prisma/client";
import { ROSTER_TRANSACTION_OPTIONS, acquireRosterLock } from "./lock";
import { RosterPlanBlockedError } from "./types";
import { assertDeploymentTarget } from "./target";
import { verifyApprovedState } from "./verify";

type Db = Prisma.TransactionClient;

/**
 * Roster publication state per season. Public player surfaces read it before any roster query
 * and render an intentional maintenance state unless it is PUBLISHED (no row = maintenance), so
 * an empty or half-reviewed roster is never presented as the official one. Imports and
 * recoveries only run in MAINTENANCE; publishing verifies the roster against its approved state.
 */

export type PublicationState = "MAINTENANCE" | "PUBLISHED";

export async function readPublicationState(db: Db, seasonId: string): Promise<PublicationState> {
  const row = await db.rosterPublication.findUnique({ where: { seasonId } });
  return row?.state ?? "MAINTENANCE";
}

/** Inside a roster transaction: holds the publication row so nobody publishes mid-operation. */
export async function assertMaintenance(db: Db, seasonId: string): Promise<void> {
  const rows = await db.$queryRaw<{ state: PublicationState }[]>`
    SELECT "state" FROM "roster_publications" WHERE "seasonId" = ${seasonId} FOR UPDATE`;
  if ((rows[0]?.state ?? "MAINTENANCE") !== "MAINTENANCE")
    throw new RosterPlanBlockedError([
      "the season roster is PUBLISHED — switch player surfaces to maintenance first (roster:publication maintenance)",
    ]);
}

export type PublicationResult = {
  state: PublicationState;
  verifiedSequence: number | null;
  violations: string[];
};

export async function setPublicationState(
  prisma: PrismaClient,
  options: { seasonId: string; target: string; state: PublicationState; reason: string },
): Promise<PublicationResult> {
  return prisma.$transaction(async (tx) => {
    await acquireRosterLock(tx);
    await assertDeploymentTarget(tx, options.target);
    let verifiedSequence: number | null = null;
    if (options.state === "PUBLISHED") {
      const verification = await verifyApprovedState(tx, options.seasonId);
      if (verification.violations.length > 0 || verification.approvedEntries === 0)
        throw new RosterPlanBlockedError([
          ...(verification.approvedEntries === 0
            ? ["the season has no approved roster to publish"]
            : []),
          ...verification.violations,
        ]);
      verifiedSequence = verification.latestSequence;
    }
    await tx.rosterPublication.upsert({
      where: { seasonId: options.seasonId },
      create: {
        seasonId: options.seasonId,
        state: options.state,
        verifiedSequence,
        reason: options.reason,
      },
      update: { state: options.state, verifiedSequence, reason: options.reason },
    });
    return { state: options.state, verifiedSequence, violations: [] };
  }, ROSTER_TRANSACTION_OPTIONS);
}
