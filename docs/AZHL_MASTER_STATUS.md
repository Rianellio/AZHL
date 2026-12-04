# AZHL_MASTER_STATUS.md — Data & Migration Status

The operational snapshot for the move to the new infrastructure: what the local database holds,
which official data has been reconciled, what is blocked on an operator decision, and what remains
before production. [PROJECT_STATE.md](./PROJECT_STATE.md) is the product/phase snapshot; this page
is the data and rollout one. It never contains passwords, tokens or connection strings.

_Last verified against the repository and the local database: 2026-12-03 (AZHL-003-R3 release patch).
Neon production verified 2026-12-03 (bootstrap, identities, public data replay — see below)._

---

## Infrastructure ownership

| Component                                  | State                                                                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| GitHub repository `alt-f6/AZHL` (public)   | Canonical; branch heads verified. The local clone's `origin` URL still names the previous owner (GitHub redirects) — update it locally.    |
| Domain `azhlofficial.com`                  | Transferred.                                                                                                                               |
| Cloudflare DNS                             | Transferred and verified. Unchanged.                                                                                                       |
| Cloudflare R2 bucket `azhl-portraits-prod` | Holds the 27 approved portraits (AZHL-004). Unchanged.                                                                                     |
| Neon PostgreSQL 18 project                 | Migrated, seeded, identities + grants applied, public 2026-27 data replayed and verified (see [Neon production](#neon-production-status)). |
| Vercel deployment                          | Pending. Nothing deployed.                                                                                                                 |
| Legacy production website                  | Operational and untouched.                                                                                                                 |

## Neon production status

Project `azhl-production`, branch `production`, Frankfurt (eu-central-1), PostgreSQL **18.7**,
deployment target **`azhl-production`**. Verified 2026-12-03, server-side (project/endpoint id,
database, role, version) before every write phase. Endpoint hosts and credentials are deliberately
not recorded here.

| Step (runbook)                                                   | Result                                                                                                                                                                     |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner: `prisma:deploy` (azhl-003 §7)                             | 8/8 migrations applied on an empty schema; none failed or rolled back                                                                                                      |
| Owner: `db:seed`                                                 | 1 league, 1 season, 4 teams, 4 standings rows, 1 CONFIRMED fixture; 0 players                                                                                              |
| Owner: logins `azhl_operator`, `azhl_web` (SQL `CREATE ROLE`)    | LOGIN only — no superuser/createrole/createdb/replication/bypassrls, NOINHERIT, **no role memberships** (not in `neon_superuser`); SCRAM-SHA-256; random 256-bit passwords |
| Owner: `roster-role-grants.sql` (azhl-001 §12), unmodified file  | applied in one transaction, `ON_ERROR_STOP`                                                                                                                                |
| Operator: `roster:target --set azhl-production --current none`   | stamped                                                                                                                                                                    |
| Effective privileges with the real logins                        | **92/92** checks pass (web via the pooled endpoint, operator direct; statements mirror `hardening.integration.test.ts`)                                                    |
| Operator: roster v1 → v2 → `2026-27-numbers-001`                 | plans `96dd7a523f640d82` / `633424daaf5ae52d` / `993c8c07503789e2` reviewed and applied; 0 conflicts, 0 legacy rows                                                        |
| Operator: `roster:import --verify` → publish                     | OK (55 memberships, approved operation #3) → **PUBLISHED**                                                                                                                 |
| Operator: Dec 1 protocol import → publish                        | plans `4552ea4a4af70bd2` / `70137b27ba0c95e0`; revision 1 PUBLISHED                                                                                                        |
| Operator: `match:verify --expected …` / `roster:import --verify` | OK / OK                                                                                                                                                                    |

Privilege checks (real statements, every mutation `WHERE false` or rolled back): web reads only
the league tables, roster memberships/publications, the six public player columns and the
`public_*` projections; every private player column, `SELECT *` on players, the consent log, audit
and target tables, base protocol tables and `_prisma_migrations` are denied, as are all writes,
DDL, `TRUNCATE` and the publication functions. The operator cannot update protocol state, game
results/status/`protocolManaged`, events, or delete/truncate games, protocols, standings, players,
operation or consent logs; cannot disable triggers, set `session_replication_role` or create
objects. Neither login is a member of the other, of the owner or of `neon_superuser`, owns any
object, or has `CREATE` on the schema or database, or `TRUNCATE`/`TRIGGER`/`REFERENCES` anywhere.

| Count (production)                                    | Value                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------- |
| Players (all / ACTIVE / without import key)           | 55 / 55 / 0                                                               |
| Roster memberships / confirmed / provisional numbers  | 55 / 47 / 8                                                               |
| Teams / games                                         | 4 / 1 (CONFIRMED, REGULAR_SEASON, FINAL)                                  |
| 2026-12-01 QAR–ULD                                    | 5–4 regulation, periods 2–2 / 3–1 / 0–1, shots 29–15                      |
| Goals / assists / points / penalties (PIM) / PP goals | 9 / 11 / 20 / 1 (2) / 1 — read through the web login's public projections |
| Standings                                             | QAR 1 GP 2 pts (5–4), ULD 1 GP 0 pts, GAL/BUT 0 GP                        |
| Roster operations / match operations                  | 3 / 2                                                                     |
| Measurements, consents, birth data                    | **0** — private metadata not imported                                     |

**Why 55 players, not 118:** the local database's 118 rows include 63 archived pre-registry
legacy/demo records (118 all / 55 ACTIVE). A fresh database receives only the 55 manifest identities, and
the obsolete 35-fixture calendar never existed there; `calendar:reconcile` was not needed.

**Credentials:** generated locally, never printed or written to the repository; the operator
(direct) and web (pooled) URLs are stored DPAPI-encrypted (current Windows user only) on the
operator workstation, with a loader that sets `DATABASE_URL` for one shell session. The owner URL
stays only in the operator's shell environment. Neon accepts plaintext `PASSWORD` only (a
pre-hashed SCRAM verifier is refused by its control plane); it is sent over TLS.

**Backup & recovery:**

- Logical backup taken after the replay (`pg_dump -Fc`, SHA-256 recorded) in the operator backup
  directory outside the repository; restored into an isolated local PostgreSQL 18 cluster,
  re-stamped `azhl-restore-rehearsal` (runbook §2): `roster:import --verify` OK,
  `match:verify --expected` OK; players / memberships / confirmed / migrations / triggers /
  published protocols identical to production (55 / 55 / 47 / 8 / 22 / 1).
- **Neon dumps are not directly restorable to vanilla PostgreSQL:** they carry Neon-only column
  options (`SET (pg_attver=…)`, 215 statements). Restore to vanilla PostgreSQL via
  `pg_restore -f` + removing those statements; restoring into a Neon branch needs no change.
- **Not yet verified (console required):** the project's history window (instant-restore
  retention) and a restore into an isolated Neon branch. Private measurements stay unimported
  until both are confirmed.

## Local database status

Docker `azhl-postgres` (PostgreSQL **16.15**), deployment target `azhl-local`, 2026-27 roster
**PUBLISHED**. Eight migrations applied (AZHL-003: `20261203120000_match_events_statistics`;
AZHL-003-R2: `20261204120000_azhl003_r2_hardening`, additive; AZHL-003-R3:
`20261205120000_azhl003_r3_protocol_insert_guard`, additive insert-only trigger); no schema drift.
R3 was applied after a pre-R3 backup; protocol, game and standings fingerprints are identical
before and after, `match:verify --expected` and `roster:import --verify` → OK. Backups (custom
format, SHA-256, restore-tested) are in the operator backup directory outside the repository:
pre-AZHL-002, pre-AZHL-003, pre-AZHL-003-R2 and pre-AZHL-003-R3. After R2 the fixture, legacy-number, status and
player-identity fingerprints equal the pre-R2 backup exactly; the opener carries the stable key
`2026-27:REGULAR_SEASON:2026-12-01:QAR-ULD` and is protocol-managed.

| Count                                         | Before AZHL-002 | After AZHL-002 |        After AZHL-003 |
| --------------------------------------------- | --------------: | -------------: | --------------------: |
| Players (all / ACTIVE)                        |        118 / 55 |       118 / 55 |              118 / 55 |
| Roster memberships / confirmed numbers        |         55 / 46 |        55 / 47 |               55 / 47 |
| Roster operations                             |               2 |              3 | 4 (+private metadata) |
| Games (CONFIRMED / UNCONFIRMED / VOIDED)      |              30 |             36 |          36 (1/23/12) |
| FINAL games / standings points awarded        |           0 / 0 |          0 / 0 |                 1 / 2 |
| Protocols / events / verified participants    |               — |              — |            1 / 10 / 0 |
| Match operations (audit log)                  |               — |              — |                     3 |
| Players with measurements / consents / public |               — |              — |            12 / 0 / 0 |

## Roster reconciliation status

Unchanged since AZHL-002, now with the league's decisions recorded: the disputed measurement
record is attributed to one identified player (kept in the private operator file only); Orkhan Kazimov #7 (azhl-p0015, RW) and #20 (azhl-p0023, G) stay two
identities; canonical spellings stay as stored; the six players absent from the championship sheets
(QAR Nasibov, Mutallimov, Amirbayov; ULD Matyushenko, Ramal Mammadov, Karimov) keep their
registration status. `roster:import --verify` → OK.

## Calendar reconciliation

League decision (AZHL-003): the regular championship started on **2026-12-01**; before it each
team played the others once in a six-game friendly round-robin; the October–November championship
calendar was wrong; the rest of the calendar and the number of games are not confirmed.

Applied with the reviewed file `2026-27-calendar-001` (nothing deleted, every id kept):

- superseded #1–#12 (2026-10-20 … 11-26) → **VOIDED** (hidden, never counted, not turned into
  friendlies);
