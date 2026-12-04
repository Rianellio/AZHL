# Match Operations, Statistics & Measurements (AZHL-003)

The authoritative description of how AZHL stores competition classification, the league calendar,
official match protocols (events), the statistics derived from them, and player measurements with
publication consent. Owned by the **Sports Data Engineer** (domain rules) and **Database Engineer**
(schema, tooling). Operator procedures: [the AZHL-003 runbook](../docs/runbooks/azhl-003-match-data.md).
This is the first implemented slice of [database-erd.md](./database-erd.md) §6–§7; the
differences are listed at the end.

## Competition classification

`Game.stage` (`GameStage`): `REGULAR_SEASON`, `PLAYOFF`, `PRESEASON` (friendly). Every statistic
is computed for exactly one stage; nothing ever mixes them. **Only FINAL `REGULAR_SEASON` games
count toward standings** (`src/standings.ts`, unchanged). Public pages show regular-season
statistics; preseason statistics are computed separately by the same engine.

## Calendar

`Game.calendarStatus` (`CalendarStatus`): `CONFIRMED`, `UNCONFIRMED` (default), `VOIDED`.

- Only `CONFIRMED` fixtures are public (schedule, game pages, sitemap, `/api/v1/schedule`).
  `UNCONFIRMED` = the league has not confirmed the date; `VOIDED` = never a real fixture. Both are
  kept with a `calendarNote`; nothing is deleted.
- DB rules: a `FINAL`/`LIVE` game is always `CONFIRMED`; a `VOIDED` game always has a note.
- `matchNumber` is the league's official number, `null` until the league confirms the numbering.
  Reconciliation moves a superseded number into `legacyMatchNumber` (historical reference) and
  releases `matchNumber`, so a future official numbering can't collide.
- The seed (`prisma/seed.ts`) holds **only the confirmed calendar** and never deletes a game. The
  calendar itself is reviewed data in `packages/database/src/season-calendar.ts` (shared with the
  web app and the tests) and is validated before the seed writes anything: real dates, Baku
  offsets, no team twice on a date, no duplicate fixture key, nothing in a break, and a balanced
  round robin (every ordered pairing exactly `meetingsPerVenue` times). A confirmed fixture is
  matched to an existing row by `fixtureKey`, else by stage + teams + Asia/Baku date (keeping its
  id; `VOIDED` rows are never adopted). The seed also gives every league team a standings row.
- **Date-confirmed, time-TBA fixtures** (no schema change): `startTime` = 12:00 UTC of the league
  date (16:00 Baku — the same calendar day), `startTimeConfirmed = false`; pages show the date with
  "Time TBA". A re-run never downgrades a time confirmed since (same league date). Because
  `match:import` resolves a protocol's game by exact start time, add the confirmed `start` to the
  calendar entry and re-run the seed **before** importing that game's protocol.
- **Calendar qualifications** live with the calendar (`breaks`, `qualifications`) and are shown,
  not stored per row: the web app labels each not-yet-played fixture in a qualified window
  (`GameDTO.dateQualification`) and the schedule shows the regular-season range (derived from the
  confirmed fixtures), the breaks and the qualification notes.
- Existing databases are reconciled by `calendar:reconcile` with a reviewed file whose every entry
  asserts the row's identity (stage, number, Baku date, teams) — see
  `packages/database/src/matches/data/2026-27-calendar-001.json`.

**2026-27 (Production QA Patch 1, 2026-12-03):** the league supplied the complete regular-season
calendar — 24 games, 2026-12-01 … 2027-03-30, each ordered pairing twice (6 home / 6 away per
team), winter break 2026-12-18 … 2027-01-18 inclusive, March dates subject to holiday confirmation.
At release approval the league confirmed 21:45 Asia/Baku for all 24 games and the Heydar Aliyev
Sports and Concert Complex as the venue; match numbers remain unconfirmed. The 23 future fixtures are
exactly the former `UNCONFIRMED` rows #14–#36 (same pairings and dates), which the seed adopts and
confirms; a fresh database gets them created. `seasons.startDate` is the regular-season start
(2026-12-01); `seasons.endDate` (2027-04-06) is a required placeholder, **not** a confirmed season
end — more games and the playoff dates will be announced — and is never shown.

**2026-27 (AZHL-003):** the regular championship started on 2026-12-01 (QARTAL–ULDUZ, 21:45
Asia/Baku). The superseded calendar's matches #1–#12 (2026-10-20 … 11-26) are `VOIDED` — not
converted into friendlies; #13 is the confirmed opener; #14–#36 are `UNCONFIRMED`. The six
preseason friendlies (each team played each other once) are added with their protocols when the
official sources arrive.

## Match protocols

