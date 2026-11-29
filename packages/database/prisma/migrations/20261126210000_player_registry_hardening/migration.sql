-- AZHL-001-R1 — player registry hardening (corrective migration; 20261126120000 is left unchanged
-- because it may already be applied to local development databases).
--
--   * identity retention: legacy team deletion no longer cascades to players (SET NULL), roster
--     history no longer cascades from seasons/teams (RESTRICT), players are never deleted (trigger);
--   * archive safety at the database boundary: an archived player can't hold a membership and a
--     player with memberships can't be archived — enforced for every writer, not only the CLI;
--   * recovery: operations get a strict order, before/after images, approved input, expected
--     state and reversal links; import-key changes need an audited, same-transaction repair row;
--   * deployment-target identity and per-season roster publication state;
--   * tighter biography and portrait constraints.
-- Structural part generated with `prisma migrate diff`; the hand-written rules follow below.

-- CreateEnum
CREATE TYPE "RosterPublicationState" AS ENUM ('MAINTENANCE', 'PUBLISHED');

-- AlterEnum (values are not used inside this migration, so PostgreSQL ≥ 12 accepts them here)
ALTER TYPE "RosterOperationKind" ADD VALUE 'ROSTER_RECOVERY';
ALTER TYPE "RosterOperationKind" ADD VALUE 'IDENTITY_REPAIR';

-- DropForeignKey
ALTER TABLE "players" DROP CONSTRAINT "players_teamId_fkey";

-- DropForeignKey
ALTER TABLE "roster_memberships" DROP CONSTRAINT "roster_memberships_seasonId_fkey";

-- DropForeignKey
ALTER TABLE "roster_memberships" DROP CONSTRAINT "roster_memberships_teamId_fkey";

-- DropForeignKey
ALTER TABLE "roster_operations" DROP CONSTRAINT "roster_operations_seasonId_fkey";

-- DropIndex
DROP INDEX "roster_operations_seasonId_kind_version_key";

-- AlterTable
ALTER TABLE "roster_operations" ADD COLUMN     "attempt" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "changeSet" JSONB,
ADD COLUMN     "expectedState" JSONB,
ADD COLUMN     "input" JSONB,
ADD COLUMN     "revertedAt" TIMESTAMP(3),
ADD COLUMN     "revertedByOperationId" TEXT,
ADD COLUMN     "sequence" SERIAL NOT NULL,
ADD COLUMN     "targetName" TEXT;

-- Pre-existing operations: number them in their recorded apply order, not physical row order.
UPDATE "roster_operations" o SET "sequence" = r.n
FROM (SELECT "id", row_number() OVER (ORDER BY "appliedAt", "id") AS n FROM "roster_operations") r
WHERE o."id" = r."id";
SELECT setval(pg_get_serial_sequence('"roster_operations"', 'sequence'),
              COALESCE((SELECT max("sequence") FROM "roster_operations"), 0) + 1, false);

-- CreateTable
CREATE TABLE "player_identity_repairs" (
    "id" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "fromImportKey" TEXT,
    "toImportKey" TEXT,
    "reason" TEXT NOT NULL,
    "operationId" TEXT,
    "transactionId" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "player_identity_repairs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roster_deployment_target" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "roster_deployment_target_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roster_publications" (
    "seasonId" TEXT NOT NULL,
    "state" "RosterPublicationState" NOT NULL DEFAULT 'MAINTENANCE',
    "verifiedSequence" INTEGER,
    "reason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "roster_publications_pkey" PRIMARY KEY ("seasonId")
);

-- CreateIndex
CREATE INDEX "player_identity_repairs_playerId_idx" ON "player_identity_repairs"("playerId");

-- CreateIndex
CREATE UNIQUE INDEX "roster_operations_sequence_key" ON "roster_operations"("sequence");

-- CreateIndex
CREATE UNIQUE INDEX "roster_operations_revertedByOperationId_key" ON "roster_operations"("revertedByOperationId");

-- CreateIndex
CREATE UNIQUE INDEX "roster_operations_seasonId_kind_version_attempt_key" ON "roster_operations"("seasonId", "kind", "version", "attempt");

-- AddForeignKey
ALTER TABLE "players" ADD CONSTRAINT "players_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_memberships" ADD CONSTRAINT "roster_memberships_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "seasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_memberships" ADD CONSTRAINT "roster_memberships_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_operations" ADD CONSTRAINT "roster_operations_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "seasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_operations" ADD CONSTRAINT "roster_operations_revertedByOperationId_fkey" FOREIGN KEY ("revertedByOperationId") REFERENCES "roster_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_identity_repairs" ADD CONSTRAINT "player_identity_repairs_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "player_identity_repairs" ADD CONSTRAINT "player_identity_repairs_operationId_fkey" FOREIGN KEY ("operationId") REFERENCES "roster_operations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_publications" ADD CONSTRAINT "roster_publications_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "seasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------------
-- Hand-authored integrity rules (Prisma ignores CHECK constraints and triggers when diffing).
-- Error messages carry row ids only — never biography values.
-- ---------------------------------------------------------------------------------------------

-- Existing data must already satisfy the new archive invariant; fail loudly rather than guess.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "roster_memberships" m JOIN "players" p ON p."id" = m."playerId"
             WHERE p."status" = 'ARCHIVED') THEN
    RAISE EXCEPTION 'archived players with roster memberships exist; resolve them before applying this migration';
  END IF;
