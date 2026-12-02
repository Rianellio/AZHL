-- AZHL-003-R2: database-enforced publication integrity, consent correctness and public read
-- projections (independent audit remediation). Additive: 20261203120000 is left unchanged.
-- Design: .claude/match-operations.md §Integrity and §Privileges.

-- ============================================================================================
-- Generated part (prisma migrate diff)
-- ============================================================================================

ALTER TABLE "games" ADD COLUMN     "fixtureKey" TEXT,
ADD COLUMN     "protocolManaged" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "player_measurement_consents" ADD COLUMN     "birthDateAtConsent" DATE,
ADD COLUMN     "fullNameAtConsent" TEXT;

CREATE INDEX "game_events_teamId_idx" ON "game_events"("teamId");
CREATE INDEX "game_participants_teamId_idx" ON "game_participants"("teamId");
CREATE UNIQUE INDEX "games_fixtureKey_key" ON "games"("fixtureKey");
CREATE INDEX "match_operations_protocolId_idx" ON "match_operations"("protocolId");
-- Duplicate consent evidence is refused.
CREATE UNIQUE INDEX "player_measurement_consents_playerId_evidenceReference_key" ON "player_measurement_consents"("playerId", "evidenceReference");

-- ============================================================================================
-- 1. CHECKs without SQL NULL/UNKNOWN bypasses
-- ============================================================================================
-- A CHECK passes when its expression is NULL. Every AZHL-003 rule is re-declared as
-- COALESCE(<rule>, false), and nullable inputs that a rule requires are tested explicitly.

ALTER TABLE "games" DROP CONSTRAINT "games_voided_has_note_chk";
ALTER TABLE "games" ADD CONSTRAINT "games_voided_has_note_chk"
  CHECK (COALESCE("calendarStatus" <> 'VOIDED' OR length(btrim("calendarNote")) > 0, false));
-- A FINAL game always carries a complete result.
ALTER TABLE "games" ADD CONSTRAINT "games_final_has_result_chk"
  CHECK (COALESCE("status" <> 'FINAL'
                  OR ("homeScore" IS NOT NULL AND "awayScore" IS NOT NULL AND "decidedBy" IS NOT NULL),
                  false));

ALTER TABLE "players" DROP CONSTRAINT "players_measurement_source_chk";
ALTER TABLE "players" ADD CONSTRAINT "players_measurement_source_chk"
  CHECK (COALESCE(("heightCm" IS NULL AND "weightKg" IS NULL)
                  OR (length(btrim("measurementSource")) > 0 AND "measurementsUpdatedAt" IS NOT NULL),
                  false));

ALTER TABLE "player_measurement_consents" DROP CONSTRAINT "measurement_consent_evidence_chk";
ALTER TABLE "player_measurement_consents" ADD CONSTRAINT "measurement_consent_evidence_chk"
  CHECK (COALESCE(length(btrim("evidenceReference")) > 0, false));

ALTER TABLE "game_protocols" DROP CONSTRAINT "game_protocols_revision_chk";
ALTER TABLE "game_protocols" ADD CONSTRAINT "game_protocols_revision_chk"
  CHECK (COALESCE("revision" >= 1 AND ("revision" = 1 OR length(btrim("correctionReason")) > 0), false));
ALTER TABLE "game_protocols" ADD CONSTRAINT "game_protocols_required_chk"
  CHECK (COALESCE(length(btrim("source")) > 0 AND length(btrim("version")) > 0
                  AND length(btrim("inputChecksum")) > 0, false));
ALTER TABLE "game_protocols" DROP CONSTRAINT "game_protocols_counts_chk";
ALTER TABLE "game_protocols" ADD CONSTRAINT "game_protocols_counts_chk"
  CHECK (COALESCE(
    "homeScore" >= 0 AND "awayScore" >= 0
    AND ("homeShots" IS NULL OR "homeShots" >= 0) AND ("awayShots" IS NULL OR "awayShots" >= 0)
    AND "homePeriodScores" IS NOT NULL AND "awayPeriodScores" IS NOT NULL
    AND cardinality("homePeriodScores") = 3 AND cardinality("awayPeriodScores") = 3
    AND array_position("homePeriodScores", NULL) IS NULL
    AND array_position("awayPeriodScores", NULL) IS NULL
    AND "azhl_int_array_min"("homePeriodScores") >= 0
    AND "azhl_int_array_min"("awayPeriodScores") >= 0, false));
