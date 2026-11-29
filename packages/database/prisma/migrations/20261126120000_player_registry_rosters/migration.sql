-- AZHL-001 — player registry & season rosters. EXPAND-ONLY migration:
--   * adds identity/biography columns to "players" (all nullable or defaulted — nothing invented),
--   * makes the legacy "teamId"/"jerseyNumber"/"position" columns nullable (deprecated, unread by
--     the new application; dropped by a later contract migration),
--   * adds "roster_memberships" (authoritative season roster) and "roster_operations" (import log).
-- No data is backfilled: legacy demo rows are reconciled by the operator-reviewed roster importer
-- (packages/database/scripts/roster-import.ts), never by a migration. Existing player IDs, games,
-- standings, teams, seasons and news are untouched.
--
-- Generated with `prisma migrate diff`; the CHECK constraints and trigger at the bottom are not
-- expressible in schema.prisma and were appended before this migration was ever applied.

-- CreateEnum
CREATE TYPE "RosterPosition" AS ENUM ('LW', 'C', 'RW', 'F', 'LD', 'RD', 'D', 'G');

-- CreateEnum
CREATE TYPE "Handedness" AS ENUM ('L', 'R');

-- CreateEnum
CREATE TYPE "PlayerStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "JerseyNumberStatus" AS ENUM ('PROVISIONAL', 'CONFIRMED');

-- CreateEnum
CREATE TYPE "RosterStatus" AS ENUM ('ACTIVE', 'RESERVE');

-- CreateEnum
CREATE TYPE "RosterOperationKind" AS ENUM ('MANIFEST_IMPORT', 'JERSEY_UPDATE', 'PRIVATE_METADATA');

-- AlterTable
ALTER TABLE "players" ADD COLUMN     "ageDisplayAuthorized" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "archiveReason" TEXT,
ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "birthDate" DATE,
ADD COLUMN     "birthYear" INTEGER,
ADD COLUMN     "importKey" TEXT,
ADD COLUMN     "portraitUrl" TEXT,
ADD COLUMN     "shoots" "Handedness",
ADD COLUMN     "status" "PlayerStatus" NOT NULL DEFAULT 'ACTIVE',
ALTER COLUMN "teamId" DROP NOT NULL,
ALTER COLUMN "jerseyNumber" DROP NOT NULL,
ALTER COLUMN "position" DROP NOT NULL;