END $$;

ALTER TABLE "roster_deployment_target" ADD CONSTRAINT "roster_deployment_target_singleton_chk"
  CHECK ("id" = 1);
ALTER TABLE "roster_deployment_target" ADD CONSTRAINT "roster_deployment_target_name_chk"
  CHECK ("name" ~ '^[a-z0-9][a-z0-9-]{1,62}$');
ALTER TABLE "roster_operations" ADD CONSTRAINT "roster_operations_attempt_chk"
  CHECK ("attempt" >= 1);
ALTER TABLE "roster_operations" ADD CONSTRAINT "roster_operations_reversal_chk"
  CHECK (("revertedAt" IS NULL) = ("revertedByOperationId" IS NULL));

-- Biography: a full birth date must be a plausible calendar date on its own (a NULL birth year no
-- longer lets any date through). The static bound is an immutable CHECK; "not in the future" is
-- time-dependent, so it is enforced at write time by a trigger instead of a CHECK.
ALTER TABLE "players" ADD CONSTRAINT "players_birth_date_range_chk"
  CHECK ("birthDate" IS NULL OR "birthDate" BETWEEN DATE '1900-01-01' AND DATE '2100-12-31');

CREATE FUNCTION "players_biography_guard"() RETURNS trigger AS $$
DECLARE
  league_today date := (now() AT TIME ZONE 'Asia/Baku')::date;
BEGIN
  IF NEW."birthDate" IS NOT NULL AND NEW."birthDate" > league_today THEN
    RAISE EXCEPTION 'players.birthDate cannot be in the future (player %)', NEW."id"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."birthYear" IS NOT NULL AND NEW."birthYear" > EXTRACT(YEAR FROM league_today) THEN
    RAISE EXCEPTION 'players.birthYear cannot be in the future (player %)', NEW."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "players_biography_guard_trg"
  BEFORE INSERT OR UPDATE OF "birthDate", "birthYear" ON "players"
  FOR EACH ROW EXECUTE FUNCTION "players_biography_guard"();

-- Portraits: one leading slash, then segments that never start with "." (no "//host",
-- no "..", no hidden files) and contain no backslash, scheme or query. Mirrored by
-- isSafePortraitPath in @azhl/utils.
ALTER TABLE "players" DROP CONSTRAINT "players_portrait_path_chk";
ALTER TABLE "players" ADD CONSTRAINT "players_portrait_path_chk"
  CHECK ("portraitUrl" IS NULL OR "portraitUrl" ~ '^(/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$');

