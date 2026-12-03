-- AZHL-003: competition classification, calendar reconciliation status, match protocols and
-- events, player measurements with publication consent. Design: .claude/match-operations.md.
-- Generated part (prisma migrate diff) first, then the database-enforced rules.

-- CreateEnum
CREATE TYPE "CalendarStatus" AS ENUM ('CONFIRMED', 'UNCONFIRMED', 'VOIDED');

-- CreateEnum
CREATE TYPE "ConsentAction" AS ENUM ('GRANTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "ConsentGrantor" AS ENUM ('PLAYER', 'PARENT_OR_GUARDIAN');

-- CreateEnum
CREATE TYPE "GameProtocolState" AS ENUM ('DRAFT', 'PUBLISHED', 'SUPERSEDED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "GameEventType" AS ENUM ('GOAL', 'PENALTY');

-- CreateEnum
CREATE TYPE "GoalStrength" AS ENUM ('EVEN', 'POWER_PLAY', 'SHORT_HANDED');

-- CreateEnum
CREATE TYPE "ParticipantRole" AS ENUM ('SKATER', 'GOALTENDER');

-- CreateEnum
CREATE TYPE "MatchOperationKind" AS ENUM ('PROTOCOL_IMPORT', 'PROTOCOL_PUBLISH', 'PROTOCOL_WITHDRAW', 'CALENDAR_RECONCILE');

-- AlterEnum
ALTER TYPE "GameStage" ADD VALUE 'PRESEASON';

-- AlterTable
ALTER TABLE "games" ADD COLUMN     "calendarNote" TEXT,
ADD COLUMN     "calendarStatus" "CalendarStatus" NOT NULL DEFAULT 'UNCONFIRMED',
ADD COLUMN     "legacyMatchNumber" INTEGER;

-- AlterTable
ALTER TABLE "players" ADD COLUMN     "heightCm" SMALLINT,
ADD COLUMN     "measurementSource" TEXT,
ADD COLUMN     "measurementsUpdatedAt" TIMESTAMP(3),
ADD COLUMN     "weightKg" SMALLINT;

-- CreateTable
CREATE TABLE "player_measurement_consents" (
    "id" TEXT NOT NULL,
    "sequence" SERIAL NOT NULL,
    "playerId" TEXT NOT NULL,
    "action" "ConsentAction" NOT NULL,
    "grantor" "ConsentGrantor",
    "consentDate" DATE NOT NULL,
    "evidenceReference" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "player_measurement_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game_protocols" (
    "id" TEXT NOT NULL,
    "gameId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "state" "GameProtocolState" NOT NULL DEFAULT 'DRAFT',
    "version" TEXT NOT NULL,
    "inputChecksum" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "correctionReason" TEXT,
    "homeScore" INTEGER NOT NULL,
    "awayScore" INTEGER NOT NULL,
    "decidedBy" "GameDecision" NOT NULL,
    "homePeriodScores" INTEGER[],
    "awayPeriodScores" INTEGER[],
    "homeShootoutGoals" INTEGER,
    "awayShootoutGoals" INTEGER,
    "homeShots" INTEGER,
    "awayShots" INTEGER,
    "participantsVerified" BOOLEAN NOT NULL DEFAULT false,
    "input" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),
    "supersededAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "game_protocols_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game_events" (
    "id" TEXT NOT NULL,
    "protocolId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "type" "GameEventType" NOT NULL,
    "period" INTEGER NOT NULL,
    "gameClockSeconds" INTEGER NOT NULL,
    "teamId" TEXT NOT NULL,
    "playerId" TEXT,
    "jerseyNumber" INTEGER,
    "strength" "GoalStrength",
    "assist1PlayerId" TEXT,
    "assist1JerseyNumber" INTEGER,
    "assist2PlayerId" TEXT,
    "assist2JerseyNumber" INTEGER,
    "penaltyMinutes" INTEGER,
    "infraction" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "game_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game_participants" (
    "id" TEXT NOT NULL,
    "protocolId" TEXT NOT NULL,
    "playerId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "jerseyNumber" INTEGER,
    "role" "ParticipantRole" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "game_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "match_operations" (
    "id" TEXT NOT NULL,
    "sequence" SERIAL NOT NULL,
    "kind" "MatchOperationKind" NOT NULL,
    "gameId" TEXT,
    "protocolId" TEXT,
    "targetName" TEXT NOT NULL,
    "planChecksum" TEXT NOT NULL,
    "reason" TEXT,
    "summary" JSONB NOT NULL,
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "match_operations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "player_measurement_consents_sequence_key" ON "player_measurement_consents"("sequence");

-- CreateIndex
CREATE INDEX "player_measurement_consents_playerId_sequence_idx" ON "player_measurement_consents"("playerId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "game_protocols_gameId_revision_key" ON "game_protocols"("gameId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "game_protocols_gameId_inputChecksum_key" ON "game_protocols"("gameId", "inputChecksum");

-- CreateIndex
CREATE INDEX "game_events_playerId_idx" ON "game_events"("playerId");

-- CreateIndex
CREATE INDEX "game_events_assist1PlayerId_idx" ON "game_events"("assist1PlayerId");

-- CreateIndex
CREATE INDEX "game_events_assist2PlayerId_idx" ON "game_events"("assist2PlayerId");

-- CreateIndex
CREATE UNIQUE INDEX "game_events_protocolId_sequence_key" ON "game_events"("protocolId", "sequence");

-- CreateIndex
CREATE INDEX "game_participants_playerId_idx" ON "game_participants"("playerId");

-- CreateIndex
CREATE UNIQUE INDEX "game_participants_protocolId_playerId_key" ON "game_participants"("protocolId", "playerId");

-- CreateIndex
CREATE UNIQUE INDEX "match_operations_sequence_key" ON "match_operations"("sequence");

-- CreateIndex
CREATE INDEX "match_operations_gameId_idx" ON "match_operations"("gameId");

-- AddForeignKey
ALTER TABLE "player_measurement_consents" ADD CONSTRAINT "player_measurement_consents_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_protocols" ADD CONSTRAINT "game_protocols_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "games"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_protocolId_fkey" FOREIGN KEY ("protocolId") REFERENCES "game_protocols"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_assist1PlayerId_fkey" FOREIGN KEY ("assist1PlayerId") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_assist2PlayerId_fkey" FOREIGN KEY ("assist2PlayerId") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_protocolId_fkey" FOREIGN KEY ("protocolId") REFERENCES "game_protocols"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "players"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "teams"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_operations" ADD CONSTRAINT "match_operations_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "games"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "match_operations" ADD CONSTRAINT "match_operations_protocolId_fkey" FOREIGN KEY ("protocolId") REFERENCES "game_protocols"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ============================================================================================
-- Database-enforced rules (not expressible in the Prisma schema)
-- ============================================================================================

-- Calendar. A game that has been or is being played is on the calendar by definition, so the
-- backfill confirms exactly those rows; every other pre-existing fixture stays UNCONFIRMED until
-- the league confirms it (seed calendar / calendar:reconcile). Nothing is deleted.
UPDATE "games" SET "calendarStatus" = 'CONFIRMED' WHERE "status" IN ('FINAL', 'LIVE');
ALTER TABLE "games" ADD CONSTRAINT "games_played_is_confirmed_chk"
  CHECK ("status" NOT IN ('FINAL', 'LIVE') OR "calendarStatus" = 'CONFIRMED');
ALTER TABLE "games" ADD CONSTRAINT "games_voided_has_note_chk"
  CHECK ("calendarStatus" <> 'VOIDED' OR length(btrim("calendarNote")) > 0);

-- Measurements: plausible ranges, and a source + update time whenever a value is stored.
ALTER TABLE "players" ADD CONSTRAINT "players_height_cm_chk"
  CHECK ("heightCm" IS NULL OR "heightCm" BETWEEN 100 AND 230);
ALTER TABLE "players" ADD CONSTRAINT "players_weight_kg_chk"
  CHECK ("weightKg" IS NULL OR "weightKg" BETWEEN 30 AND 200);
ALTER TABLE "players" ADD CONSTRAINT "players_measurement_source_chk"
  CHECK (("heightCm" IS NULL AND "weightKg" IS NULL)
         OR (length(btrim("measurementSource")) > 0 AND "measurementsUpdatedAt" IS NOT NULL));

-- Consent log: GRANTED names who consented, REVOKED never does; both cite evidence.
ALTER TABLE "player_measurement_consents" ADD CONSTRAINT "measurement_consent_grantor_chk"
  CHECK (("action" = 'GRANTED') = ("grantor" IS NOT NULL));
ALTER TABLE "player_measurement_consents" ADD CONSTRAINT "measurement_consent_evidence_chk"
  CHECK (length(btrim("evidenceReference")) > 0);

-- Who may consent is decided from the recorded date of birth at the consent date: an adult
-- (18+) consents personally; a minor's consent must come from a parent or guardian. Without a
-- recorded date of birth nobody can tell, so a grant is refused. Never dated in the future.
CREATE FUNCTION "measurement_consent_guard"() RETURNS trigger AS $$
DECLARE
  league_today date := (now() AT TIME ZONE 'Asia/Baku')::date;
  born date;
  adult boolean;
BEGIN
  IF NEW."consentDate" > league_today THEN
    RAISE EXCEPTION 'measurement consent cannot be dated in the future (player %)', NEW."playerId"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."action" = 'GRANTED' THEN
    SELECT "birthDate" INTO born FROM "players" WHERE "id" = NEW."playerId";
    IF born IS NULL THEN
      RAISE EXCEPTION 'measurement consent needs a recorded date of birth to establish who may consent (player %)', NEW."playerId"
        USING ERRCODE = 'check_violation';
    END IF;
    adult := born + interval '18 years' <= NEW."consentDate";
    IF adult AND NEW."grantor" <> 'PLAYER' THEN
      RAISE EXCEPTION 'an adult player consents personally (player %)', NEW."playerId"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT adult AND NEW."grantor" <> 'PARENT_OR_GUARDIAN' THEN
      RAISE EXCEPTION 'consent for a minor must come from a parent or guardian (player %)', NEW."playerId"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "measurement_consent_guard_trg"
  BEFORE INSERT ON "player_measurement_consents"
  FOR EACH ROW EXECUTE FUNCTION "measurement_consent_guard"();

-- Append-only logs: consents, protocol events, participants, match operations.
CREATE FUNCTION "azhl_append_only"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (row %)', TG_TABLE_NAME, OLD."id"
    USING ERRCODE = 'restrict_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "player_measurement_consents_append_only_trg"
  BEFORE UPDATE OR DELETE ON "player_measurement_consents"
  FOR EACH ROW EXECUTE FUNCTION "azhl_append_only"();
CREATE TRIGGER "game_events_append_only_trg"
  BEFORE UPDATE OR DELETE ON "game_events"
  FOR EACH ROW EXECUTE FUNCTION "azhl_append_only"();
CREATE TRIGGER "game_participants_append_only_trg"
  BEFORE UPDATE OR DELETE ON "game_participants"
  FOR EACH ROW EXECUTE FUNCTION "azhl_append_only"();
CREATE TRIGGER "match_operations_append_only_trg"
  BEFORE UPDATE OR DELETE ON "match_operations"
  FOR EACH ROW EXECUTE FUNCTION "azhl_append_only"();

-- The only public read path for measurements: values appear only for an ACTIVE player whose
-- latest consent row is GRANTED. The web application never selects the players columns.
CREATE VIEW "public_player_measurements" AS
SELECT p."id" AS "playerId", p."heightCm", p."weightKg"
FROM "players" p
WHERE p."status" = 'ACTIVE'
  AND (p."heightCm" IS NOT NULL OR p."weightKg" IS NOT NULL)
  AND (SELECT c."action" FROM "player_measurement_consents" c
       WHERE c."playerId" = p."id" ORDER BY c."sequence" DESC LIMIT 1) = 'GRANTED';

-- Protocols ----------------------------------------------------------------------------------
CREATE FUNCTION "azhl_int_array_sum"(int[]) RETURNS int
  LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT COALESCE(SUM(v), 0)::int FROM unnest($1) v $$;
CREATE FUNCTION "azhl_int_array_min"(int[]) RETURNS int
  LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT MIN(v) FROM unnest($1) v $$;

CREATE UNIQUE INDEX "game_protocols_one_published_idx"
  ON "game_protocols" ("gameId") WHERE "state" = 'PUBLISHED';

ALTER TABLE "game_protocols" ADD CONSTRAINT "game_protocols_revision_chk"
  CHECK ("revision" >= 1 AND ("revision" = 1 OR length(btrim("correctionReason")) > 0));
ALTER TABLE "game_protocols" ADD CONSTRAINT "game_protocols_counts_chk"
  CHECK ("homeScore" >= 0 AND "awayScore" >= 0
         AND ("homeShots" IS NULL OR "homeShots" >= 0) AND ("awayShots" IS NULL OR "awayShots" >= 0)
         AND cardinality("homePeriodScores") = 3 AND cardinality("awayPeriodScores") = 3
         AND "azhl_int_array_min"("homePeriodScores") >= 0
         AND "azhl_int_array_min"("awayPeriodScores") >= 0);
-- Final score consistency (see src/standings.ts): a regulation result is the period sum and
-- never a tie; a shootout result is a tie after three periods plus exactly one winner's goal.
ALTER TABLE "game_protocols" ADD CONSTRAINT "game_protocols_result_chk"
  CHECK (
    ("decidedBy" = 'REGULATION'
      AND "azhl_int_array_sum"("homePeriodScores") = "homeScore"
      AND "azhl_int_array_sum"("awayPeriodScores") = "awayScore"
      AND "homeScore" <> "awayScore"
      AND "homeShootoutGoals" IS NULL AND "awayShootoutGoals" IS NULL)
    OR
    ("decidedBy" = 'SHOOTOUT'
      AND "azhl_int_array_sum"("homePeriodScores") = "azhl_int_array_sum"("awayPeriodScores")
      AND abs("homeScore" - "awayScore") = 1
      AND LEAST("homeScore", "awayScore") = "azhl_int_array_sum"("homePeriodScores")
      AND "homeShootoutGoals" IS NOT NULL AND "awayShootoutGoals" IS NOT NULL
      AND "homeShootoutGoals" >= 0 AND "awayShootoutGoals" >= 0
      AND "homeShootoutGoals" <> "awayShootoutGoals"));

-- A protocol revision is immutable except for its lifecycle; revisions are never deleted.
CREATE FUNCTION "game_protocols_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'game_protocols is append-only (protocol %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF ROW(NEW."id", NEW."gameId", NEW."revision", NEW."version", NEW."inputChecksum", NEW."source",
         NEW."correctionReason", NEW."homeScore", NEW."awayScore", NEW."decidedBy",
         NEW."homePeriodScores", NEW."awayPeriodScores", NEW."homeShootoutGoals",
         NEW."awayShootoutGoals", NEW."homeShots", NEW."awayShots", NEW."participantsVerified",
         NEW."input", NEW."createdAt")
     IS DISTINCT FROM
     ROW(OLD."id", OLD."gameId", OLD."revision", OLD."version", OLD."inputChecksum", OLD."source",
         OLD."correctionReason", OLD."homeScore", OLD."awayScore", OLD."decidedBy",
         OLD."homePeriodScores", OLD."awayPeriodScores", OLD."homeShootoutGoals",
         OLD."awayShootoutGoals", OLD."homeShots", OLD."awayShots", OLD."participantsVerified",
         OLD."input", OLD."createdAt") THEN
    RAISE EXCEPTION 'game protocol content is immutable — import a corrected revision (protocol %)', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."state" <> OLD."state" AND NOT (
       (OLD."state" = 'DRAFT' AND NEW."state" IN ('PUBLISHED', 'WITHDRAWN'))
    OR (OLD."state" = 'PUBLISHED' AND NEW."state" IN ('SUPERSEDED', 'WITHDRAWN'))
    OR (OLD."state" = 'SUPERSEDED' AND NEW."state" = 'PUBLISHED')) THEN
    RAISE EXCEPTION 'invalid protocol transition % -> % (protocol %)', OLD."state", NEW."state", OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "game_protocols_guard_trg"
  BEFORE UPDATE OR DELETE ON "game_protocols"
  FOR EACH ROW EXECUTE FUNCTION "game_protocols_guard"();

-- Events -------------------------------------------------------------------------------------
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_sequence_chk" CHECK ("sequence" >= 1);
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_clock_chk"
  CHECK ("period" BETWEEN 1 AND 3
         AND "gameClockSeconds" BETWEEN ("period" - 1) * 1200 AND "period" * 1200);
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_jersey_chk"
  CHECK (("jerseyNumber" IS NULL OR "jerseyNumber" BETWEEN 1 AND 99)
         AND ("assist1JerseyNumber" IS NULL OR "assist1JerseyNumber" BETWEEN 1 AND 99)
         AND ("assist2JerseyNumber" IS NULL OR "assist2JerseyNumber" BETWEEN 1 AND 99)
         AND ("playerId" IS NOT NULL OR "jerseyNumber" IS NULL)
         AND ("assist1PlayerId" IS NOT NULL OR "assist1JerseyNumber" IS NULL)
         AND ("assist2PlayerId" IS NOT NULL OR "assist2JerseyNumber" IS NULL));
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_goal_chk"
  CHECK ("type" <> 'GOAL' OR (
    "playerId" IS NOT NULL AND "penaltyMinutes" IS NULL AND "infraction" IS NULL
    AND ("assist2PlayerId" IS NULL OR "assist1PlayerId" IS NOT NULL)
    AND ("assist1PlayerId" IS NULL OR "assist1PlayerId" <> "playerId")
    AND ("assist2PlayerId" IS NULL OR ("assist2PlayerId" <> "playerId"
                                       AND "assist2PlayerId" <> "assist1PlayerId"))));
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_penalty_chk"
  CHECK ("type" <> 'PENALTY' OR (
    "penaltyMinutes" BETWEEN 1 AND 25 AND length(btrim("infraction")) > 0
    AND "strength" IS NULL AND "assist1PlayerId" IS NULL AND "assist2PlayerId" IS NULL));

-- Events and participants: only into a DRAFT revision, only for one of the game's two teams,
-- and every referenced player must hold a membership on that team in the game's season.
CREATE FUNCTION "game_protocol_rows_guard"() RETURNS trigger AS $$
DECLARE
  g record;
  pids text[];
  pid text;
BEGIN
  SELECT gp."state", gm."seasonId", gm."homeTeamId", gm."awayTeamId" INTO g
  FROM "game_protocols" gp JOIN "games" gm ON gm."id" = gp."gameId"
  WHERE gp."id" = NEW."protocolId";
  IF g."state" <> 'DRAFT' THEN
    RAISE EXCEPTION 'rows can only be added to a DRAFT protocol revision (protocol %)', NEW."protocolId"
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW."teamId" NOT IN (g."homeTeamId", g."awayTeamId") THEN
    RAISE EXCEPTION 'team % did not play in this game (protocol %)', NEW."teamId", NEW."protocolId"
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_TABLE_NAME = 'game_events' THEN
    pids := ARRAY[NEW."playerId", NEW."assist1PlayerId", NEW."assist2PlayerId"];
  ELSE
    pids := ARRAY[NEW."playerId"];
  END IF;
  FOREACH pid IN ARRAY pids LOOP
    CONTINUE WHEN pid IS NULL;
    IF NOT EXISTS (SELECT 1 FROM "roster_memberships" m
                   WHERE m."playerId" = pid AND m."seasonId" = g."seasonId"
                     AND m."teamId" = NEW."teamId") THEN
      RAISE EXCEPTION 'player % is not on team % in this season (protocol %)', pid, NEW."teamId", NEW."protocolId"
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "game_events_guard_trg"
  BEFORE INSERT ON "game_events"
  FOR EACH ROW EXECUTE FUNCTION "game_protocol_rows_guard"();
CREATE TRIGGER "game_participants_guard_trg"
  BEFORE INSERT ON "game_participants"
  FOR EACH ROW EXECUTE FUNCTION "game_protocol_rows_guard"();

ALTER TABLE "game_participants" ADD CONSTRAINT "game_participants_jersey_chk"
  CHECK ("jerseyNumber" IS NULL OR "jerseyNumber" BETWEEN 1 AND 99);
CREATE UNIQUE INDEX "game_participants_protocolId_teamId_jerseyNumber_key"
  ON "game_participants" ("protocolId", "teamId", "jerseyNumber");