ALTER TABLE "game_protocols" DROP CONSTRAINT "game_protocols_result_chk";
ALTER TABLE "game_protocols" ADD CONSTRAINT "game_protocols_result_chk"
  CHECK (COALESCE(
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
      AND ("homeShootoutGoals" > "awayShootoutGoals") = ("homeScore" > "awayScore")), false));

ALTER TABLE "game_events" DROP CONSTRAINT "game_events_clock_chk";
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_clock_chk"
  CHECK (COALESCE("period" BETWEEN 1 AND 3
                  AND "gameClockSeconds" BETWEEN ("period" - 1) * 1200 AND "period" * 1200, false));
ALTER TABLE "game_events" DROP CONSTRAINT "game_events_jersey_chk";
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_jersey_chk"
  CHECK (COALESCE(
    ("jerseyNumber" IS NULL OR "jerseyNumber" BETWEEN 1 AND 99)
    AND ("assist1JerseyNumber" IS NULL OR "assist1JerseyNumber" BETWEEN 1 AND 99)
    AND ("assist2JerseyNumber" IS NULL OR "assist2JerseyNumber" BETWEEN 1 AND 99)
    AND ("playerId" IS NOT NULL OR "jerseyNumber" IS NULL)
    AND ("assist1PlayerId" IS NOT NULL OR "assist1JerseyNumber" IS NULL)
    AND ("assist2PlayerId" IS NOT NULL OR "assist2JerseyNumber" IS NULL), false));
ALTER TABLE "game_events" DROP CONSTRAINT "game_events_goal_chk";
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_goal_chk"
  CHECK (COALESCE("type" <> 'GOAL' OR (
    "playerId" IS NOT NULL AND "penaltyMinutes" IS NULL AND "infraction" IS NULL
    AND ("assist2PlayerId" IS NULL OR "assist1PlayerId" IS NOT NULL)
    AND ("assist1PlayerId" IS NULL OR "assist1PlayerId" <> "playerId")
    AND ("assist2PlayerId" IS NULL OR ("assist2PlayerId" <> "playerId"
                                       AND "assist2PlayerId" <> "assist1PlayerId"))), false));
ALTER TABLE "game_events" DROP CONSTRAINT "game_events_penalty_chk";
ALTER TABLE "game_events" ADD CONSTRAINT "game_events_penalty_chk"
  CHECK (COALESCE("type" <> 'PENALTY' OR (
    "penaltyMinutes" IS NOT NULL AND "penaltyMinutes" BETWEEN 1 AND 25
    AND "infraction" IS NOT NULL AND length(btrim("infraction")) > 0
    AND "strength" IS NULL AND "assist1PlayerId" IS NULL AND "assist2PlayerId" IS NULL), false));

-- ============================================================================================
-- 2. Protocol-managed games vs legacy finals
-- ============================================================================================
-- protocolManaged is set (only) by the publication functions below and never cleared. Legacy
-- finals — results recorded without a protocol — keep false and stay exempt from the protocol
-- checks; they are reported by match:verify.
UPDATE "games" g SET "protocolManaged" = true
WHERE EXISTS (SELECT 1 FROM "game_protocols" p
              WHERE p."gameId" = g."id" AND p."state" IN ('PUBLISHED', 'SUPERSEDED', 'WITHDRAWN'));

CREATE FUNCTION "games_protocol_managed_one_way"() RETURNS trigger AS $$
BEGIN
  IF OLD."protocolManaged" AND NOT NEW."protocolManaged" THEN
    RAISE EXCEPTION 'game % is protocol-managed; that can never be cleared', OLD."id"
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "games_protocol_managed_one_way_trg"
  BEFORE UPDATE OF "protocolManaged" ON "games"
  FOR EACH ROW EXECUTE FUNCTION "games_protocol_managed_one_way"();

-- ============================================================================================
-- 3. Consistency checks (shared by publication, commit-time triggers and match:verify)
-- ============================================================================================