- #13 → **CONFIRMED** opener, 2026-12-01 21:45 Asia/Baku;
- #14–#36 → **UNCONFIRMED** (hidden until the league confirms dates);
- superseded numbers kept in `legacyMatchNumber`; official numbering unconfirmed (`matchNumber`
  null). The seed now contains only the confirmed fixture.

**Production QA Patch 1 (2026-12-03, local only):** the league supplied the full 24-game
regular season (2026-12-01 … 2027-03-30, winter break 2026-12-18 … 2027-01-18, March subject to
holiday confirmation; every game 21:45 Asia/Baku at the Heydar Aliyev Sports and Concert Complex,
confirmed at release approval; no match numbers). The calendar is reviewed data
in `packages/database/src/season-calendar.ts`, validated (balanced round robin) before the seed
writes. Local DB after `prisma:seed`: #14–#36 adopted on their own rows → **CONFIRMED**, 21:45 Baku
(`startTimeConfirmed=true`), `fixtureKey` set; #1–#12 still VOIDED; 36 rows, none
created or deleted; season `startDate` 2026-12-01; opener result and standings byte-identical;
`match:verify --expected` OK. Backup: `AZHL-Backups/pre-qa-patch-1-*.dump`. Neon: not applied.

## Match data import status

**2026-12-01 QARTAL 5–4 ULDUZ — imported and published (regular season).** Protocol
`2026-27-reg-qar-uld-20261201-v1`: periods 2–2 / 3–1 / 0–1, shots 29–15, 9 goals, 11 assists,
20 points, 1 penalty (Galib Mammadov, tripping, 2 min), 1 power-play goal (Yusifli 18:10);
QARTAL regulation win → QAR 2 points, ULD 0. Scoring matches the expected table exactly (Volkov
0+4, Kazimov #7 1+3, Kislov 2+1, Yusifli 1+1, Isayev 2+0, Guliyev, Mirzoyev, Guseynov 1+0,
Abdulaev, Kobelev 0+1). No lineup in the source → games played not recorded; no goalie
statistics, attendance or individual shots invented. `match:verify` → OK.

