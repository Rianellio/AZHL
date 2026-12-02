/**
 * Integration-test support: every test file gets its own throwaway PostgreSQL database, built
 * from the committed migration history (never `db push`) and bootstrapped by the real seed.
 *
 * Needs TEST_DATABASE_URL — a connection to a DISPOSABLE server where the user may CREATE/DROP
 * DATABASE, e.g. postgresql://azhl:azhl_dev@localhost:5432/postgres. Without it the suites are
 * skipped locally but FAIL in CI, so a missing database can never turn into a silent green run.
 * It is never derived from DATABASE_URL, must not equal it, and must point at a loopback host
 * unless TEST_DATABASE_DISPOSABLE_REMOTE=1 explicitly declares a remote server disposable.
 * Only databases this module generated (azhl_it_*) are ever dropped.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import { applyRosterImport, planRosterImport } from "./apply";
import { ROSTER_2026_27_DRAFT_V1 } from "./manifests/2026-27-draft-v1";
import { ROSTER_2026_27_DRAFT_V2 } from "./manifests/2026-27-draft-v2";
import { setDeploymentTarget, readDeploymentTarget } from "./target";
import { recomputeStandingsInTransaction } from "../standings";
import { EMPTY_RECONCILIATION, type ReconciliationFile, type RosterManifest } from "./types";
import { parseManifest } from "./validate-manifest";

const require = createRequire(import.meta.url);
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const PRISMA_CLI = require.resolve("prisma/build/index.js");
const TSX_CLI = require.resolve("tsx/cli");
export const SCHEMA_PATH = path.join(PACKAGE_ROOT, "prisma", "schema.prisma");

export const ADMIN_URL = process.env.TEST_DATABASE_URL;
if (!ADMIN_URL && process.env.CI)
  throw new Error(
    "TEST_DATABASE_URL must be set in CI — integration tests cannot be skipped there.",
  );
if (ADMIN_URL) assertDisposableServer(ADMIN_URL, process.env.DATABASE_URL);
export const hasTestDatabase = Boolean(ADMIN_URL);

/** Refuses anything that isn't an explicitly disposable test server. */
export function assertDisposableServer(adminUrl: string, applicationUrl: string | undefined): void {
  let admin: URL;
  try {
    admin = new URL(adminUrl);
  } catch {
    throw new Error("TEST_DATABASE_URL is not a valid PostgreSQL URL");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(admin.hostname);
  if (!loopback && process.env.TEST_DATABASE_DISPOSABLE_REMOTE !== "1")
    throw new Error(
      "TEST_DATABASE_URL must point at a loopback (disposable) server; set TEST_DATABASE_DISPOSABLE_REMOTE=1 only for an explicitly disposable remote server",
    );
  if (applicationUrl) {
    try {
      const app = new URL(applicationUrl);
      const id = (u: URL) => `${u.hostname}:${u.port || "5432"}${u.pathname}`;
      if (id(app) === id(admin))
        throw new Error("TEST_DATABASE_URL must not be the application DATABASE_URL");
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("TEST_DATABASE_URL")) throw error;
    }
  }
}
if (!hasTestDatabase)
  console.warn(
    "[roster integration tests] TEST_DATABASE_URL not set — PostgreSQL integration suites SKIPPED.",
  );

function urlFor(database: string): string {
  const url = new URL(ADMIN_URL!);
  url.pathname = `/${database}`;
  return url.toString();
}

function run(cli: string, args: string[], databaseUrl: string): void {
  execFileSync(process.execPath, [cli, ...args], {
    cwd: PACKAGE_ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: "pipe",
  });
}

