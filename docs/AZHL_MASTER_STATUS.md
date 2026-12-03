# AZHL_MASTER_STATUS.md — Data & Migration Status

The operational snapshot for the move to the new infrastructure: what the local database holds,
which official data has been reconciled, what is blocked on an operator decision, and what remains
before production. [PROJECT_STATE.md](./PROJECT_STATE.md) is the product/phase snapshot; this page
is the data and rollout one. It never contains passwords, tokens or connection strings.

_Last verified against the repository and the local database: 2026-12-03 (AZHL-003-R3 release patch)._

---

## Infrastructure ownership

| Component                                  | State                                                                                                                                   |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub repository `alt-f6/AZHL` (public)   | Canonical; branch heads verified. The local clone's `origin` URL still names the previous owner (GitHub redirects) — update it locally. |
| Domain `azhlofficial.com`                  | Transferred.                                                                                                                            |
| Cloudflare DNS                             | Transferred and verified. Unchanged.                                                                                                    |
| Cloudflare R2 bucket `azhl-portraits-prod` | Holds the 27 approved portraits (AZHL-004). Unchanged.                                                                                  |
| Neon PostgreSQL 18 project                 | Provisioned, **not migrated** — no schema, no data.                                                                                     |
| Vercel deployment                          | Pending. Nothing deployed.                                                                                                              |
| Legacy production website                  | Operational and untouched.                                                                                                              |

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
| D1  | Championship calendar after 2026-12-01 and total games                                                                                                                       | Official calendar (23 rows wait as UNCONFIRMED)      |
| D2  | Six preseason friendlies                                                                                                                                                     | Dates and official protocols                         |
| D3  | Official match numbering                                                                                                                                                     | Confirmation (the opener has no number)              |
| D4  | Measurement publication                                                                                                                                                      | Recorded consent + dates of birth (minors: guardian) |
| D5  | Lineups / goalie data for games played and goalie statistics                                                                                                                 | Official lineups and goalie protocol data            |
| D6  | Final lottery tiebreaker: no way to record the league's draw (alphabetical fallback); shootout specifics and friendly decision rules not re-verified (regulation PDF hidden) | League regulation confirmation                       |
| D7  | Season record `startDate` is still 2026-10-20 (it now spans the preseason, whose dates are unknown)                                                                          | Confirm the season dates                             |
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
2. Neon, three identities (runbook azhl-003 §7): owner (direct) runs `prisma:deploy` (8 migrations),
   the seed and the grant script; operator (direct) runs every reviewed CLI; the pooled web login is
   the only URL the hosting platform ever sees. Verify effective grants with the hardening tests'
   statements, backup retention and restore into an isolated branch before loading private data.
3. Replay as operator: roster v1 → v2 → `2026-27-numbers-001` → verify → publish; Dec 1 protocol
   import → publish → `match:verify --expected …`; measurements from a private file outside the repo.
4. Vercel project root `apps/web`, Production-only env vars, protected previews, read-only R2
   runtime key, firewall rule for `/portraits/*`, **verify the real R2 bucket policy and
   revocation behaviour** (only local MinIO was tested), Security Engineer sign-off.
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