```
Game 1 ──< GameProtocol (revision n, DRAFT → PUBLISHED → SUPERSEDED | WITHDRAWN)
               ├──< GameEvent        (GOAL / PENALTY, immutable)
               └──< GameParticipant  (verified lineup, immutable, optional)
MatchOperation — append-only audit log (import / publish / withdraw / calendar reconcile)
```

- **Protocol file** (`packages/database/src/matches/data/protocols/*.json`, public facts only):
  game identity (stage, home, away, start with offset), source, result (score, decision, period
  scores, shootout goals, shots), `participants` (null = no official lineup), events.
- **Events** carry `period` (1–3, no overtime) and the cumulative `gameClockSeconds` (00:00–60:00,
  CHECK: inside its period); the page shows the period-relative clock derived from it. Players are
  referenced by stable `Player.id` plus the **jersey number worn** (snapshot), so later roster
  changes never rewrite history. Goals: scorer, up to two assists (CHECK: no self-assist, no
  duplicate, secondary requires primary), `strength` (`EVEN`/`POWER_PLAY`/`SHORT_HANDED`, null =
  not stated — never assumed). Penalties: player (null = bench), minutes 1–25, infraction text
  as the source wrote it.
- **Validation** (`src/matches/protocol.ts`, before any DB access): chronology, duplicate events,
  goals per team per period = period scores, final = period sum (regulation, never a tie) or
  tie + one shootout goal, power-play/short-handed goals need a penalty in force, one player = one
  team and number, one number = one player, lineup consistency.
- **Import** (`match:import`): dry-run → reviewed plan checksum → apply (advisory lock, one
  transaction). Resolves the single `CONFIRMED` fixture; every referenced player must be ACTIVE,
  on that team this season (also a DB trigger), wearing that **CONFIRMED** number. Creates a
  `DRAFT` revision. The same content again → `ALREADY_IMPORTED` (unique `(gameId, inputChecksum)`).
  Revision > 1 requires `correctionReason` (CHECK).
- **Publication** (`match:publish`): the revision becomes official — the previous published one
  becomes `SUPERSEDED` (partial unique index: one published per game), the Game row gets the
  protocol's result and turns `FINAL`, standings are recomputed — one transaction. **Withdraw**
  (`--withdraw --reason`) returns the game to `SCHEDULED` with no result. A `SUPERSEDED` revision
  can be re-published; a `WITHDRAWN` one cannot (import a new revision).
- **Immutability:** protocol content, events, participants and the audit log can't be updated or
  deleted (triggers); only the protocol lifecycle (state + timestamps) changes, along the allowed
  transitions. Corrections are new revisions with a reason.
- **`match:verify`:** every published protocol equals its Game row and its goal events add up;
  standings equal a fresh computation. FINAL games without a published protocol are reported.

## Statistics

`packages/database/src/statistics.ts` — pure, deterministic aggregation (input order never
matters), computed on read, so corrections, re-imports and publication changes are reflected on
the next request.

- Scope: one stage; the season's FINAL games of that stage (the same set standings use) with their
  PUBLISHED protocol.
- **Player lines** exist only when every game in scope has a published protocol (otherwise totals
  would undercount → "not available"). Goals, assists, points, penalties, penalty minutes,
  power-play goals.
- **Games played only from verified lineups** (`participantsVerified` for every game in scope).
  Roster membership and scoring events never imply attendance: without lineups, GP is null and
  pages show "—" with an explanation.
