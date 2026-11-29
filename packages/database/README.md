# @azhl/database

Prisma schema, generated client, and seed script — the single source of truth for AZHL's
persisted data. Only `apps/web`'s `lib/server/services/*` should import from this package;
no other app or component queries Prisma directly. See
[`.claude/database-guidelines.md`](../../.claude/database-guidelines.md) and
[`.claude/erd.md`](../../.claude/erd.md).

## Local setup

1. `docker compose up -d` from the repo root (starts local Postgres — see root
   `docker-compose.yml`), or point `DATABASE_URL` at any Postgres instance.
2. Copy `.env.example` to `.env` at the repo root and set `DATABASE_URL`.
3. `pnpm db:migrate` — applies migrations.
4. `pnpm db:seed` — bootstraps the league, the 2026-27 season, 4 teams, the official calendar
   and computed standings. It creates **no players** and never deletes any.
5. Import the official roster through the reviewed path (there is no unreviewed mode) — see
   [the runbook §1](../../docs/runbooks/azhl-001-roster-rollout.md): `roster:target` (stamp the
   database's deployment identity) → `roster:import --target …` (dry-run, note the PLAN
   CHECKSUM) → `roster:import --target … --apply --plan …` → `--verify` →
   `roster:publication --target … publish`.

Integration tests need `TEST_DATABASE_URL` (a **disposable, loopback** server URL whose user may
create databases, e.g. `postgresql://azhl:azhl_dev@localhost:5433/postgres`); without it they are
skipped locally and fail in CI. It must not equal `DATABASE_URL`; a remote server is refused
unless `TEST_DATABASE_DISPOSABLE_REMOTE=1` declares it disposable. Some suites create roles and
bypass triggers to simulate legacy states, so the user must be a superuser of that throwaway
server — never point it at shared infrastructure.

Only the Phase 1 entity subset is modeled today: `League`, `Season`, `Team`, `Player`
(minimal), `Game`, `Standing`, `NewsArticle`. Everything else in the product vision is
documented in `.claude/erd.md` but not yet migrated.