**Measurements:** 12 players' values stored from the private operator file, source recorded,
**private** — no consent is recorded, so none are public. Values and the players they belong to
are never written in the repository.

The six preseason friendly protocols await official source material.

## Unresolved data and decisions

| #   | Item                                                                                                                                                                         | Needed                                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| D1  | ~~Championship calendar after 2026-12-01~~ — supplied in QA Patch 1 (24 games); face-off times still unannounced                                                             | Times as announced; March holiday confirmation       |
| D2  | Six preseason friendlies                                                                                                                                                     | Dates and official protocols                         |
| D3  | Official match numbering                                                                                                                                                     | Confirmation (the opener has no number)              |
| D4  | Measurement publication                                                                                                                                                      | Recorded consent + dates of birth (minors: guardian) |
| D5  | Lineups / goalie data for games played and goalie statistics                                                                                                                 | Official lineups and goalie protocol data            |
| D6  | Final lottery tiebreaker: no way to record the league's draw (alphabetical fallback); shootout specifics and friendly decision rules not re-verified (regulation PDF hidden) | League regulation confirmation                       |
| D7  | `startDate` now 2026-12-01 (QA Patch 1); `endDate` 2027-04-06 is a placeholder, NOT the season end — more games and playoff dates to be announced                            | Confirm playoffs and season end                      |
| D8  | Guardian consent given while a player was a minor is not re-confirmed automatically at 18                                                                                    | League consent policy                                |