-- Identity immutability, now with one narrow, audited exception: an import key may change only
-- when the same transaction inserted a player_identity_repairs row for exactly this player and
-- exactly this from → to change. There is no session flag or role switch that disables it.
CREATE OR REPLACE FUNCTION "players_identity_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id" THEN
    RAISE EXCEPTION 'players.id is immutable (player %)', OLD."id";
  END IF;
  IF OLD."importKey" IS NOT NULL AND NEW."importKey" IS DISTINCT FROM OLD."importKey" THEN
    IF NOT EXISTS (
      SELECT 1 FROM "player_identity_repairs" r
      WHERE r."playerId" = OLD."id"
        AND r."fromImportKey" = OLD."importKey"
        AND r."toImportKey" IS NOT DISTINCT FROM NEW."importKey"
        AND r."transactionId" = txid_current()
    ) THEN
      RAISE EXCEPTION 'players.importKey is immutable once set (player %); changing it requires a reviewed identity repair', OLD."id";
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Permanent identities are never deleted (archive verified demo records instead). Together with
-- the SET NULL / RESTRICT foreign keys above, no cascade path can remove a player.
CREATE FUNCTION "players_never_deleted"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'player % is a permanent identity and is never deleted; archive verified demo records instead', OLD."id"
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "players_never_deleted_trg"
  BEFORE DELETE ON "players"
  FOR EACH ROW EXECUTE FUNCTION "players_never_deleted"();

-- Archive safety. ARCHIVED means "verified demo record, hidden everywhere" — never "retired"
-- (a retired player keeps ACTIVE status and their historical memberships). So:
--   * a membership can't be created for, or moved to, an archived player, and
--   * a player with any membership (any season) can't be archived.
-- Lock protocol (every writer, cooperating or not): a membership writer takes FOR SHARE on the
-- player row before inserting; archival takes the row's UPDATE lock and then checks memberships
-- with a fresh READ COMMITTED snapshot. Either the archive waits and then sees the committed
-- membership, or the membership writer waits and then sees the committed ARCHIVED status.
CREATE FUNCTION "roster_memberships_player_guard"() RETURNS trigger AS $$
DECLARE
  player_status "PlayerStatus";
BEGIN
  SELECT "status" INTO player_status FROM "players" WHERE "id" = NEW."playerId" FOR SHARE;
  IF player_status = 'ARCHIVED' THEN
    RAISE EXCEPTION 'player % is archived and cannot hold a roster membership', NEW."playerId"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "roster_memberships_player_guard_trg"
  BEFORE INSERT OR UPDATE OF "playerId" ON "roster_memberships"
  FOR EACH ROW EXECUTE FUNCTION "roster_memberships_player_guard"();

CREATE FUNCTION "players_archive_guard"() RETURNS trigger AS $$
BEGIN
  IF NEW."status" = 'ARCHIVED' AND OLD."status" IS DISTINCT FROM 'ARCHIVED'
     AND EXISTS (SELECT 1 FROM "roster_memberships" WHERE "playerId" = NEW."id") THEN
    RAISE EXCEPTION 'player % has roster memberships and cannot be archived', NEW."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "players_archive_guard_trg"
  BEFORE UPDATE OF "status" ON "players"
  FOR EACH ROW EXECUTE FUNCTION "players_archive_guard"();

-- The operation log is append-only: no DELETE, no edits, and the reversal columns can be set
-- exactly once (by the recovery that reverted the operation).
CREATE FUNCTION "roster_operations_append_only"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'roster_operations is append-only (operation %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF ROW(NEW."id", NEW."sequence", NEW."kind", NEW."seasonId", NEW."version", NEW."attempt",
         NEW."targetName", NEW."inputChecksum", NEW."planChecksum", NEW."summary", NEW."input",
         NEW."changeSet", NEW."expectedState", NEW."appliedAt")
     IS DISTINCT FROM
     ROW(OLD."id", OLD."sequence", OLD."kind", OLD."seasonId", OLD."version", OLD."attempt",
         OLD."targetName", OLD."inputChecksum", OLD."planChecksum", OLD."summary", OLD."input",
         OLD."changeSet", OLD."expectedState", OLD."appliedAt")
     OR OLD."revertedByOperationId" IS NOT NULL THEN
    RAISE EXCEPTION 'roster_operations is append-only (operation %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "roster_operations_append_only_trg"
  BEFORE UPDATE OR DELETE ON "roster_operations"
  FOR EACH ROW EXECUTE FUNCTION "roster_operations_append_only"();

CREATE FUNCTION "player_identity_repairs_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'player_identity_repairs is append-only (repair %)', OLD."id"
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "player_identity_repairs_append_only_trg"
  BEFORE UPDATE OR DELETE ON "player_identity_repairs"
  FOR EACH ROW EXECUTE FUNCTION "player_identity_repairs_append_only"();
