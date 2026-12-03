import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTestDatabase,
  hasTestDatabase,
  migrate,
  migrationDriftExitCode,
  schemaAtMigration,
  seed,
  type TestDatabase,
} from "./test-support";

const BASELINE = "20261015120000_align_regulation_2026_27";

describe.skipIf(!hasTestDatabase)(
  "migration 20261126120000_player_registry_rosters (PostgreSQL)",
  () => {
    describe("upgrade from the pre-AZHL-001 schema with legacy data", () => {
      let db: TestDatabase;
      let legacyPlayers: { id: string; fullName: string }[];
      let gamesBefore: unknown;
      let standingsBefore: unknown;

      beforeAll(async () => {
        db = await createTestDatabase("migrate_upgrade", { migrate: false, seed: false });
        const baseline = schemaAtMigration(BASELINE);
        try {
          migrate(db.url, baseline.schemaPath);
        } finally {
          baseline.cleanup();
        }
        // Legacy rows exactly as the old schema stored them (raw SQL: today's client no longer
        // matches that schema).
        await db.prisma.$executeRawUnsafe(
          `INSERT INTO leagues (id, name, "shortName", slug, "updatedAt") VALUES ('lg', 'Azerbaijan Hockey League', 'AZHL', 'azhl', now())`,
        );
        await db.prisma.$executeRawUnsafe(
          `INSERT INTO seasons (id, "leagueId", label, "startDate", "endDate", "isCurrent", "updatedAt") VALUES ('lg-current', 'lg', '2026-27', '2026-10-20', '2027-04-06', true, now())`,
        );
        await db.prisma
          .$executeRawUnsafe(`INSERT INTO teams (id, name, city, slug, abbreviation, "colorPrimary", "colorSecondary", "colorAccent", "updatedAt") VALUES
        ('t-qar', 'Qartal', 'Baku', 'qartal', 'QAR', '#000', '#fff', '#c00', now()),
        ('t-uld', 'Ulduz', 'Baku', 'ulduz', 'ULD', '#000', '#fff', '#00c', now())`);
        await db.prisma
          .$executeRawUnsafe(`INSERT INTO players (id, "teamId", "fullName", "jerseyNumber", position, "updatedAt") VALUES
        ('legacy-iusifli', 't-qar', 'Ismail Iusifli', 8, 'C', now()),
        ('legacy-demo', 't-uld', 'Elvin Zamanov', 15, 'G', now())`);
        await db.prisma
          .$executeRawUnsafe(`INSERT INTO games (id, "seasonId", status, "startTime", venue, "homeTeamId", "awayTeamId", "homeScore", "awayScore", "matchNumber", "decidedBy", "startTimeConfirmed", "updatedAt")
        VALUES ('g1', 'lg-current', 'FINAL', '2026-10-20T15:00:00Z', 'Rink', 't-qar', 't-uld', 3, 2, 1, 'SHOOTOUT', true, now())`);
        await db.prisma.$executeRawUnsafe(
          `INSERT INTO standings (id, "seasonId", "teamId", "gamesPlayed", points, rank, "updatedAt") VALUES ('s1', 'lg-current', 't-qar', 1, 2, 1, now())`,
        );
        gamesBefore = await db.prisma.$queryRawUnsafe(`SELECT * FROM games ORDER BY id`);
        standingsBefore = await db.prisma.$queryRawUnsafe(`SELECT * FROM standings ORDER BY id`);

        migrate(db.url); // full history → applies only the new migration
      });
      afterAll(async () => db?.drop());

      it("preserves legacy player ids and values without inventing anything", async () => {
        legacyPlayers = await db.prisma.player.findMany({ orderBy: { id: "asc" } });
        expect(legacyPlayers).toEqual([
          expect.objectContaining({
            id: "legacy-demo",
            fullName: "Elvin Zamanov",
            legacyJerseyNumber: 15,
            legacyPosition: "G",
            status: "ACTIVE",
            importKey: null,
            birthDate: null,
            birthYear: null,
            shoots: null,
            portraitUrl: null,
            ageDisplayAuthorized: false,
          }),
          expect.objectContaining({
            id: "legacy-iusifli",
            fullName: "Ismail Iusifli",
            legacyTeamId: "t-qar",
            legacyJerseyNumber: 8,
            importKey: null,
            birthDate: null,
          }),
        ]);
      });

      it("does not backfill season memberships from demo data", async () => {
        expect(await db.prisma.rosterMembership.count()).toBe(0);
      });

      it("leaves games and standings byte-for-byte unchanged", async () => {
        // Every pre-existing column; later migrations only add columns (AZHL-003, checked below).
        const columns = Object.keys((gamesBefore as Record<string, unknown>[])[0]!)
          .map((c) => `"${c}"`)
          .join(", ");
        expect(await db.prisma.$queryRawUnsafe(`SELECT ${columns} FROM games ORDER BY id`)).toEqual(
          gamesBefore,
        );
        expect(await db.prisma.$queryRawUnsafe(`SELECT * FROM standings ORDER BY id`)).toEqual(
          standingsBefore,
        );
      });

      it("AZHL-003: confirms an already-played game on the calendar and invents nothing else", async () => {
        expect(await db.prisma.game.findUniqueOrThrow({ where: { id: "g1" } })).toMatchObject({
          stage: "REGULAR_SEASON",
          calendarStatus: "CONFIRMED",
          calendarNote: null,
          legacyMatchNumber: null,
          matchNumber: 1,
        });
        expect(await db.prisma.gameProtocol.count()).toBe(0);
        expect(
          await db.prisma.player.findMany({
            where: { NOT: { heightCm: null } },
            select: { id: true },
          }),
        ).toEqual([]);
      });

      it("keeps the old seed's destructive player delete from succeeding once rosters exist", async () => {
        const season = await db.prisma.season.findFirstOrThrow();
        await db.prisma.rosterMembership.create({
          data: { playerId: "legacy-iusifli", seasonId: season.id, teamId: "t-qar" },
        });
        // Since AZHL-001-R1 the retention trigger refuses before the foreign key is even checked.
        await expect(db.prisma.player.deleteMany({})).rejects.toThrow(
          /permanent identity and is never deleted|foreign key constraint/i,
        );
        expect(await db.prisma.player.count()).toBe(2);
      });
    });

    describe("fresh database through the full migration history", () => {
      let db: TestDatabase;
      let ids: { season: string; season2: string; qar: string; uld: string };
      let n = 0;

      beforeAll(async () => {
        db = await createTestDatabase("migrate_fresh", { seed: false });
        seed(db.url);
        const season = await db.prisma.season.findFirstOrThrow();
        const season2 = await db.prisma.season.create({
          data: {
            leagueId: season.leagueId,
            label: "2027-28",
            startDate: new Date("2027-10-01"),
            endDate: new Date("2028-04-01"),
          },
        });
        const teams = await db.prisma.team.findMany();
        ids = {
          season: season.id,
          season2: season2.id,
          qar: teams.find((t) => t.abbreviation === "QAR")!.id,
          uld: teams.find((t) => t.abbreviation === "ULD")!.id,
        };
      });
      afterAll(async () => db?.drop());

      const player = async () =>
        (
          await db.prisma.player.create({
            data: { importKey: `azhl-p${String(9000 + n++)}`, fullName: `Fixture ${n}` },
          })
        ).id;
      const membership = async (data: Record<string, unknown>) =>
        db.prisma.rosterMembership.create({
          data: {
            playerId: await player(),
            seasonId: ids.season,
            teamId: ids.qar,
            ...data,
          } as never,
        });

      it("bootstraps without generating any player", async () => {
        expect(await db.prisma.player.count()).toBe(0);
        expect(await db.prisma.team.count()).toBe(4);
        // The seed holds only the league-confirmed calendar (Production QA Patch 1: 24 games).
        expect(await db.prisma.game.count()).toBe(24);
      });

      it.each<[string, Record<string, unknown>, RegExp]>([
        [
          "jersey number 0",
          { jerseyNumber: 0, jerseyNumberStatus: "CONFIRMED" },
          /roster_memberships_jersey_range_chk/,
        ],
        [
          "jersey number 100",
          { jerseyNumber: 100, jerseyNumberStatus: "CONFIRMED" },
          /roster_memberships_jersey_range_chk/,
        ],
        ["a number without a status", { jerseyNumber: 5 }, /roster_memberships_jersey_status_chk/],
        [
          "a status without a number",
          { jerseyNumberStatus: "PROVISIONAL" },
          /roster_memberships_jersey_status_chk/,
        ],
        ["line 0", { line: 0, position: "C" }, /roster_memberships_line_range_chk/],
        ["line 5", { line: 5, position: "C" }, /roster_memberships_line_range_chk/],
        [
          "a goaltender on a line",
          { line: 1, position: "G" },
          /roster_memberships_line_position_chk/,
        ],
        [
          "an imprecise forward on a line",
          { line: 1, position: "F" },
          /roster_memberships_line_position_chk/,
        ],
        ["an unknown position on a line", { line: 1 }, /roster_memberships_line_position_chk/],
        [
          "a reserve on a line",
          { line: 1, position: "C", rosterStatus: "RESERVE" },
          /roster_memberships_reserve_line_chk/,
        ],
      ])("rejects %s", async (_label, data, pattern) => {
        await expect(membership(data)).rejects.toThrow(pattern);
      });

      it("enforces one number per team and season, but allows it across teams and seasons", async () => {
        await membership({ jerseyNumber: 42, jerseyNumberStatus: "CONFIRMED" });
        await expect(
          membership({ jerseyNumber: 42, jerseyNumberStatus: "PROVISIONAL" }),
        ).rejects.toThrow(/Unique constraint/);
        await expect(
          membership({ jerseyNumber: 42, jerseyNumberStatus: "CONFIRMED", teamId: ids.uld }),
        ).resolves.toBeDefined();
        await expect(
          membership({ jerseyNumber: 42, jerseyNumberStatus: "CONFIRMED", seasonId: ids.season2 }),
        ).resolves.toBeDefined();
        // Unassigned numbers don't collide with each other.
        await membership({});
        await membership({});
      });

      it("enforces one player per line slot", async () => {
        await membership({ line: 2, position: "LD" });
        await expect(membership({ line: 2, position: "LD" })).rejects.toThrow(/Unique constraint/);
        await expect(membership({ line: 2, position: "RD" })).resolves.toBeDefined();
      });

      it("enforces one primary membership per player per season", async () => {
        const id = await player();
        await db.prisma.rosterMembership.create({
          data: { playerId: id, seasonId: ids.season, teamId: ids.qar },
        });
        await expect(
          db.prisma.rosterMembership.create({
            data: { playerId: id, seasonId: ids.season, teamId: ids.uld },
          }),
        ).rejects.toThrow(/Unique constraint/);
        await expect(
          db.prisma.rosterMembership.create({
            data: { playerId: id, seasonId: ids.season2, teamId: ids.uld },
          }),
        ).resolves.toBeDefined();
      });

      it("rejects dangling references", async () => {
        await expect(
          db.prisma.rosterMembership.create({
            data: { playerId: "missing", seasonId: ids.season, teamId: ids.qar },
          }),
        ).rejects.toThrow(/foreign key constraint/i);
      });

      it("keeps player ids and import keys immutable", async () => {
        const id = await player();
        await expect(
          db.prisma.player.update({ where: { id }, data: { importKey: "azhl-p0001" } }),
        ).rejects.toThrow(/importKey is immutable/);
        await expect(
          db.prisma.$executeRawUnsafe(`UPDATE players SET id = 'other' WHERE id = '${id}'`),
        ).rejects.toThrow(/id is immutable/);
        const unkeyed = await db.prisma.player.create({ data: { fullName: "Legacy Shape" } });
        await expect(
          db.prisma.player.update({ where: { id: unkeyed.id }, data: { importKey: "azhl-p0100" } }),
        ).resolves.toMatchObject({ importKey: "azhl-p0100" });
      });

      it("validates biography, portrait, archive and import-key shapes", async () => {
        await expect(
          db.prisma.player.create({
            data: { fullName: "X", birthDate: new Date("2001-05-05"), birthYear: 2002 },
          }),
        ).rejects.toThrow(/players_birth_consistency_chk/);
        await expect(
          db.prisma.player.create({ data: { fullName: "X", birthYear: 1800 } }),
        ).rejects.toThrow(/players_birth_year_range_chk/);
        await expect(
          db.prisma.player.create({
            data: { fullName: "X", portraitUrl: "https://example.com/face.jpg" },
          }),
        ).rejects.toThrow(/players_portrait_path_chk/);
        await expect(
          db.prisma.player.create({ data: { fullName: "X", status: "ARCHIVED" } }),
        ).rejects.toThrow(/players_archive_consistency_chk/);
        await expect(
          db.prisma.player.create({ data: { fullName: "X", importKey: "samir" } }),
        ).rejects.toThrow(/players_import_key_format_chk/);
        // A birth date is a calendar date: no time-zone component survives the round trip.
        const p = await db.prisma.player.create({
          data: {
            fullName: "Fictional Date",
            birthDate: new Date("2004-02-29T00:00:00Z"),
            birthYear: 2004,
          },
        });
        const raw = await db.prisma.$queryRawUnsafe<{ d: string }[]>(
          `SELECT "birthDate"::text AS d FROM players WHERE id = '${p.id}'`,
        );
        expect(raw[0]!.d).toBe("2004-02-29");
      });
    });
  },
);

