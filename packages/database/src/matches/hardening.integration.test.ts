import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { loadSeasonStatistics } from "../statistics";
import { applyPrivateMetadata, parsePrivateMetadata, setPublicationState } from "../roster";
import {
  PACKAGE_ROOT,
  TEST_TARGET,
  V2,
  createAppIdentities,
  createTestDatabase,
  gate,
  hasTestDatabase,
  importReviewed,
  seed,
  waitForLockWait,
  type AppIdentities,
  type TestDatabase,
} from "../roster/test-support";
import {
  applyCalendarReconcile,
  applyProtocolImport,
  applyProtocolPublication,
  parseCalendarFile,
  parseProtocol,
  planCalendarReconcile,
  planProtocolImport,
  planProtocolPublication,
  verifyMatchData,
  type ExpectedResults,
  type ProtocolFile,
  type PublishAction,
} from "./index";

/**
 * AZHL-003-R2 audit remediation: privileges exercised with real statements under non-owner logins,
 * a complete rehearsal under dedicated identities, adversarial SQL against the publication
 * invariants, concurrency, consent correctness, historical corrections and seed races.
 */

const require = createRequire(import.meta.url);
const TSX_CLI = require.resolve("tsx/cli");
const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "data");
const rawProtocol = () =>
  JSON.parse(
    readFileSync(path.join(DATA, "protocols", "2026-27-reg-qar-uld-20261201-v1.json"), "utf8"),
  ) as Record<string, any>;
// The rehearsal replays only the 2026-12-01 opener, so it pins the opener's hand-written values
// (expected/2026-27-regular-season.expected.json grows with every published game).
const EXPECTED: ExpectedResults = {
  standings: {
    QAR: { gp: 1, w: 1, l: 0, sow: 0, sol: 0, pts: 2, gf: 5, ga: 4 },
    ULD: { gp: 1, w: 0, l: 1, sow: 0, sol: 0, pts: 0, gf: 4, ga: 5 },
    GAL: { gp: 0, w: 0, l: 0, sow: 0, sol: 0, pts: 0, gf: 0, ga: 0 },
    BUT: { gp: 0, w: 0, l: 0, sow: 0, sol: 0, pts: 0, gf: 0, ga: 0 },
  },
  scoring: {
    "azhl-p0002": [0, 4, 4],
    "azhl-p0015": [1, 3, 4],
    "azhl-p0004": [2, 1, 3],
    "azhl-p0005": [1, 1, 2],
    "azhl-p0014": [2, 0, 2],
    "azhl-p0007": [1, 0, 1],
    "azhl-p0001": [1, 0, 1],
    "azhl-p0020": [1, 0, 1],
    "azhl-p0006": [0, 1, 1],
    "azhl-p0003": [0, 1, 1],
  },
  totals: { goals: 9, assists: 11, points: 20, penalties: 1, penaltyMinutes: 2, powerPlayGoals: 1 },
};
const corrected = (version: string, edit: (raw: Record<string, any>) => void) => {
  const raw = rawProtocol();
  raw.version = version;
  raw.correctionReason = `test correction ${version}`;
  edit(raw);
  return parseProtocol(raw);
};

async function importAs(client: PrismaClient, protocol: ProtocolFile) {
  const plan = await client.$transaction((tx) =>
    planProtocolImport(tx, protocol, { target: TEST_TARGET }),
  );
  if (plan.status === "BLOCKED") throw new Error(plan.blockers.join("; "));
  return applyProtocolImport(client, protocol, {
    target: TEST_TARGET,
    planChecksum: plan.planChecksum,
  });
}
async function publishAs(
  client: PrismaClient,
  protocol: ProtocolFile,
  action: PublishAction = "publish",
  reason?: string,
) {
  const options = { target: TEST_TARGET, action, ...(reason ? { reason } : {}) };
  const plan = await client.$transaction((tx) => planProtocolPublication(tx, protocol, options));
  return applyProtocolPublication(client, protocol, {
    ...options,
    planChecksum: plan.planChecksum,
  });
}
const seasonOf = async (client: PrismaClient) => (await client.season.findFirstOrThrow()).id;

/** Columns that must never be readable by the web identity. */
const PRIVATE_PLAYER_COLUMNS = [
  "birthDate",
  "birthYear",
  "ageDisplayAuthorized",
  "heightCm",
  "weightKg",
  "measurementSource",
  "measurementsUpdatedAt",
  "archivedAt",
  "archiveReason",
];
const WEB_DENIED_TABLES = [
  "player_measurement_consents",
  "roster_operations",
  "player_identity_repairs",
  "roster_deployment_target",
  "game_protocols",
  "game_events",
  "game_participants",
  "match_operations",
  "_prisma_migrations",
];

