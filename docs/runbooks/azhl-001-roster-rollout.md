# Runbook — AZHL-001 player registry & 2026-27 rosters

Operator procedures for the roster tooling. Background and rules:
[`.claude/player-registry.md`](../../.claude/player-registry.md),
[ADR-005](../adr/ADR-005-season-roster-membership.md),
[ADR-006](../adr/ADR-006-roster-recovery-and-publication.md).

All commands run from the repository root. Every roster command reads `DATABASE_URL` (environment
or `packages/database/.env`) and prints only `host:port/database` — never credentials.
**Every command is a dry-run unless it says `--apply`, and every `--apply` needs the PLAN
CHECKSUM of a reviewed dry-run.** Every command names the deployment target it is meant for
(`--target <name>`); it must match the database's own identity (§2).

> Rehearsed end-to-end (AZHL-001-R1) against disposable local PostgreSQL with the real baseline
> application (3c02b75) and the remediated application as production builds. It has **not** been
> run against staging or production, and nothing hosting-specific (Vercel promotion, CDN, preview
> environments, managed-PostgreSQL roles, backups/PITR) has been verified. Items marked
> **VERIFY** must be checked on the real platform.

Commands below are abbreviated: `roster:<x>` means `pnpm --filter @azhl/database roster:<x>`.

## 1. Fresh local / CI database

```bash
docker compose up -d                                   # or any PostgreSQL; set DATABASE_URL
pnpm --filter @azhl/database prisma:deploy             # committed migrations only
pnpm db:seed                                           # league, season, teams, fixtures, standings — no players
roster:target --set azhl-local --current none          # this database's deployment identity
# Every roster version in order — 2026-27-draft-v1, then its successor 2026-27-draft-v2:
roster:import --target azhl-local --manifest 2026-27-draft-v1 --json /tmp/plan-v1.json   # dry-run; note the PLAN CHECKSUM
roster:import --target azhl-local --manifest 2026-27-draft-v1 --apply --plan <PLAN CHECKSUM>
roster:import --target azhl-local --manifest 2026-27-draft-v2 --json /tmp/plan-v2.json
roster:import --target azhl-local --manifest 2026-27-draft-v2 --apply --plan <PLAN CHECKSUM>
roster:import --target azhl-local --verify
roster:publication --target azhl-local publish --reason "local bootstrap"
```

There is no unreviewed apply (the former `--fresh-database` mode is gone): CI runs exactly this
plan → apply sequence for each version, then verify → publish, on its disposable database
(`.github/workflows/ci.yml`). A successor can only be applied on top of its previous version
(`--manifest` defaults to `2026-27-draft-v1`, the first). Re-running the latest applied version
is a no-op; re-running a superseded version is refused (it no longer describes the roster) and
writes nothing.

## 2. Deployment-target identity

`roster:target` shows the identity; `--set <name> --current <old|none>` stamps it. Every plan
checksum includes it, so a plan reviewed for `azhl-production` cannot be applied anywhere that
identifies otherwise. **Whenever a database is restored or cloned (staging rehearsal, incident
investigation), re-stamp the copy immediately** (`--set azhl-staging --current azhl-production`)
so plans can't cross between them. The identity is a guard against the wrong database, not an
access control (§12).

## 3. Applying the migrations

```bash
pnpm --filter @azhl/database prisma:deploy
```

Never `prisma migrate reset` or `prisma db push` against an existing database. The AZHL-001
migrations are additive for existing data: every player row and id is kept, legacy columns become
nullable, no memberships are created. `20261126210000_player_registry_hardening` refuses to run if
an archived player already holds a membership (resolve that first).
`20261129120000_player_registry_r2` refuses to run if a stored birth date or birth year lies in
the future; its error names the player ids only (never the values). Check beforehand, as the
migration role:

```sql
SELECT id FROM players
WHERE "birthDate" > (now() AT TIME ZONE 'Asia/Baku')::date
   OR "birthYear" > EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Baku')::date);
```