const PRE_REMEDIATION = "20261126120000_player_registry_rosters";

describe.skipIf(!hasTestDatabase)(
  "migration 20261126210000_player_registry_hardening (PostgreSQL)",
  () => {
    /** A database at the pre-remediation AZHL-001 schema, with data written in that shape. */
    async function atPreRemediation(label: string, rows: string[]) {
      const db = await createTestDatabase(label, { migrate: false, seed: false });
      const schema = schemaAtMigration(PRE_REMEDIATION);
      try {
        migrate(db.url, schema.schemaPath);
      } finally {
        schema.cleanup();
      }
      for (const sql of [
        `INSERT INTO leagues (id, name, "shortName", slug, "updatedAt") VALUES ('lg', 'Azerbaijan Hockey League', 'AZHL', 'azhl', now())`,
        `INSERT INTO seasons (id, "leagueId", label, "startDate", "endDate", "isCurrent", "updatedAt") VALUES ('s1', 'lg', '2026-27', '2026-10-20', '2027-04-06', true, now())`,
        `INSERT INTO teams (id, name, city, slug, abbreviation, "colorPrimary", "colorSecondary", "colorAccent", "updatedAt") VALUES ('t-qar', 'Qartal', 'Baku', 'qartal', 'QAR', '#000', '#fff', '#c00', now()), ('t-old', 'Old', 'Baku', 'old', 'OLD', '#000', '#fff', '#c00', now())`,
        ...rows,
      ])
        await db.prisma.$executeRawUnsafe(sql);
      return db;
    }

    describe("upgrade from the pre-remediation AZHL-001 schema", () => {
      let db: TestDatabase;
      beforeAll(async () => {
        db = await atPreRemediation("harden_upgrade", [
          `INSERT INTO players (id, "importKey", "fullName", "teamId", "updatedAt") VALUES ('p-keyed', 'azhl-p0005', 'Ismail Yusifli', 't-old', now())`,
          `INSERT INTO players (id, "fullName", status, "archivedAt", "updatedAt") VALUES ('p-demo', 'Elvin Zamanov', 'ARCHIVED', now(), now())`,
          `INSERT INTO roster_memberships (id, "playerId", "seasonId", "teamId", "updatedAt") VALUES ('m1', 'p-keyed', 's1', 't-qar', now())`,
          // Physical order deliberately differs from apply order.
          `INSERT INTO roster_operations (id, kind, "seasonId", version, "inputChecksum", "planChecksum", summary, "appliedAt") VALUES
             ('op-late', 'JERSEY_UPDATE', 's1', '2026-27-numbers-001', 'c2', 'p2', '{}', '2026-11-26T12:00:00Z'),
             ('op-early', 'MANIFEST_IMPORT', 's1', '2026-27-draft-v1', 'c1', 'p1', '{}', '2026-11-26T10:00:00Z')`,
        ]);
        migrate(db.url); // full history → applies only the hardening migration
      });
      afterAll(async () => db?.drop());

      it("keeps every row and numbers existing operations in apply order", async () => {
        expect(await db.prisma.player.count()).toBe(2);
        expect(await db.prisma.rosterMembership.count()).toBe(1);
        const ops = await db.prisma.rosterOperation.findMany({ orderBy: { sequence: "asc" } });
        expect(ops.map((o) => [o.id, o.sequence, o.attempt])).toEqual([
          ["op-early", 1, 1],
          ["op-late", 2, 1],
        ]);
        const next = await db.prisma.rosterOperation.create({
          data: {
            kind: "PRIVATE_METADATA",
            seasonId: "s1",
            version: "v",
            inputChecksum: "x",
            planChecksum: "x",
            summary: {},
          },
        });
        expect(next.sequence).toBe(3);
      });

      it("now sets a deleted legacy team to NULL instead of deleting the identity", async () => {
        await db.prisma.$executeRawUnsafe(`DELETE FROM teams WHERE id = 't-old'`);
        expect(
          await db.prisma.player.findUniqueOrThrow({ where: { id: "p-keyed" } }),
        ).toMatchObject({
          importKey: "azhl-p0005",
          legacyTeamId: null,
        });
      });

      it("matches schema.prisma exactly (no drift)", () => {
        expect(migrationDriftExitCode(db.url)).toBe(0);
      });
    });

    it("refuses to upgrade data that violates the archive invariant, rolling back", async () => {
      const db = await atPreRemediation("harden_refuse", [
        `INSERT INTO players (id, "fullName", status, "archivedAt", "updatedAt") VALUES ('p-arch', 'Archived Member', 'ARCHIVED', now(), now())`,
        `INSERT INTO roster_memberships (id, "playerId", "seasonId", "teamId", "updatedAt") VALUES ('m1', 'p-arch', 's1', 't-qar', now())`,
      ]);
      try {
        expect(() => migrate(db.url)).toThrow();
        const tables = await db.prisma.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name IN ('player_identity_repairs', 'roster_publications')`,
        );
        expect(tables[0]!.n).toBe(0);
      } finally {
        await db.drop();
      }
    });

    it("a fresh database through the full history has no drift", async () => {
      const db = await createTestDatabase("harden_fresh", { seed: false });
      try {
        expect(migrationDriftExitCode(db.url)).toBe(0);
      } finally {
        await db.drop();
      }
    });
  },
);