-- A protocol's own events must reproduce its period scores, for its game's two teams.
CREATE FUNCTION "azhl_protocol_problems"(p_protocol_id text) RETURNS text[]
LANGUAGE plpgsql STABLE AS $$
DECLARE
  pr record;
  g record;
  side record;
  goals int[];
  problems text[] := '{}';
BEGIN
  SELECT * INTO pr FROM "game_protocols" WHERE "id" = p_protocol_id;
  IF NOT FOUND THEN
    RETURN ARRAY[format('protocol %s does not exist', p_protocol_id)];
  END IF;
  SELECT * INTO g FROM "games" WHERE "id" = pr."gameId";
  FOR side IN
    SELECT * FROM (VALUES (g."homeTeamId", pr."homePeriodScores"),
                          (g."awayTeamId", pr."awayPeriodScores")) v(team, periods)
  LOOP
    SELECT array_agg(COALESCE(x.c, 0) ORDER BY n.p) INTO goals
    FROM generate_series(1, 3) AS n(p)
    LEFT JOIN (SELECT e."period", count(*)::int AS c FROM "game_events" e
               WHERE e."protocolId" = p_protocol_id AND e."type" = 'GOAL' AND e."teamId" = side.team
               GROUP BY e."period") x ON x."period" = n.p;
    IF goals IS DISTINCT FROM side.periods THEN
      problems := problems || format('goal events %s of team %s disagree with period scores %s',
                                     goals, side.team, side.periods);
    END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM "game_events" e WHERE e."protocolId" = p_protocol_id
             AND e."teamId" NOT IN (g."homeTeamId", g."awayTeamId")) THEN
    problems := problems || 'an event belongs to a team that did not play'::text;
  END IF;
  RETURN problems;
END;
$$;

-- A game agrees with its published protocol; a protocol-managed game without one has no result.
CREATE FUNCTION "azhl_game_problems"(p_game_id text) RETURNS text[]
LANGUAGE plpgsql STABLE AS $$
DECLARE
  g record;
  pr record;
  problems text[] := '{}';
BEGIN
  SELECT * INTO g FROM "games" WHERE "id" = p_game_id;
  IF NOT FOUND THEN
    RETURN problems;
  END IF;
  SELECT * INTO pr FROM "game_protocols" WHERE "gameId" = p_game_id AND "state" = 'PUBLISHED';
  IF FOUND THEN
    problems := problems || "azhl_protocol_problems"(pr."id");
    IF NOT g."protocolManaged" THEN
      problems := problems || 'a game with a published protocol must be protocol-managed'::text;
    END IF;
    IF g."status" <> 'FINAL' OR g."calendarStatus" <> 'CONFIRMED' THEN
      problems := problems || format('published protocol but game is %s / %s', g."status", g."calendarStatus");
    END IF;
    IF (g."homeScore", g."awayScore", g."decidedBy", g."homeShootoutGoals", g."awayShootoutGoals",
        g."homeShots", g."awayShots", g."homePeriodScores", g."awayPeriodScores")
       IS DISTINCT FROM
       (pr."homeScore", pr."awayScore", pr."decidedBy", pr."homeShootoutGoals", pr."awayShootoutGoals",
        pr."homeShots", pr."awayShots", pr."homePeriodScores", pr."awayPeriodScores") THEN
      problems := problems || 'game result differs from its published protocol'::text;
    END IF;
  ELSIF g."protocolManaged" THEN
    IF g."status" IN ('FINAL', 'LIVE') OR g."homeScore" IS NOT NULL OR g."awayScore" IS NOT NULL
       OR g."decidedBy" IS NOT NULL THEN
      problems := problems || 'a protocol-managed game without a published protocol has no result'::text;
    END IF;
  END IF;
  RETURN problems;
END;
$$;