Nothing is invented or erased automatically. The data owner corrects each row under the
data-handling policy — the verified date, or `NULL` when it is unknown — through a reviewed
private-metadata batch (§10) or, for rows without an import key, a reviewed SQL statement. If the
migration already failed, mark it rolled back (`pnpm --filter @azhl/database exec prisma migrate
resolve --rolled-back 20261129120000_player_registry_r2`) after correcting the rows, then deploy
again. The **old** application keeps
working against the migrated database until the roster import (rehearsed); the **new**
application shows its maintenance state on player surfaces until the season is published (it
also does so before the migration exists).

## 4. Dry-run and legacy inventory

```bash
roster:import --target <name>                                   # plan + legacy inventory, writes nothing
roster:import --target <name> --json /path/outside/repo/plan.json
```

The report shows target database and deployment target, league/season, dataset version,
attempt, manifest SHA-256, the **PLAN CHECKSUM**, the fields a successor version changes, counts,
players to create/reconcile/update/archive, memberships, number allocations, conflicts, and the
legacy inventory. It never prints biography values. `--json` reports (production ids and names)
must go to a **new** file outside the worktree (enforced on resolved paths; existing files, links
and junctions are never overwritten).

Any unexplained drift from the last approved roster blocks the plan (§7).

## 5. Reviewing reconciliation (databases with pre-existing players)

```bash
roster:import --target <name> --write-reconciliation-template /path/outside/repo/recon-template.json
```

Edit into a reconciliation file (outside the repository — it contains production ids):

```json
{
  "datasetVersion": "2026-27-draft-v1",
  "season": "2026-27",
  "link": [
    {
      "playerId": "<existing id>",
      "importKey": "azhl-p0005",
      "evidence": "why this row is that person"
    }
  ],
  "archive": [{ "playerId": "<existing id>", "reason": "why this row is demo data" }]
}
```

