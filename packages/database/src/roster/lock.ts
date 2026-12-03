import { Prisma } from "@prisma/client";

type Db = Prisma.TransactionClient;

/**
 * Every roster write (import, number update, private metadata, recovery, publication) takes this
 * transaction-scoped advisory lock first, so cooperating runs serialize and each one re-plans
 * against committed state. Released automatically at COMMIT/ROLLBACK. It only coordinates the
 * CLIs — the invariants that must hold against any writer are enforced by database triggers
 * and constraints (see migration 20261126210000_player_registry_hardening).
 */
export const ROSTER_LOCK_KEY = 0x415a484c0001n; // "AZHL" + 0001

export async function acquireRosterLock(tx: Db): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ROSTER_LOCK_KEY})`;
}

export const ROSTER_TRANSACTION_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 30_000,
  timeout: 120_000,
} as const;