-- Independent SQL tally of a season's standings (regular-season FINAL games only) against the
-- materialized rows: GP, regulation/shootout W-L, points 2/2/1/0, GF/GA. Ranks (tiebreakers) are
-- verified by match:verify, not here.
CREATE FUNCTION "azhl_standings_problems"(p_season_id text) RETURNS text[]
LANGUAGE sql STABLE AS $$
  WITH finals AS (
    SELECT * FROM "games"
    WHERE "seasonId" = p_season_id AND "status" = 'FINAL' AND "stage" = 'REGULAR_SEASON'),
  sides AS (
    SELECT "homeTeamId" AS team, "homeScore" AS gf, "awayScore" AS ga, "decidedBy" AS d FROM finals
    UNION ALL
    SELECT "awayTeamId", "awayScore", "homeScore", "decidedBy" FROM finals),
  tally AS (
    SELECT team,
      count(*)::int AS gp,
      count(*) FILTER (WHERE gf > ga AND d = 'REGULATION')::int AS w,
      count(*) FILTER (WHERE gf < ga AND d = 'REGULATION')::int AS l,
      count(*) FILTER (WHERE gf > ga AND d = 'SHOOTOUT')::int AS sow,
      count(*) FILTER (WHERE gf < ga AND d = 'SHOOTOUT')::int AS sol,
      sum(gf)::int AS gf, sum(ga)::int AS ga
    FROM sides GROUP BY team),
  joined AS (
    SELECT COALESCE(s."teamId", t.team) AS team, s."id" IS NOT NULL AS has_row,
      COALESCE(t.gp, 0) AS gp, COALESCE(t.w, 0) AS w, COALESCE(t.l, 0) AS l,
      COALESCE(t.sow, 0) AS sow, COALESCE(t.sol, 0) AS sol, COALESCE(t.gf, 0) AS gf,
      COALESCE(t.ga, 0) AS ga,
      s."gamesPlayed", s."wins", s."losses", s."shootoutWins", s."shootoutLosses",
      s."points", s."goalsFor", s."goalsAgainst"
    FROM (SELECT * FROM "standings" WHERE "seasonId" = p_season_id) s
    FULL JOIN tally t ON t.team = s."teamId")
  SELECT COALESCE(array_agg(format('standings of team %s disagree with the FINAL regular-season games', team)), '{}')
  FROM joined
  WHERE NOT has_row
     OR ("gamesPlayed", "wins", "losses", "shootoutWins", "shootoutLosses", "points",
         "goalsFor", "goalsAgainst")
        IS DISTINCT FROM (gp, w, l, sow, sol, 2 * w + 2 * sow + sol, gf, ga);
$$;

-- Commit-time enforcement for every writer (including the owner): deferred constraint triggers.
CREATE FUNCTION "azhl_match_consistency_trg"() RETURNS trigger AS $$
DECLARE
  game_id text;
  season_id text;
  problems text[];
BEGIN
  IF TG_TABLE_NAME = 'games' THEN
    game_id := COALESCE(NEW."id", OLD."id");
    season_id := COALESCE(NEW."seasonId", OLD."seasonId");
  ELSIF TG_TABLE_NAME = 'standings' THEN
    season_id := COALESCE(NEW."seasonId", OLD."seasonId");
  ELSIF TG_TABLE_NAME = 'game_protocols' THEN
    game_id := NEW."gameId";
  ELSE -- game_events / game_participants
    SELECT p."gameId" INTO game_id FROM "game_protocols" p WHERE p."id" = NEW."protocolId";
  END IF;
  IF game_id IS NOT NULL THEN
    problems := "azhl_game_problems"(game_id);
    IF cardinality(problems) > 0 THEN
      RAISE EXCEPTION 'match data of game % is inconsistent: %', game_id, array_to_string(problems, '; ')
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF season_id IS NULL THEN
      SELECT "seasonId" INTO season_id FROM "games" WHERE "id" = game_id;
    END IF;
  END IF;
  IF season_id IS NOT NULL AND TG_TABLE_NAME IN ('games', 'standings') THEN
    problems := "azhl_standings_problems"(season_id);
    IF cardinality(problems) > 0 THEN
      RAISE EXCEPTION 'standings of season % are inconsistent: %', season_id, array_to_string(problems, '; ')
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "games_consistency_trg"
  AFTER INSERT OR DELETE OR UPDATE OF "status", "homeScore", "awayScore", "decidedBy", "stage",
    "seasonId", "homeTeamId", "awayTeamId", "homeShootoutGoals", "awayShootoutGoals", "homeShots",
    "awayShots", "homePeriodScores", "awayPeriodScores", "protocolManaged", "calendarStatus"
  ON "games" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "azhl_match_consistency_trg"();