describe.skipIf(!hasTestDatabase)(
  "AZHL-003-R2 rehearsal under dedicated identities (PostgreSQL)",
  () => {
    let db: TestDatabase;
    let ids: AppIdentities;
    let seasonId: string;
    const owner = () => db.prisma;

    beforeAll(async () => {
      // Fresh install of the full migration history, bootstrapped like a pre-AZHL-003 database
      // (superseded calendar) so the rehearsal includes the calendar reconciliation.
      db = await createTestDatabase("r2_rehearsal", { seed: false });
      seed(db.url, "prisma/fixtures/seed-pre-azhl003.ts");
      ids = await createAppIdentities(db, "rehearsal");
      seasonId = await seasonOf(owner());
    });
    afterAll(async () => {
      await ids?.cleanup();
      await db?.drop();
    });

    it("the identities are separate: no superuser, no membership in each other or the owner", async () => {
      const rows = await owner().$queryRawUnsafe<{ rolsuper: boolean; rolinherit: boolean }[]>(
        `SELECT rolsuper, rolinherit FROM pg_roles WHERE rolname IN ('${ids.roles.web}', '${ids.roles.operator}')`,
      );
      expect(rows).toEqual([
        { rolsuper: false, rolinherit: false },
        { rolsuper: false, rolinherit: false },
      ]);
      const [m] = await owner().$queryRawUnsafe<Record<string, boolean>[]>(
        `SELECT pg_has_role('${ids.roles.web}', '${ids.roles.operator}', 'MEMBER') AS web_in_operator,
              pg_has_role('${ids.roles.operator}', '${ids.roles.web}', 'MEMBER') AS operator_in_web,
              pg_has_role('${ids.roles.web}', current_user, 'MEMBER') AS web_in_owner,
              pg_has_role('${ids.roles.operator}', current_user, 'MEMBER') AS operator_in_owner,
              has_schema_privilege('${ids.roles.web}', 'public', 'CREATE') AS web_create,
              has_schema_privilege('${ids.roles.operator}', 'public', 'CREATE') AS operator_create`,
      );
      expect(Object.values(m!).every((v) => v === false)).toBe(true);
    });

    it("P0: the web login can't read a single private column or private table (real SELECTs)", async () => {
      for (const column of PRIVATE_PLAYER_COLUMNS)
        await expect(
          ids.web.$queryRawUnsafe(`SELECT "${column}" FROM players LIMIT 1`),
          column,
        ).rejects.toThrow(/permission denied/);
      await expect(ids.web.$queryRawUnsafe(`SELECT * FROM players LIMIT 1`)).rejects.toThrow(
        /permission denied/,
      );
      await expect(
        ids.web.$queryRawUnsafe(`SELECT count(*) FROM players WHERE "birthDate" IS NOT NULL`),
      ).rejects.toThrow(/permission denied/);
      for (const table of WEB_DENIED_TABLES)
        await expect(
          ids.web.$queryRawUnsafe(`SELECT 1 FROM "${table}" LIMIT 1`),
          table,
        ).rejects.toThrow(/permission denied/);
      // The public projection still works.
      const rows = await ids.web.$queryRawUnsafe<unknown[]>(
        `SELECT id, "importKey", "fullName", status, shoots, "portraitUrl" FROM players LIMIT 1`,
      );
      expect(Array.isArray(rows)).toBe(true);
      // Catalog cross-check for every column.
      const privileges = await owner().$queryRawUnsafe<{ column_name: string; ok: boolean }[]>(
        `SELECT column_name, has_column_privilege('${ids.roles.web}', 'players', column_name, 'SELECT') AS ok
       FROM information_schema.columns WHERE table_name = 'players'`,
      );
      for (const { column_name, ok } of privileges)
        expect(ok, column_name).toBe(
          ["id", "importKey", "fullName", "status", "shoots", "portraitUrl"].includes(column_name),
        );
    });

    it("P0: the web login writes nothing, creates nothing and can't execute the publication path", async () => {
      for (const statement of [
        `UPDATE standings SET points = 99`,
        `INSERT INTO news_articles (id, slug, title, excerpt, body, "updatedAt") VALUES ('x','x','x','x','x', now())`,
        `UPDATE games SET "homeScore" = 1`,
        `SELECT "azhl_publish_protocol"('x')`,
        `SELECT "azhl_withdraw_protocol"('x')`,
        `CREATE TABLE web_owned (id int)`,
        `CREATE VIEW leak AS SELECT 1`,
      ])
        await expect(ids.web.$executeRawUnsafe(statement), statement).rejects.toThrow(
          /permission denied/,
        );
    });

    it("P1.4: the operator runs the complete reviewed workflow; owner only bootstraps", async () => {
      const op = ids.operator;
      // Rosters v1 → v2, reviewed and published.
      await importReviewed(op);
      // Calendar reconciliation of the superseded calendar.
      const calendar = parseCalendarFile(
        JSON.parse(readFileSync(path.join(DATA, "2026-27-calendar-001.json"), "utf8")),
      );
      const plan = await op.$transaction((tx) =>
        planCalendarReconcile(tx, calendar, { target: TEST_TARGET }),
      );
      expect(plan.status).toBe("READY");
      await applyCalendarReconcile(op, calendar, {
        target: TEST_TARGET,
        planChecksum: plan.planChecksum,
      });
      // Today's seed (owner) adopts the confirmed opener and the 23 future fixtures.
      seed(db.url);
      await importReviewed(op, V2);
      await setPublicationState(op, {
        seasonId,
        target: TEST_TARGET,
        state: "PUBLISHED",
        reason: "rehearsal",
      });
      expect(await owner().game.count()).toBe(36);
      expect(
        await owner().game.count({
          where: { calendarStatus: "CONFIRMED", fixtureKey: { not: null } },
        }),
      ).toBe(24);
      // Protocol import + publication.
      await importAs(op, parseProtocol(rawProtocol()));
      await publishAs(op, parseProtocol(rawProtocol()));
      expect(
        await verifyMatchData(op, { target: TEST_TARGET, seasonId, expected: EXPECTED }),
      ).toMatchObject({
        problems: [],
        published: 1,
      });
    });

    it("P1.4: the web login reads published results through the projections only", async () => {
      const stats = await loadSeasonStatistics(ids.web, seasonId, "REGULAR_SEASON");
      const lines = [...stats.players!.values()];
      expect(lines.reduce((n, l) => n + l.goals, 0)).toBe(9);
      expect(lines.reduce((n, l) => n + l.assists, 0)).toBe(11);
      expect(lines.reduce((n, l) => n + l.points, 0)).toBe(20);
      // A pending correction draft is invisible to the web.
      const draft = corrected("2026-27-reg-qar-uld-20261201-v2", (raw) => {
        raw.events[8].player = { importKey: "azhl-p0014", number: 99 };
      });
      await importAs(ids.operator, draft);
      const visible = await ids.web.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM public_game_protocols`,
      );
      expect(visible[0]!.n).toBe(1);
      await expect(
        ids.web.$queryRawUnsafe(`SELECT input FROM public_game_protocols`),
      ).rejects.toThrow(/column .* does not exist/);
      const events = await ids.web.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM public_game_events`,
      );
      expect(events[0]!.n).toBe(10); // the draft's events are not exposed
    });

    it("P1.4: correction, withdrawal and re-issue under the operator identity", async () => {
      const op = ids.operator;
      const draft = corrected("2026-27-reg-qar-uld-20261201-v2", (raw) => {
        raw.events[8].player = { importKey: "azhl-p0014", number: 99 };
      });
      await publishAs(op, draft);
      let stats = await loadSeasonStatistics(ids.web, seasonId, "REGULAR_SEASON");
      const kazimov = (
        await owner().player.findUniqueOrThrow({ where: { importKey: "azhl-p0015" } })
      ).id;
      expect(stats.players!.get(kazimov)).toMatchObject({ goals: 0, assists: 3 });
      await publishAs(op, draft, "withdraw", "rehearsal");
      stats = await loadSeasonStatistics(ids.web, seasonId, "REGULAR_SEASON");
      expect(stats.players).toBeNull();
      expect((await owner().standing.findMany()).every((s) => s.points === 0)).toBe(true);
      await publishAs(op, parseProtocol(rawProtocol())); // the SUPERSEDED original is still publishable
      expect(
        await verifyMatchData(op, { target: TEST_TARGET, seasonId, expected: EXPECTED }),
      ).toMatchObject({ problems: [] });
    });

    it("P1.1: the operator can't bypass the publication path", async () => {
      const op = ids.operator;
      const published = await owner().gameProtocol.findFirstOrThrow({
        where: { state: "PUBLISHED" },
      });
      for (const statement of [
        `UPDATE game_protocols SET state = 'WITHDRAWN' WHERE id = '${published.id}'`,
        `UPDATE games SET "homeScore" = 9 WHERE id = '${published.gameId}'`,
        `UPDATE games SET status = 'SCHEDULED' WHERE id = '${published.gameId}'`,
        `UPDATE games SET "protocolManaged" = false WHERE id = '${published.gameId}'`,
        `DELETE FROM game_events`,
        `UPDATE game_events SET "jerseyNumber" = 1`,
        `DELETE FROM standings`,
        `TRUNCATE standings`,
      ])
        await expect(op.$executeRawUnsafe(statement), statement).rejects.toThrow(
          /permission denied/,
        );
      // Standings it may write are still verified at COMMIT.
      await expect(
        op.$executeRawUnsafe(`UPDATE standings SET points = points + 1`),
      ).rejects.toThrow(/standings of season .* are inconsistent/);
    });

    it("R3/F1: the operator can only insert a DRAFT revision without lifecycle timestamps", async () => {
      const op = ids.operator;
      const published = await owner().gameProtocol.findFirstOrThrow({
        where: { state: "PUBLISHED" },
      });
      const before = await owner().gameProtocol.findMany({ orderBy: { id: "asc" } });
      const insert = (n: number, state: string, timestamps = "NULL, NULL, NULL") =>
        `INSERT INTO game_protocols (id, "gameId", revision, state, version, "inputChecksum", source, "correctionReason",
           "homeScore", "awayScore", "decidedBy", "homePeriodScores", "awayPeriodScores", input,
           "publishedAt", "supersededAt", "withdrawnAt")
         VALUES ('f1-${n}', '${published.gameId}', ${60 + n}, '${state}', 'f1', 'f1-${n}', 'adversarial', 'adversarial',
           1, 0, 'REGULATION', '{1,0,0}', '{0,0,0}', '{}', ${timestamps})`;
      for (const statement of [
        insert(1, "PUBLISHED"),
        insert(2, "SUPERSEDED"),
        insert(3, "WITHDRAWN"),
        insert(4, "PUBLISHED", "now(), NULL, NULL"),
        insert(5, "DRAFT", "now(), NULL, NULL"),
        insert(6, "DRAFT", "NULL, now(), NULL"),
        insert(7, "DRAFT", "NULL, NULL, now()"),
      ])
        await expect(op.$executeRawUnsafe(statement), statement).rejects.toThrow(
          /must be a DRAFT without lifecycle timestamps/,
        );
      // The owner is held to the same rule; existing published history is untouched.
      await expect(owner().$executeRawUnsafe(insert(8, "SUPERSEDED"))).rejects.toThrow(
        /must be a DRAFT without lifecycle timestamps/,
      );
      expect(await owner().gameProtocol.findMany({ orderBy: { id: "asc" } })).toEqual(before);
    });
  },
);

