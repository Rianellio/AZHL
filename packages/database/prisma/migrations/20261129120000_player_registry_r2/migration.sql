-- AZHL-001-R2 — corrective migration (20261126210000 is left unchanged because it may already be
-- applied to local development databases).
--
--   * upgrade validation: biography dates stored before the write-time rules existed are checked
--     explicitly; invalid ones stop the migration (never replaced, never erased);
--   * recovery authorization: the identity rules run with the table owner's rights, so the
--     documented operator role (INSERT on player_identity_repairs, no SELECT needed) can complete
--     a reviewed recovery, and every repair row is validated against the reviewed roster operation
--     of the same transaction that performs it — a repair row on its own authorizes nothing;
--   * archive invariant independent of the transaction isolation level;
--   * ROSTER_ADOPTION: reviewed adoption of a roster imported before approved states were recorded.
-- Error messages carry row ids and counts only — never biography values.

-- AlterEnum (not used inside this migration, so PostgreSQL ≥ 12 accepts it in the transaction)
ALTER TYPE "RosterOperationKind" ADD VALUE 'ROSTER_ADOPTION';

-- ---------------------------------------------------------------------------------------------
-- 1. Existing biography dates. players_biography_guard (20261126210000) only checks writes, so a
-- future date stored earlier survives it. Stop here and name the rows (ids only) so the data owner
-- can correct them through the private-metadata workflow (runbook §3).
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE
  league_today date := (now() AT TIME ZONE 'Asia/Baku')::date;
  invalid_count integer;
  invalid_ids text;
BEGIN
  SELECT count(*) INTO invalid_count FROM "players"
  WHERE ("birthDate" IS NOT NULL AND "birthDate" > league_today)
     OR ("birthYear" IS NOT NULL AND "birthYear" > EXTRACT(YEAR FROM league_today));
  IF invalid_count > 0 THEN
    SELECT string_agg("id", ', ') INTO invalid_ids FROM (
      SELECT "id" FROM "players"
      WHERE ("birthDate" IS NOT NULL AND "birthDate" > league_today)
         OR ("birthYear" IS NOT NULL AND "birthYear" > EXTRACT(YEAR FROM league_today))
      ORDER BY "id" LIMIT 20) s;
    IF invalid_count > 20 THEN invalid_ids := invalid_ids || ', …'; END IF;
    RAISE EXCEPTION '% player(s) hold a birth date or birth year in the future (player ids: %); correct or clear them under the data-handling policy before applying this migration',
      invalid_count, invalid_ids
      USING ERRCODE = 'check_violation';
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Identity repair authorization.
-- ---------------------------------------------------------------------------------------------