## AZHL-003-R2 remediation (independent audit: NO-GO → see verdict below)

All P0/P1/P2/P3 findings addressed locally — details and the privilege matrix in
[`.claude/match-operations.md`](../.claude/match-operations.md) §Integrity / §Privileges and the
[runbook](./runbooks/azhl-003-match-data.md) §6a / §7.

- **P0:** deny-by-default grant script; the web login has column-level access to public player
  columns only, no consent log, no audit tables, no base protocol tables; measurements only via the
  consent view, match data only via published projections. Proven with real statements.
- **P1.1:** single `SECURITY DEFINER` publication path; commit-time triggers for protocol ↔ events ↔
  game ↔ standings; NULL-safe CHECKs; `FOR SHARE`/`FOR UPDATE` race protection; legacy finals
  distinguished (`protocolManaged`). Newly found: Prisma interactive transactions hide COMMIT
  errors — every writer forces the checks first.
- **P1.2:** unique evidence, consent-date ordering (revocation wins ties), identity snapshot that
  suspends a grant when the date of birth or name changes.
- **P1.3:** results, schedule and standings uncached; the game center reads score + events in one
  repeatable-read snapshot; built-app HTTP check across publish → correct → withdraw → consent.
- **P1.4:** one repeatable three-identity setup; rehearsed with the real CLIs on PostgreSQL 18.1.
- **P2/P3:** historical corrections, keyed + locked seed, independent verification with expected
  values, private-data/credential guard (`pnpm check:private`, CI), Next.js 15.5.29 (0 production
  advisories), Node `>=22.13.0`, PostgreSQL 18 sequential CI lane, audit notes ignored.

## AZHL-003-R3 release patch

The targeted independent review passed the database, integrity, consent, HTTP and migration
checks; R3 closes the remaining items only.

- **F1:** a new protocol revision can only be inserted as `DRAFT` with no `publishedAt` /
  `supersededAt` / `withdrawnAt` (BEFORE INSERT trigger, migration
  `20261205120000_azhl003_r3_protocol_insert_guard`); lifecycle states are reached only through the
  publication functions. Applies to the operator and the owner. Earlier migrations (checksums) and
  published history are unchanged. Regression test: `hardening.integration.test.ts` "R3/F1".
- **Privacy:** real measurement values and the identities they belong to were removed from this
  page; the release file set was scanned for private data in prose (not only JSON keys) — no other
  occurrences. Test fixtures use synthetic values checked not to match any real record.

## Branch and PR status

Branch `feature/azhl-001-real-rosters` at `9ecb6aa` (= `alt-f6/AZHL`), draft PR #6 — do not merge.
AZHL-002, AZHL-003, AZHL-003-R2 and AZHL-003-R3 are **uncommitted**; nothing pushed. The release
consists of the 51 substantively modified tracked files plus the 35 new untracked files listed by
`git ls-files --others --exclude-standard`; the other 81 "modified" tracked files are
content-identical to the index (stat-only) and must not be staged. `AZHL-001-audit.md` (personal
audit notes) is now ignored and never part of the release.

## Testing results (2026-12-03, after AZHL-003-R2)