- **Team lines:** GP, regulation W/L, shootout W/L, GF/GA, points (regular season only, via the
  regulation's `POINTS`), shots and PIM (only when every game in scope records them).
- **Team shots and saves** (`teamShotMetrics`, Production QA Patch 1): protocol `shots` are shots
  on goal (confirmed by the league operator). Shots on goal / against, goals on shots (GF/GA
  without the shootout winner's +1), team saves = SA − GA, shot-stopping % = saves / SA, shooting %
  = GF / SOG, shot differential, PIM. Weighted season totals, never averages of per-game
  percentages; a zero denominator gives null ("—"), incomplete shots or impossible figures
  (goals > shots) give no metrics at all. Team figures only — nothing is attributed to a
  goaltender without verified goalie participation and shot attribution.
- Web: `statistics.service.ts` attaches each player's regular-season line to roster DTOs
  (`seasonStats`); a player whose team hasn't played gets null (not a zero line). Goaltender lines
  need saves/goals-against per goaltender, which protocols don't record — still "not available".

**Regulation rules in force** (official 2026/27 regulation, encoded since `7bdf310`, unchanged by
AZHL-003/R2): no overtime; a tie after three periods goes to a shootout; winner's final score +1;
points 2 / 2 / 1 / 0 (regulation win, shootout win, shootout loss, regulation loss); tiebreakers
head-to-head → overall GD → GF → wins → lottery. **Unconfirmed / flagged:** the lottery result
can't be recorded yet (alphabetical fallback); whether friendlies follow the same decision rules
(they never award points either way); minor penalties ending on a power-play goal aren't modelled
(only used to validate PP claims); the regulation PDF is currently hidden at the coaches' request,
so the encoded rules weren't re-verified against it in AZHL-003.

## Measurements and consent

- `Player.heightCm` (100–230) / `weightKg` (30–200), `SMALLINT`, CHECK-enforced; `measurementSource`
  and `measurementsUpdatedAt` are required whenever a value is stored. Loaded only through
  `roster:private-metadata` from a file **outside** the repository (values never printed or logged;
  the operation log records field names only).
- **Private by default.** `player_measurement_consents` is an append-only log (`GRANTED` /
  `REVOKED`, grantor, consent date, evidence reference — never the document). No row → private.
- **Effective decision (AZHL-003-R2):** the latest row **by consent date**; a revocation wins a
  same-day tie; the recording order only breaks the remaining ties. A late-recorded older grant
  therefore never overrides a newer revocation. The same evidence reference can't be recorded
  twice for a player (unique index + plan blocker).
- **Identity snapshot:** every consent row stores the date of birth and name it was given for
  (copied from the player row by the insert trigger, never supplied by the writer). A grant takes
  effect only while the current date of birth and name equal the snapshot and the stored grantor
  is eligible for that date of birth; a correction of either suspends it until consent is given
  again (fail closed). History is never edited.
- **Minors:** who may consent follows from the recorded date of birth at the consent date (DB
  trigger + plan check): an adult (18+) personally (`PLAYER`); a minor only via
  `PARENT_OR_GUARDIAN`. With no recorded date of birth a grant is refused. Consent is never dated
  in the future. Guardian consent given while the player was a minor is not automatically
  re-confirmed at 18 (flag for the league's consent policy).
- **Single public read path:** the `public_player_measurements` view (ACTIVE player + effective
  consent GRANTED and valid as above; `security_barrier`). The web login has no privilege on the
  measurement columns or the consent log. The web app never selects the player columns; only the profile DTO carries
  `measurements` (null otherwise); list DTOs never do. Tests assert no leak in serialized DTOs.

## Integrity (AZHL-003-R2)

Database-enforced, for every writer including the owner (migration `20261204120000`):

- **One publication path.** `azhl_publish_protocol(id)` / `azhl_withdraw_protocol(id)`
  (`SECURITY DEFINER`, pinned `search_path`, `EXECUTE` for the operator only) lock the protocol and
  game rows, validate the protocol's events and write protocol state + game result together. The
  operator holds no `UPDATE` on `game_protocols`, nor on the game status/result columns.
- **Commit-time checks** (deferred constraint triggers on `games`, `standings`, `game_protocols`,
  `game_events`): a published protocol's goal events add up to its period scores; the game is
  FINAL, CONFIRMED and carries exactly the published result; a protocol-managed game without a
  published protocol has no result; the standings tally (GP, regulation and shootout W/L, points
  2/2/1/0, GF/GA) equals the FINAL regular-season games (`azhl_standings_problems`, an
  implementation independent of `src/standings.ts`). Ranks are checked by `match:verify`.
- **Legacy finals vs protocol-managed games.** `games.protocolManaged` is set by the publication
  functions and can never be cleared. FINAL games without it are legacy results (allowed, reported).
- **No NULL bypasses.** Every AZHL-003 CHECK is `COALESCE(<rule>, false)`; required nullable inputs
  are tested explicitly (period arrays without NULL elements, penalty minutes and infraction,
  correction reason, calendar note, measurement source).
- **No insert/publication race.** The row guard takes `FOR SHARE` on the protocol row, the
  publication function `FOR UPDATE`: an in-flight insert is waited for and then validated, or an
  insert after publication is refused.
- **Historical corrections.** A correction may reference a player exactly as an earlier revision of
  the same game recorded them (identity + team + number worn), independent of later roster
  changes (importer and row guard); any other reference needs today's roster and is flagged.
- **Stable fixtures.** `games.fixtureKey` (unique) and the match advisory lock make the seed
  safe against concurrent seeds and publications.
- **Prisma hazard.** Interactive transactions don't report COMMIT failures; every writer runs
  `SET CONSTRAINTS ALL IMMEDIATE` last (runbook §6a). Test: hardening.integration.test.ts.

## Privileges

`packages/database/prisma/roles/roster-role-grants.sql` — one repeatable, deny-by-default script
(revokes everything from `PUBLIC` and both roles first). Verified with real statements under
non-owner logins (`hardening.integration.test.ts`, web service suites, the built-app HTTP check).

| Object                                                                      | web                                                         | operator                                    | owner |
| --------------------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------- | ----- |
| schema `public`                                                             | USAGE                                                       | USAGE                                       | owns  |
| leagues, seasons, teams                                                     | SELECT                                                      | SELECT                                      | owns  |
| games                                                                       | SELECT                                                      | SELECT; UPDATE calendar columns only        | owns  |
| standings                                                                   | SELECT                                                      | SELECT, INSERT, UPDATE (verified at COMMIT) | owns  |
| news_articles                                                               | SELECT                                                      | —                                           | owns  |
| players                                                                     | SELECT id, importKey, fullName, status, shoots, portraitUrl | SELECT, INSERT, UPDATE                      | owns  |
| roster_memberships                                                          | SELECT                                                      | SELECT, INSERT, UPDATE, DELETE              | owns  |
| roster_publications                                                         | SELECT                                                      | SELECT, INSERT, UPDATE                      | owns  |
| roster_operations, roster_deployment_target                                 | —                                                           | SELECT, INSERT, UPDATE                      | owns  |
| player_identity_repairs                                                     | —                                                           | INSERT                                      | owns  |
| player_measurement_consents                                                 | —                                                           | SELECT, INSERT                              | owns  |
| game_protocols, game_events, game_participants                              | —                                                           | SELECT, INSERT                              | owns  |
| match_operations                                                            | —                                                           | SELECT, INSERT                              | owns  |
| public_player_measurements, public_game_protocols / _events / _participants | SELECT                                                      | —                                           | owns  |
| azhl_publish_protocol, azhl_withdraw_protocol, CHECK/verify helpers         | —                                                           | EXECUTE                                     | owns  |
| sequences (operations, consents, match operations)                          | —                                                           | USAGE                                       | owns  |

Views are owned by the owner and run with its rights (`security_barrier`), so the web login reads
only their projection. Logins: not superusers, not members of each other or of the owner, no
`TRUNCATE`/`TRIGGER`/`REFERENCES`, no `CREATE` on the schema.

## Admin application boundaries (design — not built)

`apps/admin` is still a scaffold (roadmap Phase 4). It must not be deployed until authentication
(Auth.js), RBAC and the audit trail exist ([security-architecture.md](./security-architecture.md)).
The match workflow it will expose maps 1:1 onto the operations above — the admin is a UI over the
same `src/matches` functions, never a second write path:

| Interface                 | Operation                                               | Role (proposed)                    |
| ------------------------- | ------------------------------------------------------- | ---------------------------------- |
| Match protocol entry      | build a protocol draft (form → `ProtocolFile`)          | `match_editor`                     |
| Goal / assist entry       | events with roster picker (team + confirmed number)     | `match_editor`                     |
| Penalty entry             | penalty events (player or bench, minutes, infraction)   | `match_editor`                     |
| Roster / lineup selection | `participants` from the team's season roster            | `match_editor`                     |
| Draft validation          | `parseProtocol` + `planProtocolImport` (blockers shown) | `match_editor`                     |
| Publication / withdrawal  | `planProtocolPublication` → reviewed apply              | `match_publisher` (≠ the editor)   |
| Corrections               | new revision with mandatory reason, then publish        | `match_editor` + `match_publisher` |
| Calendar changes          | `calendar:reconcile` file → plan → apply                | `league_admin`                     |
| Audit history             | read `match_operations` + protocol revisions            | `match_publisher`, `league_admin`  |
| Measurement consent       | private-metadata entries (outside the web tier)         | `privacy_officer` only             |

Authorization boundaries: four-eyes publication (editor can't publish their own draft); every write
re-plans server-side under the match advisory lock and checks the reviewed plan checksum; the web
role stays read-only; the admin's DB role gets INSERT/UPDATE only on the match tables (append-only
triggers still apply); measurement values and consent evidence are never shown in the admin match
UI. Not in scope of AZHL-003.

## Differences from the Phase 3 design (database-erd.md §6–§7)

| Design                                                  | Implemented                                                                       | Why                                                                       |
| ------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `game_operations` / `statistics` Postgres schemas       | `public` schema, like every implemented table                                     | the modular-monolith schemas don't exist yet (backend-architecture.md)    |
| `game_events` bigint ids, no FK to players              | cuid ids, real FKs (RESTRICT) to games/teams/players                              | referential integrity required now; single schema                         |
| events hang off `games`, corrections as corrective rows | events hang off an immutable **protocol revision**; corrections are new revisions | whole-protocol review, publication and audit; simpler deterministic stats |
| materialized `player_season_stats` / `*_game_stats`     | computed on read (`src/statistics.ts`)                                            | tiny volume; can't drift; materialize later behind the same function      |
| `occurred_at` timestamp                                 | `period` + cumulative `gameClockSeconds`                                          | what protocols record; wall-clock time is unknown                         |
| no participation table                                  | `game_participants` (verified lineup)                                             | games played must never be inferred                                       |
| `persons` base table for bio data                       | measurement columns on `players` + consent log                                    | persons split not implemented; consent-gated view instead                 |
