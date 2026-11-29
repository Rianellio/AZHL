# Player Registry & Season Rosters (AZHL-001)

The authoritative description of how AZHL stores real players and season rosters. Owned by the
**Database Engineer** (schema, importer) and **Sports Data Engineer** (roster domain rules).
Decision records: [ADR-005](../docs/adr/ADR-005-season-roster-membership.md) and
[ADR-006](../docs/adr/ADR-006-roster-recovery-and-publication.md) (AZHL-001-R1 remediation).
Operator procedures: [the rollout runbook](../docs/runbooks/azhl-001-roster-rollout.md).

## Why this exists

Until AZHL-001 the `players` table held seeded demo rows with fabricated biographies, and the
seed deleted and re-created every player on each run (so player IDs and profile URLs were never
stable). The site now shows real people, so it must never present invented facts about them.

## Domain model

```
Player (permanent identity)  1 ──< RosterMembership >── 1 Season
   id (immutable, URL)                 team, jerseyNumber + status,       │
   importKey (immutable)               position, line, rosterStatus       └── Team
   fullName, status, shoots,
   birthDate/birthYear (private), portraitUrl, ageDisplayAuthorized
RosterOperation — append-only log (DB trigger) of imports / number batches / metadata imports /
                  recoveries / identity repairs, with before/after images and approved state
PlayerIdentityRepair — append-only audit + authorization of every import-key change
RosterDeploymentTarget — this database's deployment-target identity (plans are bound to it)
RosterPublication — per-season MAINTENANCE / PUBLISHED gate read by every public player surface
```

- **`Player`** — one real individual. `id` is the profile URL (`/players/{id}`) and never
  changes (DB trigger). `importKey` (`azhl-pNNNN`) is opaque, assigned by the roster manifest,
  immutable once set (DB trigger), and never derived from name/team/number/order. Identical names
  are legal (two ULDUZ players are both "Orkhan Kazimov"). Players are **archived, never
  deleted** (`status = ARCHIVED`, `archivedAt`, `archiveReason`); archived players are invisible
  publicly and their profile URL renders the not-found page (noindex; see the runbook for the
  HTTP status).
- **Retention (database-enforced, not only Prisma):** a `BEFORE DELETE` trigger refuses to
  delete any player; deleting a legacy team sets `players.teamId` NULL; memberships and
  operations RESTRICT deletion of their season/team. `ARCHIVED` means "verified demo record" —
  never "retired": a retired player stays `ACTIVE` with historical memberships. The database
  refuses to archive a player who has any membership, and refuses a membership for an archived
  player, for every writer (lock protocol in migration `20261126210000`). An import key changes
  only through an audited identity repair (a `player_identity_repairs` row inserted by the same
  transaction — recovery or `roster:recover --detach-identity`).
- **`RosterMembership`** — the single source of truth for a player's season: team, jersey
  number, number status, position, line, reserve status. One primary membership per player per
  season (`@@unique([playerId, seasonId])`). Complete within-season transfer history is **not**
  supported (a future extension).
- **Legacy columns** `players.teamId/jerseyNumber/position` are mapped as `legacyTeamId /
legacyJerseyNumber / legacyPosition` in Prisma, nullable, never read by the app, and dropped by
  a later contract migration once AZHL-001 is live (see ADR-005 §Lifecycle).

### Positions

`RosterPosition`: `LW C RW F LD RD D G`. `F` = forward and `D` = defenseman with the exact
position unknown. An unconfirmed position is **NULL** (rendered "Position not confirmed"), never a
guess. Handedness (`shoots`) is independent of position (a left shot can play RD).

UI groups (`apps/web/src/lib/roster.ts`): goaltenders `G`; defense `D/LD/RD`; forwards
`F/LW/C/RW`; unknown `null`. Every player lands in exactly one group.

### Lines and reserves

`line` 1–4 (structural hockey bound; AZHL uses 1–2) or NULL = unassigned. Unassigned ≠ reserve.
Database CHECKs: a lined player has an exact skater position (LW/C/RW/LD/RD); goaltenders and
reserves never hold a line; `(season, team, line, position)` is unique — one player per slot.
League size (50 players / 4 teams) is a manifest acceptance criterion, never a schema rule.

### Jersey numbers

Integers 1–99 (release assumption, CHECK-enforced) with `jerseyNumberStatus` PROVISIONAL or
CONFIRMED (both NULL together — no magic values). Unique per team per season; the same number is
fine on another team or season.

- The importer allocates deterministic **provisional** numbers: confirmed numbers first, then
  numbers already held (kept — re-runs never reshuffle), then provisional hints (e.g. #78, #18 from
  the old website), then the lowest free number in import-key order.
