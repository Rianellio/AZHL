-- AZHL-001 database roles for the player registry (runbook §12) — the single source of truth for
-- the documented privileges; the integration tests apply exactly this file.
--
--   psql "$MIGRATION_ROLE_DATABASE_URL" -v web_role=<web role> -v operator_role=<operator role> \
--        -f packages/database/prisma/roles/roster-role-grants.sql
--
-- Run it as the migration (owner) role after `prisma:deploy`. Both roles must already exist, must
-- not be superusers or table owners, and must not hold TRUNCATE, TRIGGER or REFERENCES on these
-- tables (TRUNCATE and trigger disabling bypass the row-level rules). The identity-repair rules
-- run with the owner's rights, so the operator needs no SELECT on player_identity_repairs to
-- complete a recovery, and an INSERT there is accepted only as part of a reviewed recovery or
-- identity repair recorded in the same transaction.
--
-- Scope: the player-registry tables only. The web role's read access to the league tables
-- (games, standings, news, …) is granted separately and is unchanged by AZHL-001.

GRANT USAGE ON SCHEMA public TO :"web_role", :"operator_role";

-- Web application: read-only (AZHL-001 has no public write path).
GRANT SELECT ON "players", "roster_memberships", "roster_operations", "roster_publications",
  "roster_deployment_target", "player_identity_repairs" TO :"web_role";

-- Roster operator (roster:* CLIs): reads league structure, writes roster rows through the
-- reviewed tooling only.
GRANT SELECT ON "leagues", "seasons", "teams" TO :"operator_role";
GRANT SELECT, INSERT, UPDATE ON "players", "roster_memberships", "roster_operations",
  "roster_publications", "roster_deployment_target" TO :"operator_role";
GRANT DELETE ON "roster_memberships" TO :"operator_role";
GRANT INSERT ON "player_identity_repairs" TO :"operator_role";
GRANT USAGE ON SEQUENCE "roster_operations_sequence_seq" TO :"operator_role";
