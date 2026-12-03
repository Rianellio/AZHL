# ADR-006 — Roster recovery, publication and approved state (AZHL-001-R1)

- **Status:** accepted — implemented on `feature/azhl-001-real-rosters` (not yet deployed)
- **Date:** 2026-11-26
- **Context documents:** [AZHL-001 audit](../../AZHL-001-audit.md) (findings AZHL-001-01…17),
  [ADR-005](./ADR-005-season-roster-membership.md), [player registry](../../.claude/player-registry.md),
  [rollout runbook](../runbooks/azhl-001-roster-rollout.md)

## Context

An independent audit of AZHL-001 found that the implementation worked for the initial import
but was not safe to operate: rollback meant restoring the whole database (losing later game and
news writes), consent-gated ages were served from a shared cache after revocation, private input
could reach CLI diagnostics, a legacy-team cascade could delete permanent identities, archival
could race with a membership written by another client, the fresh-mode bypass skipped review,
copied successor manifests undid approved corrections, and both deployment orders broke.

## Decisions

1. **Roster-only recovery is the default; whole-database restore is disaster recovery only.**
   Every roster operation persists its normalized public input, before/after images of every
   row it changed, and the complete approved roster after it (`roster_operations.input /
changeSet / expectedState`, strict `sequence`). `roster:recover` reverses exactly one
   reviewed operation in one transaction after proving every affected row still holds the
   operation's after-image and that no later live roster operation exists; otherwise a reviewed
   forward repair is required. Created identities are retained (never deleted); a link to a
   legacy row is reversed through an audited identity repair. The log is append-only (trigger).
   A database restore goes to an isolated target first; intervening writes are reconciled
   before any failover.

2. **Import keys stay immutable except through an audited, same-transaction repair row.** The
   identity trigger accepts a key change only when a `player_identity_repairs` row for exactly
   that player and from→to change was inserted by the current transaction. There is no session
   flag or role switch that disables the protection; the audit rows are append-only.

3. **Identity retention and archive safety are database invariants.** Players can't be deleted
   (trigger), a deleted legacy team sets `players.teamId` NULL, memberships and operations
   RESTRICT deletion of their season/team. `ARCHIVED` means "verified demo record": the database
   refuses to archive a player with any membership and refuses memberships for archived
   players, for writers that don't cooperate with the CLI advisory lock. Retired players stay
   `ACTIVE`. (The original `FOR SHARE` lock protocol only held under READ COMMITTED; see the
   AZHL-001-R2 amendment for the isolation-independent rule.)

4. **There is no unreviewed apply.** Every apply needs the PLAN CHECKSUM of a dry-run. Plans
   are bound to a deployment-target identity stored in the database (`roster:target`) and
   named on every command; a clone re-stamped as another environment can't accept a plan
   reviewed for production. CI uses the same plan → apply path. The checksum is a review
   binding, not authorization — operator access and database privileges are.

5. **Successor manifests merge against the previous approved manifest.** Unchanged fields are
   not asserted (approved corrections survive); changed fields apply; a changed field that was
   also corrected since the previous version blocks as a conflict. Verification compares the
   database field by field with the latest approved expected state, and drift blocks imports,
   number batches and publishing.

6. **Publication is an explicit, verified state, and roster reads are uncached.** A per-season
   `roster_publications` row gates every public player surface; anything but `PUBLISHED` —
   including a missing table, i.e. the new app deployed ahead of the migration — renders an
   intentional maintenance state while games/news stay available. Imports and recoveries run
   only in maintenance; publishing verifies first. Roster routes are `force-dynamic` and the
   service has no Data Cache, trading a few uncached queries for deterministic publication.
   This replaces the audited "≤ ~2 minutes" window and the redeploy-to-refresh advice.

7. **Public age display is disabled for the initial release.** Removed from DTOs and pages;
   biography columns are never selected by the web app. Re-enabling requires a consent _and
   revocation_ design that never relies on a cached consent result.