- `roster:numbers` confirms numbers later: confirmed beats provisional (the displaced player is
  reallocated, with the reason recorded in `RosterOperation.summary`); confirmed-vs-confirmed is
  rejected; swaps/rotations are atomic (moving numbers are set NULL first, then assigned — a
  plain sequential swap violates the unique index, which a test proves).
- **Public display:** provisional numbers are stripped in `player.service.ts` and never reach a
  page, RSC payload or JSON. Operators see them in dry-run output and `--verify`.

### Biography (private)

`birthDate` is a `DATE` (calendar date, no time zone) between 1900-01-01 and 2100-12-31 (CHECK)
and never after the Asia/Baku date of the write (trigger — a time-dependent rule can't be an
immutable CHECK). `birthYear` must agree with it (CHECK). Nothing is ever defaulted.

**Public age display is disabled for the initial release** (AZHL-001-R1): no page, DTO or RSC
payload carries an age, birth date, birth year or age category, whatever `ageDisplayAuthorized`
says, and the web app never even selects those columns. The flag and `lib/server/player-age.ts`
are kept for a future authorized surface; publication waits for a reliable consent _and
revocation_ mechanism (a cached consent check is never a basis for publishing). Private data
enters only via `roster:private-metadata` from a file **outside** the repository (resolved
path, links/junctions followed); reports and errors never print values. The command is
season-scoped: every listed player must hold a membership in that season, checked under row
locks inside the write transaction. Biography belongs to the permanent identity, so it applies
to that person in every season.

### Portraits

`portraitUrl` is a nullable site-relative path: one leading slash, segments that never start
with `.`, no backslash/scheme/query (CHECK, mirrored by `isSafePortraitPath` in `@azhl/utils`,
which the renderer applies too). Missing or unsafe → neutral placeholder.
The real portrait workflow (real photos, team backgrounds, storage) is AZHL-003.

## Field ownership

| Field                                            | Owner                                             | Importer behaviour                                                                  |
| ------------------------------------------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `Player.id`                                      | Database                                          | never changes                                                                       |
| `importKey`                                      | Roster manifest (once)                            | set on create/link, then immutable                                                  |
| `fullName`, `shoots`                             | Roster manifest versions                          | set on create; later versions may correct; `shoots: null` never clears              |
| team, position, line, rosterStatus               | Roster manifest versions                          | set on create; later versions apply explicit changes; `position: null` never clears |
| confirmed jersey number                          | `roster:numbers` / later manifest that changes it | never overwritten by a provisional value or a copied successor manifest             |
| provisional jersey number                        | Deterministic allocator                           | kept once allocated                                                                 |
| `birthDate`, `birthYear`, `ageDisplayAuthorized` | `roster:private-metadata`                         | never touched by the importer                                                       |
| `portraitUrl`                                    | Media/operator workflow (AZHL-003)                | never touched by the importer                                                       |
| statistics                                       | Future statistics subsystem                       | none exist; UI shows "not available"                                                |

Manifest semantics: `jersey: null` / `position: null` / `shoots: null` = **not asserted** (keeps
what's stored); `line: null` = **unassigned** (authoritative — the official line document lists
every line).

## Versioning and idempotency

Each manifest has a `version` and `previousVersion`. `RosterOperation (season, kind, version,
attempt)` binds a version to one checksum (player order doesn't affect it):

- same version, same content → `ALREADY_APPLIED`, zero writes (re-running never resets later
  changes);
- same version, different content → rejected (publish a new version);
- a version whose `previousVersion` isn't the latest applied one → rejected (obsolete/out of
  order);
- a version whose every earlier attempt was reverted by `roster:recover` may be re-applied with
  the same content (next `attempt`);
- an archived player in a manifest is never reactivated automatically.

**Successor manifests merge against the previous approved manifest** (stored in the operation
log), field by field. A field the new version leaves as the previous version had it is _not_
asserted — the current approved value, including later approved corrections (e.g. a confirmed
number from `roster:numbers`), is kept, so publishing a copied manifest under a new version can
never restore obsolete values. Only fields the new version changes are applied; if such a field
was also corrected after the previous version and the two disagree, the plan is blocked
("correction conflict") until a new version resolves it. The dry-run lists exactly which fields a
version changes.

**Approved state and drift.** Every roster operation records the complete approved roster after
it (`expectedState`). `--verify` compares the database field by field — identity, name,
handedness, team, number, number status, position, line, reserve status, publication eligibility
— with the latest non-reverted operation's state, and lists the approved corrections since the
last manifest import. Any difference is unexplained drift: it fails `--verify`, blocks every new
import / number batch, and blocks publishing.

## Import safety properties