CREATE CONSTRAINT TRIGGER "standings_consistency_trg"
  AFTER INSERT OR UPDATE OR DELETE ON "standings" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "azhl_match_consistency_trg"();
CREATE CONSTRAINT TRIGGER "game_protocols_consistency_trg"
  AFTER INSERT OR UPDATE ON "game_protocols" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "azhl_match_consistency_trg"();
CREATE CONSTRAINT TRIGGER "game_events_consistency_trg"
  AFTER INSERT ON "game_events" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION "azhl_match_consistency_trg"();

-- ============================================================================================
-- 4. The single publication path
-- ============================================================================================
-- Operators hold no UPDATE privilege on protocol state or game results (grant script); these two
-- functions are the only way to change them. They lock the protocol and game rows, validate,
-- and write protocol + game in one statement sequence; standings are recomputed by the caller in
-- the same transaction and verified at COMMIT by the triggers above.

CREATE FUNCTION "azhl_publish_protocol"(p_protocol_id text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  pr record;
  g record;
  previous integer;
  problems text[];
  ts timestamp(3) := (now() AT TIME ZONE 'UTC');
BEGIN
  SELECT * INTO pr FROM "game_protocols" WHERE "id" = p_protocol_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'protocol % does not exist', p_protocol_id USING ERRCODE = 'no_data_found';
  END IF;
  IF pr."state" NOT IN ('DRAFT', 'SUPERSEDED') THEN
    RAISE EXCEPTION 'protocol % is %; only a DRAFT or SUPERSEDED revision can be published', p_protocol_id, pr."state"
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO g FROM "games" WHERE "id" = pr."gameId" FOR UPDATE;
  IF g."calendarStatus" <> 'CONFIRMED' THEN
    RAISE EXCEPTION 'game % is %, not CONFIRMED', g."id", g."calendarStatus" USING ERRCODE = 'check_violation';
  END IF;
  problems := "azhl_protocol_problems"(p_protocol_id);
  IF cardinality(problems) > 0 THEN
    RAISE EXCEPTION 'protocol % is inconsistent: %', p_protocol_id, array_to_string(problems, '; ')
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE "game_protocols" SET "state" = 'SUPERSEDED', "supersededAt" = ts
  WHERE "gameId" = pr."gameId" AND "state" = 'PUBLISHED'
  RETURNING "revision" INTO previous;
  UPDATE "game_protocols" SET "state" = 'PUBLISHED', "publishedAt" = ts WHERE "id" = p_protocol_id;
  UPDATE "games" SET
    "status" = 'FINAL', "period" = NULL, "protocolManaged" = true,
    "homeScore" = pr."homeScore", "awayScore" = pr."awayScore", "decidedBy" = pr."decidedBy",
    "homePeriodScores" = pr."homePeriodScores", "awayPeriodScores" = pr."awayPeriodScores",
    "homeShootoutGoals" = pr."homeShootoutGoals", "awayShootoutGoals" = pr."awayShootoutGoals",
    "homeShots" = pr."homeShots", "awayShots" = pr."awayShots", "updatedAt" = ts
  WHERE "id" = pr."gameId";
  RETURN previous;
END;
$$;

CREATE FUNCTION "azhl_withdraw_protocol"(p_protocol_id text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  pr record;
  ts timestamp(3) := (now() AT TIME ZONE 'UTC');
BEGIN
  SELECT * INTO pr FROM "game_protocols" WHERE "id" = p_protocol_id FOR UPDATE;
  IF NOT FOUND OR pr."state" <> 'PUBLISHED' THEN
    RAISE EXCEPTION 'protocol % is not PUBLISHED', p_protocol_id USING ERRCODE = 'check_violation';
  END IF;
  PERFORM 1 FROM "games" WHERE "id" = pr."gameId" FOR UPDATE;
  UPDATE "game_protocols" SET "state" = 'WITHDRAWN', "withdrawnAt" = ts WHERE "id" = p_protocol_id;
  UPDATE "games" SET
    "status" = 'SCHEDULED', "period" = NULL, "protocolManaged" = true,
    "homeScore" = NULL, "awayScore" = NULL, "decidedBy" = NULL,
    "homePeriodScores" = '{}', "awayPeriodScores" = '{}',
    "homeShootoutGoals" = NULL, "awayShootoutGoals" = NULL,
    "homeShots" = NULL, "awayShots" = NULL, "updatedAt" = ts
  WHERE "id" = pr."gameId";
END;
$$;

-- ============================================================================================
-- 5. Protocol rows: no race with publication; historical identities for corrections
-- ============================================================================================
-- Rows go only into a DRAFT revision. FOR SHARE holds the protocol row until COMMIT, so a
-- publication (FOR UPDATE) waits for in-flight inserts and then validates them — or an insert
-- waits for a publication and then sees it is no longer a DRAFT. A player must be on that team
-- this season, or already appear for that team in an earlier revision of the same game (a
-- correction of history survives later roster changes).
CREATE OR REPLACE FUNCTION "game_protocol_rows_guard"() RETURNS trigger AS $$
DECLARE
  g record;
  pids text[];
  pid text;
BEGIN
  SELECT gp."state", gp."gameId", gp."revision", gm."seasonId", gm."homeTeamId", gm."awayTeamId" INTO g
  FROM "game_protocols" gp JOIN "games" gm ON gm."id" = gp."gameId"
  WHERE gp."id" = NEW."protocolId"
  FOR SHARE OF gp;
  IF NOT FOUND OR g."state" <> 'DRAFT' THEN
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
                     AND m."teamId" = NEW."teamId")
       AND NOT EXISTS (SELECT 1 FROM "game_events" e JOIN "game_protocols" p ON p."id" = e."protocolId"
                       WHERE p."gameId" = g."gameId" AND p."revision" < g."revision"
                         AND e."teamId" = NEW."teamId"
                         AND pid IN (e."playerId", e."assist1PlayerId", e."assist2PlayerId"))
       AND NOT EXISTS (SELECT 1 FROM "game_participants" x JOIN "game_protocols" p ON p."id" = x."protocolId"
                       WHERE p."gameId" = g."gameId" AND p."revision" < g."revision"
                         AND x."teamId" = NEW."teamId" AND x."playerId" = pid) THEN
      RAISE EXCEPTION 'player % is not on team % in this season (protocol %)', pid, NEW."teamId", NEW."protocolId"
        USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
-- SECURITY DEFINER: the FOR SHARE row lock requires UPDATE privilege on game_protocols, which the
-- operator deliberately lacks; the guard only reads and locks (search path pinned in §8).

-- ============================================================================================
-- 6. Consent: identity snapshot, deterministic effective decision, fail closed
-- ============================================================================================
-- Every consent row records the date of birth and name it was given for (taken from the player
-- row here, never from the writer). The effective decision is the latest by consent date — a
-- revocation wins a same-day tie — so a late-recorded older grant never overrides a newer
-- revocation. A grant takes effect only while the player's current date of birth and name equal
-- the snapshot and the grantor is eligible for that date of birth; otherwise it is suspended.
CREATE OR REPLACE FUNCTION "measurement_consent_guard"() RETURNS trigger AS $$
DECLARE
  league_today date := (now() AT TIME ZONE 'Asia/Baku')::date;
  p record;
  adult boolean;
BEGIN
  SELECT "birthDate", "fullName" INTO p FROM "players" WHERE "id" = NEW."playerId";
  NEW."birthDateAtConsent" := p."birthDate";
  NEW."fullNameAtConsent" := p."fullName";
  IF NEW."consentDate" IS NULL OR NEW."consentDate" > league_today THEN
    RAISE EXCEPTION 'measurement consent needs a consent date that is not in the future (player %)', NEW."playerId"
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."action" = 'GRANTED' THEN
    IF p."birthDate" IS NULL THEN
      RAISE EXCEPTION 'measurement consent needs a recorded date of birth to establish who may consent (player %)', NEW."playerId"
        USING ERRCODE = 'check_violation';
    END IF;
    adult := p."birthDate" + interval '18 years' <= NEW."consentDate";
    IF adult AND NEW."grantor" IS DISTINCT FROM 'PLAYER' THEN
      RAISE EXCEPTION 'an adult player consents personally (player %)', NEW."playerId"
        USING ERRCODE = 'check_violation';
    END IF;
    IF NOT adult AND NEW."grantor" IS DISTINCT FROM 'PARENT_OR_GUARDIAN' THEN
      RAISE EXCEPTION 'consent for a minor must come from a parent or guardian (player %)', NEW."playerId"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE VIEW "public_player_measurements" AS
SELECT p."id" AS "playerId", p."heightCm", p."weightKg"
FROM "players" p
JOIN LATERAL (
  SELECT c.* FROM "player_measurement_consents" c
  WHERE c."playerId" = p."id"
  ORDER BY c."consentDate" DESC, (c."action" = 'REVOKED') DESC, c."sequence" DESC
  LIMIT 1
) eff ON true
WHERE p."status" = 'ACTIVE'
  AND (p."heightCm" IS NOT NULL OR p."weightKg" IS NOT NULL)
  AND eff."action" = 'GRANTED'
  AND eff."consentDate" <= (now() AT TIME ZONE 'Asia/Baku')::date
  AND p."birthDate" IS NOT NULL
  AND eff."birthDateAtConsent" IS NOT NULL
  AND p."birthDate" = eff."birthDateAtConsent"
  AND eff."fullNameAtConsent" IS NOT NULL
  AND p."fullName" = eff."fullNameAtConsent"
  AND eff."grantor" = CASE WHEN p."birthDate" + interval '18 years' <= eff."consentDate"
                           THEN 'PLAYER'::"ConsentGrantor"
                           ELSE 'PARENT_OR_GUARDIAN'::"ConsentGrantor" END;
ALTER VIEW "public_player_measurements" SET (security_barrier = true);

-- ============================================================================================
-- 7. Public projections of match data (the web role reads only these, never the base tables)
-- ============================================================================================
-- Owner-defined views expose PUBLISHED revisions only, without the imported input, checksum,
-- source or correction reason. Draft, superseded and withdrawn revisions are not reachable.
CREATE VIEW "public_game_protocols" WITH (security_barrier = true) AS
SELECT p."id", p."gameId", p."revision", p."homeScore", p."awayScore", p."decidedBy",
       p."homePeriodScores", p."awayPeriodScores", p."homeShootoutGoals", p."awayShootoutGoals",
       p."homeShots", p."awayShots", p."participantsVerified", p."publishedAt"
FROM "game_protocols" p
WHERE p."state" = 'PUBLISHED';

CREATE VIEW "public_game_events" WITH (security_barrier = true) AS
SELECT e."id", e."protocolId", p."gameId", e."sequence", e."type", e."period", e."gameClockSeconds",
       e."teamId", e."playerId", e."jerseyNumber", e."strength", e."assist1PlayerId",
       e."assist1JerseyNumber", e."assist2PlayerId", e."assist2JerseyNumber", e."penaltyMinutes",
       e."infraction"
FROM "game_events" e JOIN "game_protocols" p ON p."id" = e."protocolId"
WHERE p."state" = 'PUBLISHED';

CREATE VIEW "public_game_participants" WITH (security_barrier = true) AS
SELECT x."id", x."protocolId", p."gameId", x."playerId", x."teamId", x."jerseyNumber", x."role"
FROM "game_participants" x JOIN "game_protocols" p ON p."id" = x."protocolId"
WHERE p."state" = 'PUBLISHED';

-- ============================================================================================
-- 8. Function hardening
-- ============================================================================================
DO $$
BEGIN
  EXECUTE format('ALTER FUNCTION %I."azhl_publish_protocol"(text) SET search_path = %I, pg_temp',
                 current_schema(), current_schema());
  EXECUTE format('ALTER FUNCTION %I."azhl_withdraw_protocol"(text) SET search_path = %I, pg_temp',
                 current_schema(), current_schema());
  EXECUTE format('ALTER FUNCTION %I."game_protocol_rows_guard"() SET search_path = %I, pg_temp',
                 current_schema(), current_schema());
END $$;
REVOKE ALL ON FUNCTION "game_protocol_rows_guard"() FROM PUBLIC;
-- Granted to the operator role explicitly by prisma/roles/roster-role-grants.sql.
REVOKE ALL ON FUNCTION "azhl_publish_protocol"(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION "azhl_withdraw_protocol"(text) FROM PUBLIC;
