# Runbook — AZHL-003 match data, calendar reconciliation & measurements

Operator procedures for match protocols, the calendar and player measurements. Background and
rules: [`.claude/match-operations.md`](../../.claude/match-operations.md). Roster procedures and
the deployment-target identity: [the AZHL-001 runbook](./azhl-001-roster-rollout.md).

Commands run from `packages/database` (`pnpm <script>`) or from the root with
`pnpm --filter @azhl/database <script>`. Every command reads `DATABASE_URL` and prints only
`host:port/database`. **Every write is a dry-run first; `--apply` needs the PLAN CHECKSUM of the
reviewed dry-run** (stale plans are refused), and every command names `--target <name>`, which must
equal the database's identity (`roster:target`). Writes take the match advisory lock and run in
one transaction.

> Rehearsed on the local Docker database (`azhl-local`, PostgreSQL 16.15) and in the integration
> suites on PostgreSQL 18.1 (Neon's version). **Not run against Neon/production.**

## 1. Order for a database

```bash
pnpm --filter @azhl/database prisma:deploy        # adds 20261203120000_match_events_statistics
# Existing database with the superseded 36-fixture calendar only:
calendar:reconcile src/matches/data/2026-27-calendar-001.json --target <name>
calendar:reconcile src/matches/data/2026-27-calendar-001.json --target <name> --apply --plan <checksum>
pnpm db:seed                                       # confirmed calendar only; adopts, never deletes
# Rosters (AZHL-001 runbook): v1 → v2 → numbers batch 2026-27-numbers-001, --verify, publish
match:import  src/matches/data/protocols/2026-27-reg-qar-uld-20261201-v1.json --target <name>
match:import  …same file… --target <name> --apply --plan <checksum>
match:publish …same file… --target <name>
match:publish …same file… --target <name> --apply --plan <checksum>
match:verify --target <name>
```

A **fresh** database (e.g. Neon) needs no `calendar:reconcile`: the seed creates the confirmed
calendar (since Production QA Patch 1: all 24 regular-season fixtures; only the 2026-12-01 opener
has a confirmed time). The protocol needs the QARTAL numbers confirmed by roster v2 (the
import blocks on any number that isn't the player's confirmed number).

Expected after the Dec 1 protocol: game FINAL 5–4 (regulation), periods 2–2 / 3–1 / 0–1, shots
29–15; 9 goals, 11 assists, 20 points, 1 penalty (2 PIM), 1 power-play goal; standings QAR 1 GP
2 pts (GF 5 / GA 4), ULD 1 GP 0 pts, GAL/BUT 0 GP. `match:verify` → OK.

## 2. Calendar

Dry-run lists every row with its action and every **untouched** row of the season; review both.
The plan blocks when an entry's date/teams don't match the row (the file describes a different
fixture) or when a voided/unconfirmed row has a result or protocol. Re-running an applied version
is `ALREADY_APPLIED`. To confirm a future fixture: add it to the season calendar in
`packages/database/src/season-calendar.ts` (date + teams; `start` only once the league announces the
face-off time) and run the seed — the calendar is validated first, and an existing `UNCONFIRMED`
row with the same teams and Baku date is adopted (same id). Before importing a protocol for a
time-TBA game, add its confirmed `start` and re-run the seed (`match:import` matches the exact
start time). Never invent dates, times or match numbers.

**Production QA Patch 1 (2026-12-03) — applying the 24-game calendar.** Owner identity (the seed
is an owner operation, like `prisma:deploy`):

```bash
pg_dump … > pre-qa-patch-1.dump                  # backup first
pnpm --filter @azhl/database prisma:seed          # validates, adopts/creates, never deletes
match:verify --target <name> --expected src/matches/data/expected/2026-27-regular-season.expected.json
```

Expected: 24 `CONFIRMED` regular-season fixtures with a `fixtureKey`, all at 21:45 Asia/Baku
(17:45 UTC, `startTimeConfirmed = true`) at the one confirmed venue; the opener unchanged (FINAL 5–4);
`seasons.startDate` = 2026-12-01; standings unchanged; `match:verify` OK. Re-running is a no-op.
Rollback: restore the dump (no other write path is involved).

## 3. Protocols

- **New game:** write the protocol file (public facts only — import keys, numbers worn, `ref` as
  the source spells the name), `participants: null` unless the source has an official lineup.
  Dry-run shows totals and blockers; apply creates a DRAFT; publish makes it official.
- **Correction:** copy the file, new `version`, set `correctionReason`, fix the facts; import
  (revision n+1) and publish — the old revision becomes SUPERSEDED. To go back, publish the old
  file again.
- **Withdraw** (result must disappear): `match:publish <file> --withdraw --reason "<why>"` → the
  game returns to SCHEDULED without a result; standings are recomputed. A withdrawn revision can't
  be republished; import a corrected revision.
- **Friendlies:** fixture with `stage: PRESEASON`, `calendarStatus: CONFIRMED` (seed calendar), then
  the same import/publish. They never touch standings or regular-season statistics.

## 4. Measurements and consent

Private data: the file lives **outside the repository** (the CLI refuses a path inside it) and
values are never printed. Format (all fields optional per player; omitted = unchanged, null =
cleared):

```json
{
  "version": "2026-27-private-002",
  "league": "azhl",
  "season": "2026-27",
  "measurementSource": "<where the values come from>",
  "players": [
    { "importKey": "azhl-pNNNN", "heightCm": 180, "weightKg": 80 },
    {
      "importKey": "azhl-pNNNN",
      "birthDate": "YYYY-MM-DD",
      "measurementConsent": {
        "action": "GRANTED",
        "grantor": "PLAYER",
        "consentDate": "YYYY-MM-DD",
        "evidenceReference": "<form id>"
      }
    },
    {
      "importKey": "azhl-pNNNN",
      "measurementConsent": {
        "action": "REVOKED",
        "consentDate": "YYYY-MM-DD",
        "evidenceReference": "<ref>"
      }
    }
  ]
}
```

```bash
roster:private-metadata /path/outside/repo/file.json --target <name>          # dry-run: keys + field names
roster:private-metadata /path/outside/repo/file.json --target <name> --apply
```

A grant needs the player's recorded date of birth; an adult grants personally (`PLAYER`), a minor
only through `PARENT_OR_GUARDIAN` (plan blocker + DB trigger). Revocation hides the values on the
next request. **Never record consent without the signed/recorded evidence the reference points to.**

## 5. Verification

The seed, `calendar:reconcile` and publication share the match advisory lock; the seed keys each
confirmed fixture (`games.fixtureKey`, unique), so concurrent seeds can't duplicate a fixture.
A correction may reference a player exactly as an earlier revision of the same game recorded
them (same identity, team and number worn) even after transfers or number changes; any other
reference is resolved against today's roster and listed as `REVIEW new identity` in the dry-run.

```bash
match:verify --target <name>                 # protocols ↔ games ↔ standings
roster:import --target <name> --verify       # roster unchanged by match operations
```

Public checks: `/schedule` and `/api/v1/schedule` list only CONFIRMED fixtures; a voided game's URL
renders not-found (HTTP 200, noindex — same pattern as missing profiles); the game page shows goals
and penalties of the published revision only; profiles show measurements only with consent.

## 6a. Commit-time integrity (AZHL-003-R2)

Protocol state and game results change only through `azhl_publish_protocol` /
`azhl_withdraw_protocol` (the operator has no UPDATE on either). Deferred constraint triggers
check, at COMMIT, for every writer including the owner: a published protocol's events add up to
its period scores, the game carries exactly its published result (a protocol-managed game
without one has no result), and the standings tally (GP, W/L, SO W/L, points, GF/GA) matches the
FINAL regular-season games. Legacy finals (results without a protocol, `protocolManaged = false`)
are allowed and reported by `match:verify`; record one only as the owner, with standings
recomputed in the same transaction.

**Prisma hazard:** an interactive `prisma.$transaction(async tx => …)` resolves even when the
database refuses its COMMIT (the data is rolled back, but the caller sees success). Every writer
here runs `SET CONSTRAINTS ALL IMMEDIATE` as its last statement, so violations surface inside the
transaction. Any new writer that touches games, standings or protocol rows must do the same (or use
a batch `$transaction([...])`, which does report COMMIT errors).

`match:verify --expected src/matches/data/expected/2026-27-regular-season.expected.json` compares
the database with hand-written expected values via raw SQL tallies (never the statistics engine).
Ranks use the regulation tiebreakers; the final **lottery tiebreaker is an unresolved regulation
requirement** — there is no way to record the league's draw yet, so equal teams fall back to
alphabetical order.

## 6. Rollback

- **One protocol:** withdraw it (§3) or publish the previous revision. Rows are never deleted — the
  revisions and `match_operations` keep the full history.
- **Calendar reconciliation:** not reversible by a command (deliberately — it records a league
  decision). Restore from backup if it was applied to the wrong database, or apply a newer
  reconciliation version.
- **Measurements:** set values to `null` / record a REVOKED consent with a new private-metadata
  version.
- **Whole AZHL-003 local update:** stop the web app, restore the pre-AZHL-003 backup
  (`pg_restore --clean --if-exists`, backup directory outside the repository), then run the
  AZHL-002-era code. The migration has no down script: on a database that must keep newer data,
  never drop the tables by hand — restore into an isolated database and reconcile.

## 7. Database identities (production)

Three identities (`.claude/match-operations.md` §Privileges):

```bash
# 1. owner (direct, unpooled): schema + bootstrap
DATABASE_URL="<owner URL>" pnpm --filter @azhl/database prisma:deploy
DATABASE_URL="<owner URL>" pnpm db:seed
psql "<owner URL>" -v web_role=<web login> -v operator_role=<operator login> \
     -f packages/database/prisma/roles/roster-role-grants.sql
# 2. operator (direct): every reviewed CLI — roster:*, calendar:reconcile, match:*
DATABASE_URL="<operator URL>" pnpm --filter @azhl/database match:verify --target <name>
# 3. web (pooled): the deployed application's DATABASE_URL, build and runtime
```

Prisma reads a single `DATABASE_URL`, so bind the right identity on every invocation; never put the
owner or operator URL into the hosting platform's environment. Re-run the grant script after
every migration (it resets both roles to the documented matrix). Rehearsed on PostgreSQL 18.1:
clean install, upgrade from the audited release candidate, injected migration failure + recovery.