Rules: every active row without an import key must be linked or archived, or the apply is
blocked. Link only on positive evidence. Known candidates: `Ismail Iusifli` → `azhl-p0005`
(Ismail Yusifli); any `Togrul Rahimov` → `azhl-p0038`; any `Rashid Rahimov` → `azhl-p0050`; any
`Orkhan Kazimov` → **decide per row** between `azhl-p0015` (#7 RW) and `azhl-p0023` (#20 G) using
number/position evidence — never by name. Archive only verified demo records: the database
refuses to archive a player with any roster membership (retired players stay ACTIVE). Re-run the
dry-run with `--reconciliation <file>`.

## 6. Applying a reviewed import

```bash
roster:import --target <name> --apply --plan <PLAN CHECKSUM> --reconciliation /path/outside/repo/recon.json
```

Requires the season to be in MAINTENANCE (§8). The apply re-plans inside an advisory-locked
transaction; if anything changed since the dry-run it refuses (`StalePlanError`) and writes
nothing. Postconditions (manifest acceptance + every planned value) are checked before commit.
The operation records its input, before/after images and the resulting approved roster.
Re-running an applied version is a no-op.

## 7. Verifying

```bash
roster:import --target <name> --verify      # exit 0 = matches the approved roster field by field
```

Compares identity, name, handedness, team, number, number status, position, line, reserve
status and publication eligibility with the latest approved operation's recorded state, and lists
the approved corrections since the last manifest import (e.g. confirmed numbers). Any other
difference is drift: it fails `--verify`, blocks imports and number batches, and blocks
publishing. Fix drift with a reviewed operation (or a recovery), never by hand.

Expected for `2026-27-draft-v2` (current): 55 players — QAR 14 / ULD 14 / GAL 14 / BUT 13;
goaltenders 1/1/1/1; 3 reserves; 46 confirmed and 9 provisional numbers (provisional numbers are
never shown publicly); 0 active rows without an import key. (Historical `2026-27-draft-v1`: QAR 12
/ ULD 13 / GAL 13 / BUT 12; goaltenders 1/1/1/0; 13 confirmed and 37 provisional numbers.)

**Applying v2 to an existing v1 database** (e.g. a published preview):
`roster:publication … maintenance`, then the v2 dry-run and reviewed apply (`--manifest
2026-27-draft-v2`), `--verify`, `roster:publication … publish`. Review that the plan creates
exactly azhl-p0051…p0055, updates no player row and changes only number fields.

## 8. Publication

```bash
roster:publication --target <name>                                  # show state
roster:publication --target <name> maintenance --reason "<why>"     # player surfaces → maintenance
roster:publication --target <name> publish --reason "<why>"         # verifies (§7), then publishes
```

Every public player surface (Home ranking, Players, Profile, Teams, Team, Stats, sitemap) reads
the season's publication state **live on every request** before any roster query; roster reads
are uncached and those routes are dynamic. In MAINTENANCE (also: no row, or the table doesn't
exist yet) they render "Rosters are being updated" and expose no player data; games, standings,
schedule and news stay available. A publish, maintenance switch, number confirmation or archival
is visible on the next request — no cache window, no redeploy. Already-open browser tabs keep what
they rendered until they navigate or reload. **VERIFY** that the host/CDN does not cache dynamic
HTML or RSC responses (the app sends Next's dynamic `no-store` cache headers).

**Pre-publication check.** Run a non-production instance of the new build against the database
with `ROSTER_PUBLICATION_PREVIEW=1` (renders the unpublished roster; ignored when
`VERCEL_ENV=production`; never set it on the public deployment — **VERIFY** your preview
environment). Probe it, then publish and probe the public deployment:

```bash
node apps/web/scripts/probe-public-surface.mjs /path/outside/repo/checks.json
```

The probe fetches each page's HTML and RSC payload and fails on forbidden patterns (synthetic or
known private dates, `azhl-pNNNN` keys, `PROVISIONAL`, the legacy spelling, archived names/ids)
and missing required content (both Orkhan Kazimov profiles, QAR #8, a reserve, an unknown-position
player, all four teams, Stats copy), and checks `noindex` on missing/archived profiles.

**Release check for missing/archived profiles:** they render the not-found page with a robots
`noindex` meta tag and no player data, **with HTTP 200** (the root `loading.tsx` streams before
the page can choose a status — pre-existing behaviour). Monitoring must assert the not-found UI +
noindex + absence of data, never treat HTTP 200 as proof a profile is valid, and never expect 404.

## 9. Confirming jersey numbers later

```json
{
  "version": "2026-27-numbers-001",
  "league": "azhl",
  "season": "2026-27",
  "updates": [{ "importKey": "azhl-p0001", "number": 10 }]
}
```

```bash
roster:numbers /path/to/numbers.json --target <name>                         # dry-run: displacements
roster:numbers /path/to/numbers.json --target <name> --apply --plan <checksum>
```

Allowed while published. Each batch version applies once; confirmed-vs-confirmed conflicts are
rejected; swaps are atomic. Every number held by any membership of the team (archived, unkeyed,
outside the batch) is reserved — asserting one is an explicit conflict. Approved numbers survive
later manifest versions unless a version explicitly changes them (a conflicting change blocks).

## 10. Private biography metadata

```json
{
  "version": "2026-27-private-001",
  "league": "azhl",
  "season": "2026-27",
  "players": [
    { "importKey": "azhl-pNNNN", "birthDate": "YYYY-MM-DD", "ageDisplayAuthorized": false }
  ]
}
```

```bash
roster:private-metadata /path/outside/repo/private.json --target <name>            # dry-run
roster:private-metadata /path/outside/repo/private.json --target <name> --apply
```

The file must resolve outside the repository (links/junctions followed). Every listed player must
be on the named season's roster (checked under row locks); biography belongs to the permanent
identity across seasons. Output and errors contain import keys, positions and field names only —
never values, input text, field names from the file, paths or database messages. **Public age
display is disabled for this release** whatever `ageDisplayAuthorized` says. Delete the file from
the operator machine afterwards per the league's data-handling policy.

## 11. Recovery — roster-only by default

A failed apply writes nothing. For a roster operation that **succeeded but was wrong** (failed
publication, failed post-import verification, wrong reconciliation, wrong number batch):

```bash
roster:publication --target <name> maintenance --reason "<incident>"
roster:recover --target <name> --operation <sequence>                       # dry-run: what is restored
roster:recover --target <name> --operation <sequence> --apply --plan <checksum> --reason "<incident>"
roster:import --target <name> --verify
```

Recovery reverses exactly that operation from its recorded before/after images in one
transaction, touching only identity fields of players, roster memberships, the operation log and
identity-repair audit rows. Games, results, schedules, standings, news, seasons, teams and
biography fields are never written (rehearsed: a game result and a news article written after the
import were byte-identical after recovery). It refuses when a later roster operation exists
(revert that first, newest first) or when any affected row changed since the operation (then
apply a **reviewed forward repair** — a new manifest version or number batch — instead of
restoring older values). Identities are never deleted: players the operation created are kept
(without memberships they're not public, and a corrected re-apply reuses them, so their profile
URLs stay valid); a link made to a legacy row is reversed through an audited identity repair.
Afterwards re-apply the corrected plan (same version → next attempt) and publish (§8).

**Wrong import key on an identity without roster history** (e.g. a key created where a legacy row
should have been linked): `roster:recover --target <name> --detach-identity <playerId>` (dry-run,
then `--apply --plan … --reason …`). Only for a keyed player with no memberships in any season,
only in MAINTENANCE, and only when the roster matches its approved state; recorded as an
IDENTITY_REPAIR operation plus an append-only `player_identity_repairs` row.

Recoveries and detachments record the roster approved before the reverted operation (or the
current approved roster) as the next approved state, never the database contents: any other
drift blocks them — repair it with a reviewed operation first.

**Whole-database restore / PITR is disaster recovery, not roster rollback.** It discards every
write since the restore point. If it is ever needed: restore into an **isolated** target, re-stamp
its identity (§2), investigate there, reconcile every intervening write (results, schedule changes,
news, roster operations) and only then plan a production failover. **VERIFY** the provider's
backup/PITR capability and retention before the rollout.

## 12. Privileges (database-enforced guarantees)

The retention, archive-safety, append-only and identity rules are database triggers and
constraints, so they hold for any writer — but `TRUNCATE`, trigger disabling and
`session_replication_role` bypass row triggers. Therefore:

The grants are one script — `packages/database/prisma/roles/roster-role-grants.sql`, applied
verbatim by the integration tests — run as the migration role after `prisma:deploy`:

```bash
psql "<migration-role URL>" -v web_role=<web role> -v operator_role=<operator role>      -f packages/database/prisma/roles/roster-role-grants.sql
```

Since AZHL-003-R2 the script is **deny-by-default** and resets both roles on every run; the
complete matrix (roster + match tables) is in
[`.claude/match-operations.md` §Privileges](../../.claude/match-operations.md#privileges). In short:

- **web application role:** column-level `SELECT` on `players` (`id`, `importKey`, `fullName`,
  `status`, `shoots`, `portraitUrl` only — never biography, measurement, archive or legacy
  columns); `SELECT` on `roster_memberships`, `roster_publications` and the league tables;
  measurements only through `public_player_measurements` and match data only through the
  published projections. No `roster_operations`, `player_identity_repairs`,
  `roster_deployment_target`, consent log, base protocol tables or functions;
- **operator role:** `SELECT` on `leagues`, `seasons`, `teams`; `SELECT, INSERT, UPDATE` on
  `players`, `roster_memberships`, `roster_operations`, `roster_publications`,
  `roster_deployment_target`; `DELETE` on `roster_memberships` only (recovery); `INSERT` (only)
  on `player_identity_repairs`; `USAGE` on the `roster_operations_sequence_seq` sequence; plus the
  match grants (azhl-003 runbook §7); no `TRUNCATE`, `TRIGGER` or `REFERENCES`; not a superuser,
  not a table owner, not a member of the owner or of the web role;
- **migration role (owner):** owns every object; used only for `prisma:deploy`, the seed and the
  grant script.

Identity repairs: the identity rules run with the owner's rights, so the operator needs no
`SELECT` on `player_identity_repairs`. A repair row is accepted only inside the reviewed recovery
or detachment that performs it (same transaction, matching recorded change sets); a row on its
own, or one for a fabricated or same-transaction "reverted" operation, is refused, and a key
can't change without one. The operator role can still append operation records by hand — the
log is append-only and every repair is bound to it, but the database can't tell the CLI from
hand-written SQL under the same role, so keep operator credentials to the reviewed tooling.

Concurrency: the archive rule holds under READ COMMITTED, REPEATABLE READ and SERIALIZABLE. A
writer that conflicts with an archival (or with a membership write) is aborted with a
serialization failure (SQLSTATE 40001); locking players before memberships while another writer
reassigns a membership can deadlock (40P01) and PostgreSQL aborts one side. Both mean nothing was
committed: re-plan and retry. The roster CLIs run READ COMMITTED under the roster advisory lock.

**VERIFY** the actual roles on the hosting provider and enumerate every client that writes
player data before the rollout.

## 13. Adopting a database imported before approved states existed

A database imported by the original AZHL-001 tooling (before
`20261126210000_player_registry_hardening`) keeps all its players, memberships and operations
through the migrations, but `--verify` reports that the import "predates recorded approved
states" and publishing is blocked. Never reset it or re-import it; adopt it after review:

```bash
roster:import --target <name> --adopt                                          # dry-run
roster:import --target <name> --adopt --apply --plan <PLAN CHECKSUM> --reason "<why>"
roster:import --target <name> --verify
roster:publication --target <name> publish --reason "<why>"
```

The dry-run compares the roster field by field with the authoritative manifest (the recorded
import must have exactly its version and checksum) plus every recorded number batch after it,
and prints each **discrepancy** (any one blocks the adoption — fix it with a reviewed operation
first) and each **fact the manifest doesn't assert** (provisional numbers allocated by the
importer, handedness the manifest leaves open) for the reviewers to confirm. Two people review
it. The apply needs MAINTENANCE and the reviewed checksum, writes no roster row, and appends one
`ROSTER_ADOPTION` operation recording the manifest and the approved roster; later imports, number
batches and recoveries build on it. Repeating `--adopt` on an adopted database is a no-op.

---

# Production cutover (do not run without separate authorization)

Simplest verifiably safe sequence: a short **roster-only maintenance window**. Games, schedule and
news stay available throughout.

1. **Recovery prerequisites.** Confirm a restorable backup/PITR exists (**VERIFY**), that the
   operator role and privileges match §12, and rehearse steps 2–11 on an isolated restored copy
   (re-stamped as staging, §2) with the real reconciliation file. Keep the dry-run outputs.
2. **Activate the maintenance surface.** Deploy and promote the new application. Its player
   surfaces show maintenance (no publication row exists; before the migration the table doesn't
   exist either) — it never serves an accidental empty roster. From here on, never route traffic
   back to the old application once step 5 has run: it can't read the imported roster (Prisma
   P2032 on new players) and would list archived demo rows (rehearsed).