-- CreateTable
CREATE TABLE "roster_memberships" (
    "id" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "seasonId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "jerseyNumber" INTEGER,
    "jerseyNumberStatus" "JerseyNumberStatus",
    "position" "RosterPosition",
    "line" INTEGER,
    "rosterStatus" "RosterStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "roster_memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roster_operations" (
    "id" TEXT NOT NULL,
    "kind" "RosterOperationKind" NOT NULL,
    "seasonId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "inputChecksum" TEXT NOT NULL,
    "planChecksum" TEXT NOT NULL,
    "summary" JSONB NOT NULL,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "roster_operations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "roster_memberships_seasonId_teamId_idx" ON "roster_memberships"("seasonId", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "roster_memberships_playerId_seasonId_key" ON "roster_memberships"("playerId", "seasonId");

-- CreateIndex
CREATE UNIQUE INDEX "roster_memberships_seasonId_teamId_jerseyNumber_key" ON "roster_memberships"("seasonId", "teamId", "jerseyNumber");

-- CreateIndex
CREATE UNIQUE INDEX "roster_memberships_seasonId_teamId_line_position_key" ON "roster_memberships"("seasonId", "teamId", "line", "position");

-- CreateIndex
CREATE UNIQUE INDEX "roster_operations_seasonId_kind_version_key" ON "roster_operations"("seasonId", "kind", "version");

-- CreateIndex
CREATE UNIQUE INDEX "players_importKey_key" ON "players"("importKey");

-- CreateIndex
CREATE INDEX "players_status_idx" ON "players"("status");

-- AddForeignKey
ALTER TABLE "roster_memberships" ADD CONSTRAINT "roster_memberships_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_memberships" ADD CONSTRAINT "roster_memberships_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_memberships" ADD CONSTRAINT "roster_memberships_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "roster_operations" ADD CONSTRAINT "roster_operations_seasonId_fkey" FOREIGN KEY ("seasonId") REFERENCES "seasons"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------------------------
-- Hand-authored integrity rules (Prisma ignores CHECK constraints and triggers when diffing).
-- ---------------------------------------------------------------------------------------------

-- Jersey numbers: 1-99 for this release (league-supplied range assumption, not a universal rule),
-- and a status exists exactly when a number does — no magic "unknown" values.
ALTER TABLE "roster_memberships" ADD CONSTRAINT "roster_memberships_jersey_range_chk"
  CHECK ("jerseyNumber" IS NULL OR "jerseyNumber" BETWEEN 1 AND 99);
ALTER TABLE "roster_memberships" ADD CONSTRAINT "roster_memberships_jersey_status_chk"
  CHECK (("jerseyNumber" IS NULL) = ("jerseyNumberStatus" IS NULL));

-- Lines: 1-4 is the structural ice-hockey bound (AZHL currently uses 1-2; the league size is an
-- import acceptance criterion, not a schema rule). A line slot needs an exact skater position,
-- so (seasonId, teamId, line, position) uniqueness means "one player per slot". Goaltenders and
-- reserves never occupy a skater line.
ALTER TABLE "roster_memberships" ADD CONSTRAINT "roster_memberships_line_range_chk"
  CHECK ("line" IS NULL OR "line" BETWEEN 1 AND 4);
-- (The explicit IS NOT NULL matters: "NULL IN (...)" is NULL, which a CHECK would accept.)
ALTER TABLE "roster_memberships" ADD CONSTRAINT "roster_memberships_line_position_chk"
  CHECK ("line" IS NULL OR ("position" IS NOT NULL AND "position" IN ('LW', 'C', 'RW', 'LD', 'RD')));
ALTER TABLE "roster_memberships" ADD CONSTRAINT "roster_memberships_reserve_line_chk"
  CHECK ("line" IS NULL OR "rosterStatus" = 'ACTIVE');

-- Biography: a known birth year must agree with a known full birth date.
ALTER TABLE "players" ADD CONSTRAINT "players_birth_year_range_chk"
  CHECK ("birthYear" IS NULL OR "birthYear" BETWEEN 1900 AND 2100);
ALTER TABLE "players" ADD CONSTRAINT "players_birth_consistency_chk"
  CHECK ("birthDate" IS NULL OR "birthYear" IS NULL OR EXTRACT(YEAR FROM "birthDate") = "birthYear");
-- Portraits are site-relative asset paths until the AZHL-003 media workflow exists.
ALTER TABLE "players" ADD CONSTRAINT "players_portrait_path_chk"
  CHECK ("portraitUrl" IS NULL OR "portraitUrl" ~ '^/[A-Za-z0-9._/-]+$');
ALTER TABLE "players" ADD CONSTRAINT "players_archive_consistency_chk"
  CHECK (("status" = 'ARCHIVED') = ("archivedAt" IS NOT NULL));
ALTER TABLE "players" ADD CONSTRAINT "players_import_key_format_chk"
  CHECK ("importKey" IS NULL OR "importKey" ~ '^azhl-p[0-9]{4}$');

-- Identity immutability: a player's id never changes, and an import key, once assigned, is
-- permanent (it is the only link between a manifest row and a database identity).
CREATE FUNCTION "players_identity_immutable"() RETURNS trigger AS $$
BEGIN
  IF NEW."id" IS DISTINCT FROM OLD."id" THEN
    RAISE EXCEPTION 'players.id is immutable (player %)', OLD."id";
  END IF;
  IF OLD."importKey" IS NOT NULL AND NEW."importKey" IS DISTINCT FROM OLD."importKey" THEN
    RAISE EXCEPTION 'players.importKey is immutable once set (player %)', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "players_identity_immutable_trg"
  BEFORE UPDATE ON "players"
  FOR EACH ROW EXECUTE FUNCTION "players_identity_immutable"();