Dry-run by default; every `--apply` needs `--plan <checksum>` from a reviewed dry-run — there is
no unreviewed mode (CI uses the same plan → apply path on its disposable database). The checksum
covers manifest + reconciliation file + a snapshot of roster state + the **deployment target**:
every command names `--target <name>`, which must equal the database's own identity
(`roster:target`), so a plan reviewed for one deployment can't be applied to a clone configured as
another. The checksum is a review binding, not authorization — who may run roster commands is
decided by operator access and database privileges (runbook §Privileges). Imports and recoveries
require the season to be in MAINTENANCE. Every write takes `pg_advisory_xact_lock`, re-plans
inside the lock, writes in one transaction, verifies postconditions (manifest acceptance + every
planned value) before commit, and records a `RosterOperation` with input, before/after images and
expected state. The importer resolves the season
by league slug + label (never `isCurrent`), teams by abbreviation, and never creates or modifies
league/season/team/game/standing/news rows. Legacy rows without an import key must each be
explicitly **linked** (keeps the row id and profile URL) or **archived** in an operator-reviewed
reconciliation file — name similarity only produces hints; unknown rows block the apply.
Jersey planning counts **every** number-holding membership of the team and season (archived,
unkeyed, outside the batch): such numbers are reserved and asserting one is an explicit conflict,
so READY always matches the database's unique index. Releasing a number held by a historical or
archived membership is a league decision, never automatic.

## Publication

Correctness over caching for the initial release: roster reads (`player.service.ts`) are
uncached and every route that shows player data is `force-dynamic` (Home, Players, Profile,
Teams, Team, Stats, sitemap) — no Data Cache, no Full Route Cache, no prerender. Before any roster
query the service reads the season's `RosterPublication`; unless it is `PUBLISHED` (no row, a
missing table or any read error count as maintenance) player surfaces render an intentional
"rosters are being updated" state while games, standings, schedule and news stay available.
`roster:publication publish` verifies the roster against its approved state first. A change is
therefore visible on the next request after commit/publish. Already-open tabs keep what they
rendered until they navigate (Next's client Router Cache does not reuse dynamic pages on
navigation by default, but back/forward restores are not refetched). Hosting/CDN caching of
dynamic responses is host-specific and must be verified on the real host (runbook).

## Statistics

`lib/player-stats.ts` returns `null` ("not available") for every player — distinct from a verified
zero line. The development-only mock generators (and the fabricated bio generator) were deleted:
real players never receive generated values in any environment. Leaderboards render empty states.

## Outstanding league data (as of 2026-27-draft-v2)

`2026-27-draft-v2` (AZHL-001-D2, successor of v1) confirmed 33 more numbers and added
azhl-p0051 … azhl-p0055: 55 players, 4 goaltenders, 46 confirmed numbers.

- **Jersey numbers:** 9 of 55 are provisional placeholders, never shown publicly: Imran Nasibov,
  Tamerlan Karimov, the five v2 players, and Togrul Rahimov #78 / Rashid Rahimov #18 (unverified
  old-website hints).
- **Positions/lines not supplied:** Tamerlan Karimov (position, number), Rustam Huseynli
  (reserve, position), Ellada Gadirova (reserve, position), Ramal Mammadov (D — side and line),
  Togrul Rahimov (D — side and line), Rashid Rahimov (F — exact position and line), Imran
  Nasibov (reserve F — exact position). New in v2, only the listed facts are known: Abucamal
  Mammadaliyev (BUTA G), Tarlan Cavanshirli (ULDUZ, left-handed), Nadir Mutallimov (QARTAL),
  Kanan Bayramov (GALA), Jamal Amirbayov (QARTAL — the coach's latest suggestion). None is a
  reserve or on a line. Goaltender handedness is unknown for all four goalies.
- **Captaincy:** David Krajc (GALA) is an alternate captain ("A"). Recorded as a fact only — the
  roster model has no captaincy field and none is shown; a captaincy feature is a separate
  decision.
- **Spelling discrepancies:** "Isayev" (original roster) vs "Isaev" (coach's number list) for
  Nurlan and Kamran — retained as Isayev provisionally. "Ismail Iusifli" (old demo database) vs
  "Ismail Yusifli" (roster) — same person, reconciled by explicit mapping only.
- **Biography:** no verified data is in the database. Two private facts exist outside the
  repository and must be loaded with `roster:private-metadata`, never committed. Public age
  display is disabled for this release regardless of authorization.
- **Portraits:** none (AZHL-003).
- **BUTA goaltender:** BUTA has an assigned goaltender since v2 (Abucamal Mammadaliyev). The
  earlier arrangement — a goaltender from a team that isn't BUTA's opponent assigned per match —
  has not been explicitly cancelled; any per-match assignment is a future game-lineup feature
  that must not change anyone's primary season membership.