3. **Freeze roster mutations.** No other roster writers; imports and recoveries also refuse to
   run unless the season is in MAINTENANCE.
4. **Apply the reviewed migrations** (§3). If Prisma records a failed migration, inspect the
   actual schema before resolving it and stop the cutover.
5. **Stamp, review and apply the roster operation** (§2, §4–§6). Two people review the dry-run:
   counts, every link and archive entry, allocations, conflicts (must be 0), unexpected records —
   matching the rehearsal. A refused apply (`StalePlanError`, blocker, failure) writes nothing;
   re-review.
6. **Verify the committed roster** (§7) — must exit 0.
7. **Prepare the application against the valid data** — the already-deployed build reads live
   data; no rebuild is needed for the roster itself.
8. **Verify HTML and RSC before publishing** on a preview instance (§8) with the probe.
9. **Publish** (§8, verifies again) — there are no roster caches to invalidate.
10. **Traffic** is already on the new application; probe the public deployment immediately.
11. **Maintenance ends with the publish.** If the public probe fails: `roster:publication
maintenance` (instant), then fix forward or recover (§11).

**Failure handling:** a failed migration, import or verification leaves the maintenance surface
in place; a failed deployment of the new application leaves the old one serving only if the
roster import (step 5) hasn't run — after it, the only valid fallback is the new application in
maintenance. Reverting a Git commit never reverses database changes; database recovery is §11.