-- The immutable-key rule now reads the audit table with the owner's rights: the operator needs
-- no SELECT on it, and no role can satisfy it except through a validated repair row (below).
CREATE OR REPLACE FUNCTION "players_identity_immutable"() RETURNS trigger
SECURITY DEFINER AS $$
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
        AND r."operationId" IS NOT NULL
        AND r."transactionId" = txid_current()
    ) THEN
      RAISE EXCEPTION 'players.importKey is immutable once set (player %); changing it requires a reviewed identity repair', OLD."id";
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- A repair row is accepted only as part of the reviewed operation that performs it:
--   * it references a ROSTER_RECOVERY or IDENTITY_REPAIR operation recorded in this transaction,
--     whose own change set contains exactly this player's from → to key change;
--   * ROSTER_RECOVERY: the operation reverts (revertedByOperationId) an operation recorded by an
--     earlier transaction, whose recorded change set made exactly the inverse change to an
--     identity that existed before it (identities an operation created are retained, keyed);
--   * IDENTITY_REPAIR: only removes the key of an identity without any roster history;
--   * transaction id and timestamp are stamped here, not taken from the writer.
-- (A row's xmin equals the low 32 bits of txid_current() exactly when this transaction wrote it.)
CREATE FUNCTION "player_identity_repairs_authorize"() RETURNS trigger
SECURITY DEFINER AS $$
DECLARE
  this_xid text := (txid_current() % 4294967296)::text;
  op record;
  reverted record;
BEGIN
  NEW."transactionId" := txid_current();
  NEW."createdAt" := CURRENT_TIMESTAMP;
  IF NEW."operationId" IS NULL OR NEW."fromImportKey" IS NULL
     OR NEW."reason" IS NULL OR btrim(NEW."reason") = '' THEN
    RAISE EXCEPTION 'identity repair for player % must name the reviewed roster operation performing it, the key it changes and a reason', NEW."playerId"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT o."id", o."kind"::text AS kind, o."input", o."changeSet", o.xmin::text AS row_xid
    INTO op FROM "roster_operations" o WHERE o."id" = NEW."operationId";
  IF NOT FOUND OR op.row_xid <> this_xid THEN
    RAISE EXCEPTION 'identity repair for player % must be recorded in the same transaction as its roster operation', NEW."playerId"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(op."changeSet" -> 'players', '[]'::jsonb)) c
    WHERE c ->> 'id' = NEW."playerId"
      AND c -> 'before' ->> 'importKey' IS NOT DISTINCT FROM NEW."fromImportKey"
      AND c -> 'after' ->> 'importKey' IS NOT DISTINCT FROM NEW."toImportKey"
  ) THEN
    RAISE EXCEPTION 'identity repair for player % is not part of operation %''s reviewed change set', NEW."playerId", op."id"
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF op.kind = 'IDENTITY_REPAIR' THEN
    IF NEW."toImportKey" IS NOT NULL
       OR op."input" ->> 'playerId' IS DISTINCT FROM NEW."playerId"
       OR op."input" ->> 'detachedImportKey' IS DISTINCT FROM NEW."fromImportKey" THEN
      RAISE EXCEPTION 'identity detachment for player % does not match its operation %', NEW."playerId", op."id"
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF EXISTS (SELECT 1 FROM "roster_memberships" WHERE "playerId" = NEW."playerId") THEN
      RAISE EXCEPTION 'player % has roster history; its import key can only change through the recovery of the operation that set it', NEW."playerId"
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSIF op.kind = 'ROSTER_RECOVERY' THEN
    SELECT r."id", r."changeSet" INTO reverted
      FROM "roster_operations" r WHERE r."revertedByOperationId" = op."id";
    IF NOT FOUND OR reverted."id" IS DISTINCT FROM op."input" ->> 'revertedOperationId' THEN
      RAISE EXCEPTION 'recovery % does not revert a recorded roster operation', op."id"
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(COALESCE(reverted."changeSet" -> 'players', '[]'::jsonb)) c
      WHERE c ->> 'id' = NEW."playerId"
        AND jsonb_typeof(c -> 'before') = 'object' -- a player it created keeps its key
        AND c -> 'after' ->> 'importKey' IS NOT DISTINCT FROM NEW."fromImportKey"
        AND c -> 'before' ->> 'importKey' IS NOT DISTINCT FROM NEW."toImportKey"
    ) THEN
      RAISE EXCEPTION 'operation % never made the key change that recovery % reverses for player %', reverted."id", op."id", NEW."playerId"
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    RAISE EXCEPTION 'only ROSTER_RECOVERY and IDENTITY_REPAIR operations perform identity repairs (operation %)', op."id"
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "player_identity_repairs_authorize_trg"
  BEFORE INSERT ON "player_identity_repairs"
  FOR EACH ROW EXECUTE FUNCTION "player_identity_repairs_authorize"();

-- The operation log stays append-only, and an operation can only be reverted by a later
-- transaction than the one that recorded it (so a recovery can't revert an operation fabricated
-- alongside it).
CREATE OR REPLACE FUNCTION "roster_operations_append_only"() RETURNS trigger AS $$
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
  IF (SELECT o.xmin::text FROM "roster_operations" o WHERE o."id" = OLD."id")
     = (txid_current() % 4294967296)::text THEN
    RAISE EXCEPTION 'operation % cannot be reverted in the transaction that recorded it', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- SECURITY DEFINER functions resolve names through a pinned search path (this schema, then
-- pg_temp last), so a writer's temporary tables can never shadow the audit tables.
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION %I."players_identity_immutable"() SET search_path = %I, pg_temp',
                 current_schema(), current_schema());
  EXECUTE format('ALTER FUNCTION %I."player_identity_repairs_authorize"() SET search_path = %I, pg_temp',
                 current_schema(), current_schema());
END $$;
REVOKE ALL ON FUNCTION "players_identity_immutable"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "player_identity_repairs_authorize"() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Archive invariant for every isolation level.
--
-- The 20261126210000 protocol (membership writer: FOR SHARE on the player; archival: check
-- memberships after taking the row lock) relied on READ COMMITTED re-reading: under REPEATABLE
-- READ the archival check used its old snapshot, and a lock-only FOR SHARE never raises a
-- serialization failure. Now the membership writer performs a real (value-preserving) UPDATE of
-- the player row. Archival also updates that row, so the two always conflict on it:
--   * whichever commits second either re-reads the committed row (READ COMMITTED: the archive
--     guard then sees the membership, or the membership guard sees ARCHIVED) or, under
--     REPEATABLE READ / SERIALIZABLE, fails with a serialization failure (SQLSTATE 40001);
--   * no ordering of the two can commit an archived player that holds a membership.
-- Callers must treat 40001 (serialization failure) and 40P01 (deadlock) as "nothing committed":
-- re-plan and retry. The invoking role needs UPDATE on players (the operator role has it).
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION "roster_memberships_player_guard"() RETURNS trigger AS $$
DECLARE
  player_status "PlayerStatus";
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."playerId" IS NOT DISTINCT FROM OLD."playerId" THEN
    RETURN NEW;
  END IF;
  UPDATE "players" SET "updatedAt" = "updatedAt" WHERE "id" = NEW."playerId"
    RETURNING "status" INTO player_status;
  IF player_status = 'ARCHIVED' THEN
    RAISE EXCEPTION 'player % is archived and cannot hold a roster membership', NEW."playerId"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