**AZHL-003-R3 (targeted, PostgreSQL 18.1, sequential):** `@azhl/database` `src/matches`,
measurements and statistics — 79/79 (5 files, incl. "R3/F1"); `@azhl/web`
`statistics.integration` — 7/7; `pnpm check:private` OK; `pnpm test:repo` 4/4; `format:check` and
`git diff --check` on the staged release candidate — pass. The full suites, build and HTTP check
below were not re-run for R3 (CI runs them).

| Check                                                              | Result                                                                                                                 |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `pnpm typecheck`                                                   | 8/8                                                                                                                    |
| `pnpm lint`                                                        | 4/4 (2 pre-existing `no-console` warnings in `apps/web/scripts/probe-public-surface.mjs`, an operator CLI — unchanged) |
| `pnpm format:check` (repo-wide)                                    | pass                                                                                                                   |
| `pnpm test:repo` / `pnpm check:private`                            | 4/4 / OK                                                                                                               |
| `@azhl/database` (PostgreSQL 18.1, sequential)                     | 354/354, 17 files                                                                                                      |
| `@azhl/web` (same, sequential, services under the web login)       | 128 passed, 12 skipped (7 S3 + 5 opt-in HTTP)                                                                          |
| Portrait suite with disposable local MinIO                         | 37/37 (S3 contracts included — **not** production R2)                                                                  |
| `pnpm build` (Next.js 15.5.29)                                     | 4/4                                                                                                                    |
| Built-app HTTP check (`HTTP_RELEASE_CHECK=1`, web login)           | 5/5                                                                                                                    |
| `pnpm audit --prod`                                                | no known vulnerabilities                                                                                               |
| PG18 rehearsal: clean install / upgrade from RC / injected failure | pass / pass / rolled back, resolved, redeployed                                                                        |
| Local: `match:verify --expected`, `roster:import --verify`         | OK / OK                                                                                                                |

## Remaining production migration tasks

1. Review and commit the release file set (above); update the local `origin` URL; green CI on both
   lanes (PostgreSQL 16 + PostgreSQL 18 sequential with the HTTP check).
2. ~~Neon, three identities, grants, effective-privilege verification~~ — **done 2026-12-03**.
   Still open: confirm the history window (instant-restore retention) in the Neon console and
   rehearse a restore into an isolated Neon branch (re-stamp it, verify, delete it).
3. ~~Public replay as operator~~ — **done 2026-12-03** (rosters, numbers, publication, Dec 1
   protocol, both verifications). Still open, only after step 2's backup checks: measurements from
   the private file outside the repo (`roster:private-metadata`, dry-run first).
4. Vercel project root `apps/web`; Production-only env vars: `DATABASE_URL` = the **pooled
   `azhl_web`** URL (never owner/operator), `NEXT_PUBLIC_SITE_URL`, `PORTRAIT_STORAGE=s3` +
   `PORTRAIT_S3_ENDPOINT/REGION/BUCKET/ACCESS_KEY_ID/SECRET_ACCESS_KEY` (read-only R2 key); never
   `ROSTER_PUBLICATION_PREVIEW` on Production; protected previews that do **not** inherit the
   production database URL; function region near Frankfurt; firewall rule for `/portraits/*`;
   **verify the real R2 bucket policy and revocation behaviour** (only local MinIO was tested);
   public-surface probe (azhl-001 §8) against the deployment; Security Engineer sign-off.
5. DNS cut-over only after the new deployment is verified; keep the legacy target for rollback.

## Rollback procedure (local)

- **Dec 1 result:** `match:publish <protocol> --withdraw --reason …` (game back to SCHEDULED,
  standings recomputed) — history is kept.
- **Measurements / consent:** new private-metadata version (values to null, or a REVOKED consent).
- **Jersey batch:** maintenance → `roster:recover --operation 3` → verify → publish.
- **R2 migration:** restore the pre-AZHL-003-R2 backup (`pg_restore --clean --if-exists`) and run
  the pre-R2 code; a failed deploy rolls back by itself (rehearsed) — then
  `prisma migrate resolve --rolled-back 20261204120000_azhl003_r2_hardening`.
- **Everything since AZHL-002/003:** stop the web app, restore the matching backup, re-run
  `roster:import --verify`. Local only — never against Neon or the legacy site.
