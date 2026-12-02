-- AZHL database identities and privileges (runbook azhl-001 §12, azhl-003 §7) — the single,
-- repeatable source of truth; the integration tests apply exactly this file.
--
--   psql "$OWNER_DATABASE_URL" -v web_role=<web login> -v operator_role=<operator login> \
--        -f packages/database/prisma/roles/roster-role-grants.sql
--
-- Three identities:
--   owner     the migration identity: owns every object, runs `prisma:deploy`, the seed and this
--             script. Never used by the web app or by the reviewed CLIs.
--   operator  reviewed CLIs (roster:*, match:*, calendar:reconcile). Writes only what its
--             tooling needs; protocol state and game results change ONLY through the
--             SECURITY DEFINER functions azhl_publish_protocol / azhl_withdraw_protocol.
--   web       the public application: read-only, deny-by-default, public projections only.
-- Both logins must exist, must not be superusers, table owners or members of each other or of
-- the owner, and must not hold TRUNCATE, TRIGGER or REFERENCES (TRUNCATE and trigger disabling
-- bypass the row-level rules). Re-running this script resets both roles to exactly this matrix.

-- ---------------------------------------------------------------------------------------------
-- 0. Deny by default: nothing for PUBLIC, nothing left over for either role
-- ---------------------------------------------------------------------------------------------
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"web_role", :"operator_role";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM :"web_role", :"operator_role";
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM :"web_role", :"operator_role";
REVOKE ALL ON SCHEMA public FROM :"web_role", :"operator_role";
GRANT USAGE ON SCHEMA public TO :"web_role", :"operator_role";

-- ---------------------------------------------------------------------------------------------
-- 1. Web application — read-only public projections
-- ---------------------------------------------------------------------------------------------
-- League structure and published results (no private columns).
GRANT SELECT ON "leagues", "seasons", "teams", "games", "standings", "news_articles" TO :"web_role";
-- Players: the public identity columns only. Never birthDate, birthYear, ageDisplayAuthorized,
-- heightCm, weightKg, measurementSource, measurementsUpdatedAt, archive metadata or legacy columns.
-- (importKey is server-side only: it resolves official portraits and never reaches a DTO.)
GRANT SELECT ("id", "importKey", "fullName", "status", "shoots", "portraitUrl") ON "players" TO :"web_role";
GRANT SELECT ON "roster_memberships", "roster_publications" TO :"web_role";
-- Measurements only through the consent-gated view; protocol data only through the published
-- projections (no drafts, superseded or withdrawn revisions, no imported inputs).
GRANT SELECT ON "public_player_measurements", "public_game_protocols", "public_game_events",
  "public_game_participants" TO :"web_role";
-- Not granted to web: roster_operations, player_identity_repairs, roster_deployment_target,
-- player_measurement_consents, game_protocols, game_events, game_participants, match_operations,
-- _prisma_migrations, and every function.

-- ---------------------------------------------------------------------------------------------
-- 2. Operator — reviewed roster and match tooling
-- ---------------------------------------------------------------------------------------------
GRANT SELECT ON "leagues", "seasons", "teams" TO :"operator_role";
-- Roster (AZHL-001): identity, memberships, operation log, publication gate, target identity.
GRANT SELECT, INSERT, UPDATE ON "players", "roster_memberships", "roster_operations",
  "roster_publications", "roster_deployment_target" TO :"operator_role";
GRANT DELETE ON "roster_memberships" TO :"operator_role";
GRANT INSERT ON "player_identity_repairs" TO :"operator_role";
GRANT USAGE ON SEQUENCE "roster_operations_sequence_seq" TO :"operator_role";
-- Measurements and the append-only consent log (roster:private-metadata).
GRANT SELECT, INSERT ON "player_measurement_consents" TO :"operator_role";
GRANT USAGE ON SEQUENCE "player_measurement_consents_sequence_seq" TO :"operator_role";
-- Games: read everything, change only calendar facts (calendar:reconcile). Status and result
-- columns are written only by the publication functions.
GRANT SELECT ON "games" TO :"operator_role";
GRANT UPDATE ("calendarStatus", "calendarNote", "legacyMatchNumber", "matchNumber", "startTime",
  "startTimeConfirmed", "updatedAt") ON "games" TO :"operator_role";
-- Protocols are imported as DRAFT rows; no UPDATE (lifecycle via the functions below).
GRANT SELECT, INSERT ON "game_protocols", "game_events", "game_participants" TO :"operator_role";
GRANT SELECT, INSERT ON "match_operations" TO :"operator_role";
GRANT USAGE ON SEQUENCE "match_operations_sequence_seq" TO :"operator_role";
-- Standings are recomputed in the publishing transaction; commit-time triggers verify them.
GRANT SELECT, INSERT, UPDATE ON "standings" TO :"operator_role";
-- Functions: publication path, CHECK helpers, verification checks.
GRANT EXECUTE ON FUNCTION "azhl_publish_protocol"(text), "azhl_withdraw_protocol"(text),
  "azhl_int_array_sum"(integer[]), "azhl_int_array_min"(integer[]),
  "azhl_protocol_problems"(text), "azhl_game_problems"(text), "azhl_standings_problems"(text)
  TO :"operator_role";