/** Runs a roster CLI exactly as an operator would (tsx, package cwd), capturing everything. */
export function runRosterCli(
  script: string,
  args: string[],
  databaseUrl: string,
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [TSX_CLI, `scripts/${script}.ts`, ...args], {
    cwd: PACKAGE_ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** `prisma migrate diff --from-url … --to-schema-datamodel … --exit-code`: 0 = no drift. */
export function migrationDriftExitCode(databaseUrl: string): number | null {
  return spawnSync(
    process.execPath,
    [
      PRISMA_CLI,
      "migrate",
      "diff",
      "--from-url",
      databaseUrl,
      "--to-schema-datamodel",
      SCHEMA_PATH,
      "--exit-code",
    ],
    { cwd: PACKAGE_ROOT, encoding: "utf8" },
  ).status;
}

/** Runs the Prisma CLI (package cwd) without throwing, capturing its output. */
export function runPrisma(
  args: string[],
  databaseUrl: string,
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [PRISMA_CLI, ...args], {
    cwd: PACKAGE_ROOT,
    env: { ...process.env, DATABASE_URL: databaseUrl },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

export function migrate(databaseUrl: string, schemaPath = SCHEMA_PATH): void {
  run(PRISMA_CLI, ["migrate", "deploy", "--schema", schemaPath], databaseUrl);
}

/** Bootstrap league/season/teams/fixtures/standings with the real seed script. */
export function seed(databaseUrl: string, script = "prisma/seed.ts"): void {
  run(TSX_CLI, [script], databaseUrl);
}

/** A schema directory holding only the migrations up to (and including) `lastMigration`. */
export function schemaAtMigration(lastMigration: string): {
  schemaPath: string;
  cleanup: () => void;
} {
  const dir = mkdtempSync(path.join(tmpdir(), "azhl-schema-"));
  const source = path.join(PACKAGE_ROOT, "prisma");
  cpSync(path.join(source, "schema.prisma"), path.join(dir, "schema.prisma"));
  for (const entry of readdirSync(path.join(source, "migrations"))) {
    if (entry === "migration_lock.toml" || entry <= lastMigration) {
      cpSync(path.join(source, "migrations", entry), path.join(dir, "migrations", entry), {
        recursive: true,
      });
    }
  }
  return {
    schemaPath: path.join(dir, "schema.prisma"),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

export type TestDatabase = {
  name: string;
  url: string;
  prisma: PrismaClient;
  drop: () => Promise<void>;
};

export const TEST_DATABASE_PREFIX = "azhl_it_";

async function withAdmin<T>(fn: (admin: PrismaClient) => Promise<T>): Promise<T> {
  const admin = new PrismaClient({ datasources: { db: { url: ADMIN_URL! } } });
  try {
    return await fn(admin);
  } finally {
    await admin.$disconnect();
  }
}

async function dropGenerated(name: string): Promise<void> {
  if (!name.startsWith(TEST_DATABASE_PREFIX))
    throw new Error("refusing to drop a non-test database");
  await withAdmin((admin) =>
    admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
  );
}

/**
 * Creates, migrates and seeds a generated database. Every failure after CREATE DATABASE —
 * migration, seed, client start — disconnects and drops it before rethrowing, so a broken
 * setup never leaves databases behind. `schemaPath` / `seedScript` exist to exercise exactly that.
 */
export async function createTestDatabase(
  label: string,
  options: { migrate?: boolean; seed?: boolean; schemaPath?: string; seedScript?: string } = {},
): Promise<TestDatabase> {
  const name = `${TEST_DATABASE_PREFIX}${label}_${process.pid}_${Date.now().toString(36)}`
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_");
  await withAdmin((admin) => admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`));

  const url = urlFor(name);
  let prisma: PrismaClient | undefined;
  try {
    if (options.migrate ?? true) migrate(url, options.schemaPath);
    if (options.seed ?? true) seed(url, options.seedScript);
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await prisma.$connect();
  } catch (error) {
    await prisma?.$disconnect().catch(() => undefined);
    await dropGenerated(name);
    throw error;
  }
  const client = prisma;
  return {
    name,
    url,
    prisma: client,
    drop: async () => {
      try {
        await client.$disconnect();
      } finally {
        await dropGenerated(name);
      }
    },
  };
}

/** A byte-identical copy (CREATE DATABASE … TEMPLATE) — the "independently configured clone". */
export async function cloneTestDatabase(
  source: TestDatabase,
  label: string,
): Promise<TestDatabase> {
  await source.prisma.$disconnect();
  const name = `${source.name}_${label}`.slice(0, 63);
  await withAdmin(async (admin) => {
    await admin.$executeRawUnsafe(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${source.name}' AND pid <> pg_backend_pid()`,
    );
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}" TEMPLATE "${source.name}"`);
  });
  const url = urlFor(name);
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  return {
    name,
    url,
    prisma,
    drop: async () => {
      try {
        await prisma.$disconnect();
      } finally {
        await dropGenerated(name);
      }
    },
  };
}

/** Polls pg_stat_activity until a backend of this database waits on a lock while running a
 * statement matching `queryLike` — deterministic interleaving by lock observation, not sleeps. */
export async function waitForLockWait(observer: PrismaClient, queryLike: string): Promise<void> {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const rows = await observer.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE ${queryLike}`;
    if ((rows[0]?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`no backend blocked on a lock running ${queryLike}`);
}

/** A promise plus its resolver — a gate one side of an interleaving waits on. */
export function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
}

/** Names of generated test databases currently on the server (for cleanup assertions). */
export async function listTestDatabases(): Promise<string[]> {
  return withAdmin(async (admin) => {
    const rows = await admin.$queryRawUnsafe<{ datname: string }[]>(
      `SELECT datname FROM pg_database WHERE datname LIKE '${TEST_DATABASE_PREFIX}%' ORDER BY datname`,
    );
    return rows.map((r) => r.datname);
  });
}

// ---------------------------------------------------------------------------------------------
// Reviewed roster bootstrap — the same plan → apply path operators and CI use.
// ---------------------------------------------------------------------------------------------

export const TEST_TARGET = "azhl-it";
export const V1: RosterManifest = parseManifest(
  JSON.parse(JSON.stringify(ROSTER_2026_27_DRAFT_V1)),
);
/** The current official roster: the successor of V1 (apply V1 first). */
export const V2: RosterManifest = parseManifest(
  JSON.parse(JSON.stringify(ROSTER_2026_27_DRAFT_V2)),
);

export async function ensureTestTarget(prisma: PrismaClient, name = TEST_TARGET): Promise<void> {
  if ((await readDeploymentTarget(prisma)) === null) await setDeploymentTarget(prisma, name, null);
}

/** Dry-run, then apply exactly the reviewed plan. */
export async function importReviewed(
  prisma: PrismaClient,
  manifest: RosterManifest = V1,
  reconciliation: ReconciliationFile = EMPTY_RECONCILIATION(manifest),
  target = TEST_TARGET,
) {
  await ensureTestTarget(prisma, target);
  const plan = await planRosterImport(prisma, manifest, reconciliation, { target });
  return applyRosterImport(prisma, manifest, reconciliation, {
    target,
    planChecksum: plan.planChecksum,
  });
}

/** Removes every roster row so a suite can start from a freshly bootstrapped state. (TRUNCATE
 * bypasses the row-level retention triggers — that is exactly why no application or operator
 * role may hold TRUNCATE on these tables; see the runbook's privilege section.) */
export async function resetRoster(prisma: PrismaClient): Promise<void> {
  await prisma.$executeRawUnsafe(
    `TRUNCATE "player_identity_repairs", "roster_publications", "roster_memberships", "roster_operations", "players" CASCADE`,
  );
}

/** Field-level snapshot of everything the roster importer must never touch. */
export async function unrelatedDataSnapshot(prisma: PrismaClient) {
  const [leagues, seasons, teams, games, standings, news] = await Promise.all([
    prisma.league.findMany({ orderBy: { id: "asc" } }),
    prisma.season.findMany({ orderBy: { id: "asc" } }),
    prisma.team.findMany({ orderBy: { id: "asc" } }),
    prisma.game.findMany({ orderBy: { id: "asc" } }),
    prisma.standing.findMany({ orderBy: { id: "asc" } }),
    prisma.newsArticle.findMany({ orderBy: { id: "asc" } }),
  ]);
  return JSON.parse(JSON.stringify({ leagues, seasons, teams, games, standings, news })) as unknown;
}

/** Whole-roster snapshot (players + memberships + operations) for "nothing was written" checks. */
export async function rosterSnapshot(prisma: PrismaClient) {
  const [players, memberships, operations] = await Promise.all([
    prisma.player.findMany({ orderBy: { id: "asc" } }),
    prisma.rosterMembership.findMany({ orderBy: { id: "asc" } }),
    prisma.rosterOperation.findMany({ orderBy: { id: "asc" } }),
  ]);
  return JSON.parse(JSON.stringify({ players, memberships, operations })) as unknown;
}

/**
 * Records a LEGACY final (a result without a protocol) the only consistent way: result and
 * standings in one transaction — the commit-time triggers refuse standings that disagree with the
 * FINAL regular-season games (AZHL-003-R2).
 */
export async function recordLegacyResult(
  prisma: PrismaClient,
  gameId: string,
  data: Prisma.GameUpdateInput,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const game = await tx.game.update({ where: { id: gameId }, data });
    await recomputeStandingsInTransaction(game.seasonId, tx);
  });
}

/** The repeatable grant script (prisma/roles/roster-role-grants.sql) for two given roles. */
export async function applyGrantScript(
  owner: PrismaClient,
  roles: { web: string; operator: string },
): Promise<void> {
  const script = readFileSync(
    path.join(PACKAGE_ROOT, "prisma", "roles", "roster-role-grants.sql"),
    "utf8",
  )
    .replace(/:"web_role"/g, `"${roles.web}"`)
    .replace(/:"operator_role"/g, `"${roles.operator}"`)
    .replace(/--[^\n]*/g, "");
  for (const statement of script.split(";").map((s) => s.trim()))
    if (statement) await owner.$executeRawUnsafe(statement);
}

export type AppIdentities = {
  roles: { web: string; operator: string };
  webUrl: string;
  operatorUrl: string;
  web: PrismaClient;
  operator: PrismaClient;
  cleanup: () => Promise<void>;
};

/**
 * Non-owner LOGIN roles for the web and operator identities of `database`, set up with exactly the
 * documented grant script. Privilege tests use these logins for real statements, never only the
 * catalog. Roles are cluster-wide, so every name is unique to this process and dropped afterwards.
 */
export async function createAppIdentities(
  database: TestDatabase,
  label: string,
): Promise<AppIdentities> {
  const suffix = `${label}_${process.pid}_${Date.now().toString(36)}`
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, "_");
  const roles = { web: `azhl_it_web_${suffix}`, operator: `azhl_it_op_${suffix}` };
  const password = "it-only-disposable";
  for (const role of Object.values(roles))
    await database.prisma.$executeRawUnsafe(
      `CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT PASSWORD '${password}'`,
    );
  await applyGrantScript(database.prisma, roles);
  const urlFor = (role: string) => {
    const url = new URL(database.url);
    url.username = role;
    url.password = password;
    return url.toString();
  };
  const webUrl = urlFor(roles.web);
  const operatorUrl = urlFor(roles.operator);
  const web = new PrismaClient({ datasources: { db: { url: webUrl } } });
  const operator = new PrismaClient({ datasources: { db: { url: operatorUrl } } });
  return {
    roles,
    webUrl,
    operatorUrl,
    web,
    operator,
    cleanup: async () => {
      await web.$disconnect();
      await operator.$disconnect();
      for (const role of Object.values(roles)) {
        await database.prisma.$executeRawUnsafe(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = '${role}'`,
        );
        await database.prisma.$executeRawUnsafe(`DROP OWNED BY "${role}"`);
        await database.prisma.$executeRawUnsafe(`DROP ROLE "${role}"`);
      }
    },
  };
}
