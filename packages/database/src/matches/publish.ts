import type { PrismaClient } from "@prisma/client";
import { sha256, shortChecksum } from "../roster/canonical";
import { assertDeploymentTarget } from "../roster/target";
import { StalePlanError } from "../roster/types";
import { recomputeStandingsInTransaction } from "../standings";
import { resolveGame, resolveSeason } from "./import";
import { protocolChecksum } from "./protocol";
import {
  MATCH_TRANSACTION_OPTIONS,
  MatchPlanBlockedError,
  acquireMatchLock,
  type Db,
  type ProtocolFile,
} from "./types";

/**
 * Publication of one protocol revision (identified by its file's content checksum). Publishing
 * makes it the game's official result: the previously published revision (if any) becomes
 * SUPERSEDED, the Game row gets the protocol's result and turns FINAL (database function
 * azhl_publish_protocol), and the season's standings are recomputed — all in one transaction. Withdrawing a published revision returns the
 * game to SCHEDULED with no result (to restore an earlier revision instead, publish that file).
 */

export type PublishAction = "publish" | "withdraw";

export type PublishPlan = {
  status: "READY" | "ALREADY_DONE" | "BLOCKED";
  action: PublishAction;
  blockers: string[];
  gameId: string | null;
  seasonId: string | null;
  protocolId: string | null;
  revision: number | null;
  supersedes: number | null;
  planChecksum: string;
};

export async function planProtocolPublication(
  db: Db,
  protocol: ProtocolFile,
  options: { target: string; action: PublishAction; reason?: string | undefined },
): Promise<PublishPlan> {
  await assertDeploymentTarget(db, options.target);
  const seasonId = await resolveSeason(db, protocol.league, protocol.season);
  const { game, blockers } = await resolveGame(db, seasonId, protocol.game);
  const checksum = protocolChecksum(protocol);
  const revisions = game
    ? await db.gameProtocol.findMany({
        where: { gameId: game.id },
        orderBy: { revision: "asc" },
        select: { id: true, revision: true, state: true, inputChecksum: true },
      })
    : [];
  const target = revisions.find((r) => r.inputChecksum === checksum);
  const published = revisions.find((r) => r.state === "PUBLISHED");
  if (game && !target)
    blockers.push("this protocol has not been imported for its game (run match:import first)");
  if (options.action === "withdraw" && !options.reason?.trim())
    blockers.push("--reason is required to withdraw a published protocol");

  let status: PublishPlan["status"] = "READY";
  if (target) {
    if (options.action === "publish") {
      if (target.state === "PUBLISHED") status = "ALREADY_DONE";
      else if (target.state === "WITHDRAWN")
        blockers.push(
          `revision ${target.revision} was withdrawn; import a corrected revision instead`,
        );
    } else if (target.state === "WITHDRAWN") status = "ALREADY_DONE";
    else if (target.state !== "PUBLISHED")
      blockers.push(
        `revision ${target.revision} is ${target.state}, not PUBLISHED — nothing to withdraw`,
      );
  }
  if (blockers.length > 0) status = "BLOCKED";
  const planChecksum = shortChecksum(
    sha256({
      action: options.action,
      target: options.target,
      checksum,
      gameId: game?.id ?? null,
      revisions,
    }),
  );
  return {
    status,
    action: options.action,
    blockers,
    gameId: game?.id ?? null,
    seasonId: game ? seasonId : null,
    protocolId: target?.id ?? null,
    revision: target?.revision ?? null,
    supersedes:
      options.action === "publish" && published && published.id !== target?.id
        ? published.revision
        : null,
    planChecksum,
  };
}

export async function applyProtocolPublication(
  prisma: PrismaClient,
  protocol: ProtocolFile,
  options: {
    target: string;
    action: PublishAction;
    planChecksum: string;
    reason?: string | undefined;
    /** Test-only: runs after every write, before COMMIT. */
    testHooks?: { beforeCommit?: (tx: Db) => Promise<void> };
  },
): Promise<PublishPlan> {
  return prisma.$transaction(async (tx) => {
    await acquireMatchLock(tx);
    const plan = await planProtocolPublication(tx, protocol, options);
    if (plan.planChecksum !== options.planChecksum)
      throw new StalePlanError(options.planChecksum, plan.planChecksum);
    if (plan.status === "BLOCKED") throw new MatchPlanBlockedError(plan.blockers);
    if (plan.status === "ALREADY_DONE") return plan;
    // The database functions are the only path that changes protocol state and game results
    // (operators hold no UPDATE privilege on either); they lock, validate the protocol's events
    // and write protocol + game. Standings follow in this transaction; deferred triggers verify
    // protocol ↔ events ↔ game ↔ standings at COMMIT.
    if (options.action === "publish")
      await tx.$executeRaw`SELECT "azhl_publish_protocol"(${plan.protocolId!})`;
    else await tx.$executeRaw`SELECT "azhl_withdraw_protocol"(${plan.protocolId!})`;
    await recomputeStandingsInTransaction(plan.seasonId!, tx);
    await tx.matchOperation.create({
      data: {
        kind: options.action === "publish" ? "PROTOCOL_PUBLISH" : "PROTOCOL_WITHDRAW",
        gameId: plan.gameId,
        protocolId: plan.protocolId,
        targetName: options.target,
        planChecksum: plan.planChecksum,
        reason: options.reason?.trim() || null,
        summary: {
          version: protocol.version,
          revision: plan.revision,
          supersedes: plan.supersedes,
        },
      },
    });
    // Run the commit-time consistency triggers now: Prisma interactive transactions don't surface
    // errors raised at COMMIT (the database rolls back, the promise resolves) — see
    // .claude/match-operations.md §Integrity.
    await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
    await options.testHooks?.beforeCommit?.(tx);
    return plan;
  }, MATCH_TRANSACTION_OPTIONS);
}