8. **Private operator diagnostics are allowlisted.** CLI errors print a category, a numeric
   position or a Prisma error code — never exception messages, input text, field names from the
   input, paths, or connection details. Operator files must resolve (realpath, links/junctions,
   case-insensitive on Windows) outside the worktree; outputs are created exclusively, never
   overwritten.

## Consequences

- A corrective migration (`20261126210000_player_registry_hardening`) carries the new schema;
  `20261126120000` stays byte-identical because it may be applied to development databases. The
  migration refuses to run if an archived player already holds a membership.
- Databases bootstrapped with the pre-remediation importer have operations without recorded
  approved states; they verify as "can't be verified" until a reviewed adoption (amendment
  below) establishes one — they are never rebuilt or reset.
- The not-found page for missing/archived profiles is still streamed with HTTP 200 (a
  pre-existing framework behaviour of the root `loading.tsx` boundary); it is `noindex` and
  carries no player data, and the release checks verify exactly that rather than a 404.
- Hosting-specific behaviour (CDN caching of dynamic responses, promotion/rollback mechanics,
  the preview override's environment) is not verified by this repository and stays a runbook
  VERIFY item.

## Amendment — AZHL-001-R2 (2026-11-29)

The independent R1 re-audit found four P1 and two P2 defects. Corrective migration
`20261129120000_player_registry_r2` (earlier migrations unchanged) and the tooling now decide:

1. **Identity-repair authorization is bound to the reviewed operation.** The immutable-key
   trigger reads `player_identity_repairs` with the owner's rights (`SECURITY DEFINER`, pinned
   `search_path`), so the documented operator role needs only `INSERT` there. A `BEFORE INSERT`
   trigger accepts a repair row only when it references a `ROSTER_RECOVERY` or `IDENTITY_REPAIR`
   operation written by the same transaction whose change set contains exactly that key change;
   a recovery must revert an operation recorded by an _earlier_ transaction that made the inverse
   change to a pre-existing identity, and a detachment only applies to an identity without
   roster history. The transaction id and timestamp are stamped by the trigger. An operation
   can't be reverted by the transaction that recorded it. Roles and grants are one script,
   `packages/database/prisma/roles/roster-role-grants.sql`, which the tests apply verbatim.
   Residual trust: the operator role can still append operation records by hand; the database
   binds every repair to the append-only log but can't tell the CLI from hand-written SQL under
   the same role.
2. **Next approved state = previous approved state + exactly the reviewed changes.** Imports,
   number batches, recoveries and detachments derive the state they record from the latest
   approved state and their own plan, compare the database with it before COMMIT, and record
   only the rows they wrote in their change set. Existing drift blocks every operation (now
   including detachment and recovery); detachment also requires MAINTENANCE.
3. **Archive invariant for every isolation level.** The membership guard performs a
   value-preserving `UPDATE` of the player row instead of `FOR SHARE`, so archival and
   membership writes always conflict on a real row version: READ COMMITTED re-reads and rejects,
   REPEATABLE READ / SERIALIZABLE fail with 40001. Deadlocks (40P01) remain possible when a
   writer locks players before memberships while another reassigns a membership; PostgreSQL
   aborts one side and nothing invalid commits. Callers treat 40001/40P01 as "nothing written",
   re-plan and retry.
4. **Reviewed adoption of predecessor databases** (`roster:import --adopt`): compares the roster
   field by field with the authoritative manifest plus recorded number batches, lists every
   discrepancy (which blocks) and every fact the manifest doesn't assert (provisional numbers),
   and appends one `ROSTER_ADOPTION` operation carrying the manifest and approved state. No row is
   created, changed or deleted; repeating it is a no-op; successor manifests merge against it.
5. **Upgrade validation of stored birth dates.** The migration stops, naming player ids only,
   if a stored birth date or year is in the future; nothing is replaced or erased.
6. **Report destinations are validated before any output**, so a refused report prints no
   inventory.