describe.skipIf(!hasTestDatabase)(
  "AZHL-003-R2 publication invariants (PostgreSQL, adversarial SQL)",
  () => {
    let db: TestDatabase;
    let seasonId: string;
    let gameId: string;
    let draftId: string;
    const owner = () => db.prisma;
    // Batch transactions report errors raised at COMMIT (interactive ones don't — see the test
    // "Prisma interactive transactions hide COMMIT errors" below).
    const tx = (statements: string[]) =>
      owner().$transaction(statements.map((s) => owner().$executeRawUnsafe(s)));

    beforeAll(async () => {
      db = await createTestDatabase("r2_invariants");
      await importReviewed(owner());
      await importReviewed(owner(), V2);
      seasonId = await seasonOf(owner());
      gameId = (
        await owner().game.findUniqueOrThrow({
          where: { fixtureKey: "2026-27:REGULAR_SEASON:2026-12-01:QAR-ULD" },
        })
      ).id;
      await importAs(owner(), parseProtocol(rawProtocol()));
      draftId = (await owner().gameProtocol.findFirstOrThrow()).id;
    });
    afterAll(async () => db?.drop());

    it("even the owner can't mark a draft PUBLISHED without the game and standings agreeing", async () => {
      await expect(
        tx([`UPDATE game_protocols SET state = 'PUBLISHED' WHERE id = '${draftId}'`]),
      ).rejects.toThrow(/published protocol but game is SCHEDULED/);
      await expect(
        tx([
          `UPDATE game_protocols SET state = 'PUBLISHED' WHERE id = '${draftId}'`,
          `UPDATE games SET status = 'FINAL', "homeScore" = 5, "awayScore" = 4, "decidedBy" = 'REGULATION', "protocolManaged" = true, "homePeriodScores" = '{2,3,0}', "awayPeriodScores" = '{2,1,1}', "homeShots" = 29, "awayShots" = 15 WHERE id = '${gameId}'`,
        ]),
      ).rejects.toThrow(/standings of season .* are inconsistent/);
      expect((await owner().gameProtocol.findUniqueOrThrow({ where: { id: draftId } })).state).toBe(
        "DRAFT",
      );
    });

    it("Prisma interactive transactions hide COMMIT errors — the tooling checks constraints first", async () => {
      // Documented hazard: the database refuses the COMMIT, the interactive promise still resolves.
      await owner().$transaction(async (t) => {
        await t.$executeRawUnsafe(
          `UPDATE game_protocols SET state = 'PUBLISHED' WHERE id = '${draftId}'`,
        );
      });
      expect((await owner().gameProtocol.findUniqueOrThrow({ where: { id: draftId } })).state).toBe(
        "DRAFT",
      );
      // With SET CONSTRAINTS ALL IMMEDIATE (what every writer here does) the error surfaces.
      await expect(
        owner().$transaction(async (t) => {
          await t.$executeRawUnsafe(
            `UPDATE game_protocols SET state = 'PUBLISHED' WHERE id = '${draftId}'`,
          );
          await t.$executeRawUnsafe(`SET CONSTRAINTS ALL IMMEDIATE`);
        }),
      ).rejects.toThrow(/inconsistent/);
    });

    it("a game result can't drift from its published protocol, and protocol management is one-way", async () => {
      await publishAs(owner(), parseProtocol(rawProtocol()));
      await expect(
        tx([
          `UPDATE games SET "homeScore" = 6, "homePeriodScores" = '{3,3,0}' WHERE id = '${gameId}'`,
        ]),
      ).rejects.toThrow(/game result differs from its published protocol/);
      await expect(
        tx([`UPDATE games SET "homeShots" = 30 WHERE id = '${gameId}'`]),
      ).rejects.toThrow(/differs/);
      await expect(
        tx([`UPDATE games SET "protocolManaged" = false WHERE id = '${gameId}'`]),
      ).rejects.toThrow(/can never be cleared/);
      await expect(tx([`UPDATE standings SET points = 3 WHERE points = 2`])).rejects.toThrow(
        /inconsistent/,
      );
    });

    it("publication refuses a protocol whose events don't add up", async () => {
      // A draft whose period scores (as CHECK-valid numbers) disagree with its events.
      const pid = "r2-bad-draft";
      await tx([
        `INSERT INTO game_protocols (id, "gameId", revision, version, "inputChecksum", source, "correctionReason",
        "homeScore", "awayScore", "decidedBy", "homePeriodScores", "awayPeriodScores", input)
       VALUES ('${pid}', '${gameId}', 50, 'bad', 'bad-checksum', 'adversarial', 'adversarial', 1, 0, 'REGULATION', '{1,0,0}', '{0,0,0}', '{}')`,
      ]);
      await expect(tx([`SELECT "azhl_publish_protocol"('${pid}')`])).rejects.toThrow(
        /inconsistent/,
      );
      expect((await owner().gameProtocol.findUniqueOrThrow({ where: { id: pid } })).state).toBe(
        "DRAFT",
      );
    });

    it("required inputs can't slip through as SQL NULL", async () => {
      const protocol = await owner().gameProtocol.findFirstOrThrow({
        where: { id: "r2-bad-draft" },
      });
      const qar = (await owner().team.findUniqueOrThrow({ where: { abbreviation: "QAR" } })).id;
      const kislov = (
        await owner().player.findUniqueOrThrow({ where: { importKey: "azhl-p0004" } })
      ).id;
      const cases: [string, RegExp][] = [
        [
          `INSERT INTO game_events (id, "protocolId", sequence, type, period, "gameClockSeconds", "teamId", "playerId", "jerseyNumber")
         VALUES ('n1', '${protocol.id}', 1, 'PENALTY', 1, 60, '${qar}', '${kislov}', 13)`,
          /game_events_penalty_chk/,
        ],
        [
          `INSERT INTO game_events (id, "protocolId", sequence, type, period, "gameClockSeconds", "teamId", "playerId", "penaltyMinutes")
         VALUES ('n2', '${protocol.id}', 2, 'PENALTY', 1, 60, '${qar}', '${kislov}', 2)`,
          /game_events_penalty_chk/,
        ],
        [
          `INSERT INTO game_protocols (id, "gameId", revision, version, "inputChecksum", source, "homeScore", "awayScore", "decidedBy", "homePeriodScores", "awayPeriodScores", input)
         VALUES ('n3', '${gameId}', 51, 'v', 'c51', 's', 1, 0, 'REGULATION', '{1,0,0}', '{0,0,0}', '{}')`,
          /game_protocols_revision_chk/,
        ],
        [
          `INSERT INTO game_protocols (id, "gameId", revision, version, "inputChecksum", source, "correctionReason", "homeScore", "awayScore", "decidedBy", "homePeriodScores", "awayPeriodScores", input)
         VALUES ('n4', '${gameId}', 52, 'v', 'c52', 's', 'r', 1, 0, 'REGULATION', '{1,NULL,0}', '{0,0,0}', '{}')`,
          /game_protocols_counts_chk/,
        ],
        [
          `INSERT INTO game_protocols (id, "gameId", revision, version, "inputChecksum", source, "correctionReason", "homeScore", "awayScore", "decidedBy", "homePeriodScores", "awayPeriodScores", input)
         VALUES ('n5', '${gameId}', 53, 'v', 'c53', 's', 'r', 1, 0, 'REGULATION', NULL, '{0,0,0}', '{}')`,
          /game_protocols_counts_chk/,
        ],
        [
          `UPDATE games SET "calendarStatus" = 'VOIDED', "calendarNote" = NULL WHERE id <> '${gameId}'`,
          /games_voided_has_note_chk/,
        ],
        [
          `UPDATE players SET "heightCm" = 180, "measurementSource" = NULL, "measurementsUpdatedAt" = now() WHERE "importKey" = 'azhl-p0026'`,
          /players_measurement_source_chk/,
        ],
      ];
      // The probe fixture needs a non-opener game for the VOIDED case.
      await owner().game.create({
        data: {
          seasonId,
          startTime: new Date("2027-01-10T15:00:00Z"),
          venue: "x",
          homeTeamId: qar,
          awayTeamId: (await owner().team.findUniqueOrThrow({ where: { abbreviation: "GAL" } })).id,
        },
      });
      for (const [statement, pattern] of cases)
        await expect(tx([statement]), statement).rejects.toThrow(pattern);
    });

    it("an event insert and a publication can't interleave (FOR SHARE vs FOR UPDATE)", async () => {
      // A fresh correction draft; a concurrent writer adds an extra goal while publication runs.
      const draft = corrected("2026-27-reg-qar-uld-20261201-v7", (raw) => {
        raw.events[8].player = { importKey: "azhl-p0014", number: 99 };
      });
      const imported = await importAs(owner(), draft);
      const qar = (await owner().team.findUniqueOrThrow({ where: { abbreviation: "QAR" } })).id;
      const kislov = (
        await owner().player.findUniqueOrThrow({ where: { importKey: "azhl-p0004" } })
      ).id;
      const writer = (await import("@prisma/client")).PrismaClient;
      const other = new writer({ datasources: { db: { url: db.url } } });
      try {
        const hold = gate();
        const inserted = gate();
        const inserting = other.$transaction(
          async (t) => {
            await t.$executeRawUnsafe(
              `INSERT INTO game_events (id, "protocolId", sequence, type, period, "gameClockSeconds", "teamId", "playerId", "jerseyNumber")
             VALUES ('race-goal', '${imported.protocolId}', 99, 'GOAL', 3, 3000, '${qar}', '${kislov}', 13)`,
            );
            inserted.open();
            await hold.wait;
          },
          { timeout: 60_000 },
        );
        await inserted.wait;
        const publishing = publishAs(owner(), draft);
        await waitForLockWait(owner(), "%azhl_publish_protocol%");
        hold.open();
        await inserting;
        // The publication waited for the insert, then saw the extra goal and refused.
        await expect(publishing).rejects.toThrow(/inconsistent/);
        expect(
          (await owner().gameProtocol.findUniqueOrThrow({ where: { id: imported.protocolId! } }))
            .state,
        ).toBe("DRAFT");
      } finally {
        await other.$disconnect();
      }
      // And after publication, inserts into the revision are refused.
      const published = await owner().gameProtocol.findFirstOrThrow({
        where: { state: "PUBLISHED" },
      });
      await expect(
        tx([
          `INSERT INTO game_events (id, "protocolId", sequence, type, period, "gameClockSeconds", "teamId", "playerId", "jerseyNumber")
         VALUES ('late', '${published.id}', 98, 'GOAL', 3, 3000, '${qar}', '${kislov}', 13)`,
        ]),
      ).rejects.toThrow(/DRAFT protocol revision/);
    });

    it("concurrent publications of competing revisions: exactly one wins, the record stays consistent", async () => {
      const b = corrected("2026-27-reg-qar-uld-20261201-v8", (raw) => {
        raw.events[0].assists = [];
      });
      const c = corrected("2026-27-reg-qar-uld-20261201-v9", (raw) => {
        raw.events[1].assists = [];
      });
      await importAs(owner(), b);
      await importAs(owner(), c);
      const planB = await owner().$transaction((t) =>
        planProtocolPublication(t, b, { target: TEST_TARGET, action: "publish" }),
      );
      const planC = await owner().$transaction((t) =>
        planProtocolPublication(t, c, { target: TEST_TARGET, action: "publish" }),
      );
      const results = await Promise.allSettled([
        applyProtocolPublication(owner(), b, {
          target: TEST_TARGET,
          action: "publish",
          planChecksum: planB.planChecksum,
        }),
        applyProtocolPublication(owner(), c, {
          target: TEST_TARGET,
          action: "publish",
          planChecksum: planC.planChecksum,
        }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const loser = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(String(loser.reason)).toMatch(/no longer matches/); // the waiting stale plan is refused
      expect(await owner().gameProtocol.count({ where: { state: "PUBLISHED" } })).toBe(1);
      expect((await verifyMatchData(owner(), { target: TEST_TARGET, seasonId })).problems).toEqual(
        [],
      );
    });
  },
);

describe.skipIf(!hasTestDatabase)(
  "AZHL-003-R2 historical corrections and seed races (PostgreSQL)",
  () => {
    let db: TestDatabase;
    let seasonId: string;
    const owner = () => db.prisma;

    beforeAll(async () => {
      db = await createTestDatabase("r2_history");
      await importReviewed(owner());
      await importReviewed(owner(), V2);
      seasonId = await seasonOf(owner());
      await importAs(owner(), parseProtocol(rawProtocol()));
      await publishAs(owner(), parseProtocol(rawProtocol()));
    });
    afterAll(async () => db?.drop());

    it("a correction keeps the identities and numbers the original protocol recorded, after roster changes", async () => {
      const kislov = await owner().player.findUniqueOrThrow({ where: { importKey: "azhl-p0004" } });
      const gal = await owner().team.findUniqueOrThrow({ where: { abbreviation: "GAL" } });
      // Later: Kislov changes number and moves to GALA.
      await owner().rosterMembership.updateMany({
        where: { playerId: kislov.id },
        data: { jerseyNumber: 44, teamId: gal.id, line: null },
      });
      const fix = corrected("2026-27-reg-qar-uld-20261201-v2", (raw) => {
        raw.events[8].player = { importKey: "azhl-p0014", number: 99 };
      });
      const plan = await owner().$transaction((t) =>
        planProtocolImport(t, fix, { target: TEST_TARGET }),
      );
      expect(plan.status).toBe("READY");
      expect(plan.historicalReferences).toContain("azhl-p0004 QAR #13");
      expect(plan.newReferences).toEqual([]);
      await applyProtocolImport(owner(), fix, {
        target: TEST_TARGET,
        planChecksum: plan.planChecksum,
      });
      await publishAs(owner(), fix);
      expect((await verifyMatchData(owner(), { target: TEST_TARGET, seasonId })).problems).toEqual(
        [],
      );
      // A reference the earlier revisions never recorded is resolved against today's roster — and
      // Kislov is no longer a QARTAL #13 there.
      const wrong = corrected("2026-27-reg-qar-uld-20261201-v3", (raw) => {
        raw.events[1].assists = [{ importKey: "azhl-p0004", number: 13 }];
      });
      const historical = await owner().$transaction((t) =>
        planProtocolImport(t, wrong, { target: TEST_TARGET }),
      );
      expect(historical.status).toBe("READY"); // QAR #13 is recorded history for Kislov
      expect(historical.newReferences).toEqual([]);
      const unknown = corrected("2026-27-reg-qar-uld-20261201-v4", (raw) => {
        raw.events[1].assists = [{ importKey: "azhl-p0009", number: 99 }];
      });
      const review = await owner().$transaction((t) =>
        planProtocolImport(t, unknown, { target: TEST_TARGET }),
      );
      expect(review.newReferences).toEqual(["azhl-p0009 QAR #99"]);
      await owner().rosterMembership.updateMany({
        where: { playerId: kislov.id },
        data: {
          jerseyNumber: 13,
          line: 1,
          teamId: (await owner().team.findUniqueOrThrow({ where: { abbreviation: "QAR" } })).id,
        },
      });
    });

    it("concurrent seeds never duplicate a fixture, and keep the published result", async () => {
      const run = () =>
        new Promise<number>((resolve) => {
          const child = spawn(process.execPath, [TSX_CLI, "prisma/seed.ts"], {
            cwd: PACKAGE_ROOT,
            env: { ...process.env, DATABASE_URL: db.url },
            stdio: "ignore",
          });
          child.on("exit", (code) => resolve(code ?? 1));
        });
      const codes = await Promise.all([run(), run(), run()]);
      expect(codes).toEqual([0, 0, 0]);
      const games = await owner().game.findMany({ where: { fixtureKey: { not: null } } });
      expect(games).toHaveLength(24);
      expect(games.find((g) => g.status === "FINAL")).toMatchObject({
        status: "FINAL",
        homeScore: 5,
        awayScore: 4,
        fixtureKey: "2026-27:REGULAR_SEASON:2026-12-01:QAR-ULD",
      });
      expect(await owner().game.count()).toBe(24);
    });

    it("a seed racing a publication serializes on the match lock and leaves a consistent record", async () => {
      const fix = corrected("2026-27-reg-qar-uld-20261201-v5", (raw) => {
        raw.events[0].assists = [];
      });
      await importAs(owner(), fix);
      const seeding = new Promise<number>((resolve) => {
        const child = spawn(process.execPath, [TSX_CLI, "prisma/seed.ts"], {
          cwd: PACKAGE_ROOT,
          env: { ...process.env, DATABASE_URL: db.url },
          stdio: "ignore",
        });
        child.on("exit", (code) => resolve(code ?? 1));
      });
      await publishAs(owner(), fix);
      expect(await seeding).toBe(0);
      expect((await verifyMatchData(owner(), { target: TEST_TARGET, seasonId })).problems).toEqual(
        [],
      );
    });
  },
);

describe.skipIf(!hasTestDatabase)("AZHL-003-R2 consent correctness (PostgreSQL)", () => {
  let db: TestDatabase;
  let ids: AppIdentities;
  let n = 0;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baku" }).format(new Date());
  const meta = (players: unknown[], measurementSource?: string) =>
    parsePrivateMetadata(
      {
        version: `2026-27-private-${String(700 + ++n)}`,
        league: "azhl",
        season: "2026-27",
        ...(measurementSource ? { measurementSource } : {}),
        players,
      },
      today,
    );
  const apply = (file: ReturnType<typeof meta>) =>
    applyPrivateMetadata(ids.operator, file, { target: TEST_TARGET });
  const visible = async () =>
    (
      await ids.web.$queryRawUnsafe<{ playerId: string }[]>(
        `SELECT "playerId" FROM public_player_measurements`,
      )
    ).map((r) => r.playerId);
  let milos: string;
  const consent = (
    action: string,
    consentDate: string,
    evidenceReference: string,
    grantor?: string,
  ) => ({
    importKey: "azhl-p0026",
    measurementConsent: { action, consentDate, evidenceReference, ...(grantor ? { grantor } : {}) },
  });

  beforeAll(async () => {
    db = await createTestDatabase("r2_consent");
    await importReviewed(db.prisma);
    ids = await createAppIdentities(db, "consent");
    milos = (await db.prisma.player.findUniqueOrThrow({ where: { importKey: "azhl-p0026" } })).id;
    // Synthetic values only.
    await apply(
      meta(
        [{ importKey: "azhl-p0026", heightCm: 181, weightKg: 81, birthDate: "1990-01-01" }],
        "synthetic",
      ),
    );
  });
  afterAll(async () => {
    await ids?.cleanup();
    await db?.drop();
  });

  it("the web login can't read raw consent records, only the gated projection", async () => {
    await expect(
      ids.web.$queryRawUnsafe(`SELECT * FROM player_measurement_consents`),
    ).rejects.toThrow(/permission denied/);
    expect(await visible()).toEqual([]);
  });

  it("duplicate evidence is refused (plan and database)", async () => {
    await apply(meta([consent("GRANTED", "2026-11-01", "form-A", "PLAYER")]));
    expect(await visible()).toEqual([milos]);
    const plan = await ids.operator.$transaction((t) =>
      import("../roster").then(({ planPrivateMetadata }) =>
        planPrivateMetadata(t, meta([consent("REVOKED", "2026-11-02", "form-A")]), {
          target: TEST_TARGET,
        }),
      ),
    );
    expect(plan.blockers.join()).toMatch(/already recorded/);
    await expect(
      db.prisma.playerMeasurementConsent.create({
        data: {
          playerId: milos,
          action: "REVOKED",
          consentDate: new Date("2026-11-02"),
          evidenceReference: "form-A",
        },
      }),
    ).rejects.toThrow(/Unique constraint|duplicate key/);
  });

  it("an older grant recorded later never overrides a newer revocation; a same-day tie is a revocation", async () => {
    await apply(meta([consent("REVOKED", "2026-11-20", "email-B")]));
    expect(await visible()).toEqual([]);
    await apply(meta([consent("GRANTED", "2026-11-10", "form-C", "PLAYER")])); // late, older evidence
    expect(await visible()).toEqual([]);
    await apply(meta([consent("GRANTED", "2026-11-25", "form-D", "PLAYER")]));
    expect(await visible()).toEqual([milos]);
    await apply(meta([consent("REVOKED", "2026-11-25", "email-E")])); // same day as the grant
    expect(await visible()).toEqual([]);
    expect(await db.prisma.playerMeasurementConsent.count()).toBe(5); // full history kept
  });

  it("a corrected date of birth or name suspends a grant until consent is given again", async () => {
    await apply(meta([consent("GRANTED", "2026-11-26", "form-F", "PLAYER")]));
    expect(await visible()).toEqual([milos]);
    await apply(meta([{ importKey: "azhl-p0026", birthDate: "1991-01-01" }]));
    expect(await visible()).toEqual([]); // suspended: eligibility was established for another date
    await apply(meta([consent("GRANTED", "2026-11-27", "form-G", "PLAYER")]));
    expect(await visible()).toEqual([milos]);
    await db.prisma.player.update({
      where: { id: milos },
      data: { fullName: "Milos Krajc (corrected)" },
    });
    expect(await visible()).toEqual([]);
    await db.prisma.player.update({ where: { id: milos }, data: { fullName: "Milos Krajc" } });
    expect(await visible()).toEqual([milos]);
  });

  it("a date of birth correction that makes the player a minor at consent suspends a self-given grant", async () => {
    await apply(meta([{ importKey: "azhl-p0026", birthDate: "2012-01-01" }]));
    // The snapshot no longer matches, and the stored grantor (PLAYER) isn't eligible for a minor.
    expect(await visible()).toEqual([]);
    const rows = await db.prisma.playerMeasurementConsent.findMany({
      orderBy: { sequence: "asc" },
    });
    expect(rows.every((r) => r.fullNameAtConsent !== null)).toBe(true);
  });
});
