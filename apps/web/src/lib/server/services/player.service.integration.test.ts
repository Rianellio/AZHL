import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setPublicationState } from "@azhl/database/roster";
import {
  TEST_TARGET,
  createTestDatabase,
  hasTestDatabase,
  importReviewed,
  type TestDatabase,
} from "@azhl/database/testing";
import type * as PlayerService from "./player.service";

// Next's data cache is a framework concern; the service logic under test is the query + mapping.
vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

/** Fields a public roster DTO may carry — anything else is a leak. */
const PUBLIC_FIELDS = [
  "fullName",
  "id",
  "jerseyNumber",
  "line",
  "portraitUrl",
  "position",
  "rosterStatus",
  "shoots",
  "team",
  "teamId",
];

describe.skipIf(!hasTestDatabase)("player.service against PostgreSQL", () => {
  let db: TestDatabase;
  let service: typeof PlayerService;
  let archivedId: string;
  let seasonId: string;
  const idOf = async (importKey: string) =>
    (await db.prisma.player.findUniqueOrThrow({ where: { importKey } })).id;
  const publish = (state: "PUBLISHED" | "MAINTENANCE") =>
    setPublicationState(db.prisma, { seasonId, target: TEST_TARGET, state, reason: "test" });
  /** Unwraps a published read (fails the test if the roster is unexpectedly unavailable). */
  const published = <T>(read: PlayerService.RosterRead<T>): T => {
    if (!read.available) throw new Error("roster unexpectedly in maintenance");
    return read.data;
  };
  const allPlayers = async () => published(await service.getAllPlayers());
  const profile = async (id: string) => published(await service.getPlayerById(id));

  beforeAll(async () => {
    db = await createTestDatabase("web_service");
    await importReviewed(db.prisma);
    seasonId = (await db.prisma.season.findFirstOrThrow({ where: { label: "2026-27" } })).id;
    // An archived demo record, the way the reconciliation leaves it (since AZHL-001-R1 the
    // database refuses memberships for archived players, so it has none).
    const archived = await db.prisma.player.create({
      data: {
        fullName: "Archived Demo",
        status: "ARCHIVED",
        archivedAt: new Date(),
        archiveReason: "demo",
      },
    });
    archivedId = archived.id;
    // Fictional biography data.
    await db.prisma.player.update({
      where: { importKey: "azhl-p0001" },
      data: { portraitUrl: "/players/fixture-portrait.webp" },
    });
    await db.prisma.player.update({
      where: { importKey: "azhl-p0002" },
      data: {
        birthDate: new Date("2000-06-15T00:00:00Z"),
        birthYear: 2000,
        ageDisplayAuthorized: true,
      },
    });
    await db.prisma.player.update({
      where: { importKey: "azhl-p0003" },
      data: { birthDate: new Date("2000-06-15T00:00:00Z"), ageDisplayAuthorized: false },
    });
    await db.prisma.player.update({
      where: { importKey: "azhl-p0004" },
      data: { birthYear: 2001, ageDisplayAuthorized: true },
    });

    process.env.DATABASE_URL = db.url;
    service = await import("./player.service");
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/server/db");
    await prisma.$disconnect();
    await db?.drop();
  });

  describe("publication gate (AZHL-001-05)", () => {
    it("serves the maintenance state, not an empty roster, until the season is published", async () => {
      expect(await service.getAllPlayers()).toEqual({ available: false });
      expect(await service.getPlayerById(await idOf("azhl-p0005"))).toEqual({ available: false });
      const qar = await db.prisma.team.findUniqueOrThrow({ where: { abbreviation: "QAR" } });
      expect(await service.getPlayersByTeamId(qar.id)).toEqual({ available: false });
      await publish("PUBLISHED");
      expect(await allPlayers()).toHaveLength(50);
    });

    it("applies a maintenance switch on the very next read (no cache)", async () => {
      await publish("MAINTENANCE");
      expect((await service.getAllPlayers()).available).toBe(false);
      await publish("PUBLISHED");
      expect((await service.getAllPlayers()).available).toBe(true);
    });

    it("treats an unreadable publication state (app ahead of migration) as maintenance", async () => {
      await db.prisma.$executeRawUnsafe(
        `ALTER TABLE roster_publications RENAME TO roster_publications_hidden`,
      );
      try {
        expect(await service.getAllPlayers()).toEqual({ available: false });
      } finally {
        await db.prisma.$executeRawUnsafe(
          `ALTER TABLE roster_publications_hidden RENAME TO roster_publications`,
        );
      }
    });

    it("previews an unpublished roster only with the explicit non-production override", async () => {
      await publish("MAINTENANCE");
      try {
        process.env.ROSTER_PUBLICATION_PREVIEW = "1";
        expect((await service.getAllPlayers()).available).toBe(true);
        process.env.VERCEL_ENV = "production";
        expect((await service.getAllPlayers()).available).toBe(false);
      } finally {
        delete process.env.ROSTER_PUBLICATION_PREVIEW;
        delete process.env.VERCEL_ENV;
        await publish("PUBLISHED");
      }
    });
  });

  it("lists all 50 active roster players and nothing archived", async () => {
    const players = await allPlayers();
    expect(players).toHaveLength(50);
    expect(players.map((p) => p.id)).not.toContain(archivedId);
    expect(new Set(players.map((p) => p.id)).size).toBe(50);
  });

  it("never exposes provisional numbers, birth data or internal identifiers", async () => {
    const players = await allPlayers();
    expect(players.filter((p) => p.jerseyNumber !== null)).toHaveLength(13);
    expect(players.find((p) => p.fullName === "Togrul Rahimov")!.jerseyNumber).toBeNull(); // provisional #78
    for (const p of players) expect(Object.keys(p).sort()).toEqual(PUBLIC_FIELDS);
    const serialized = JSON.stringify(players);
    for (const leak of [
      "birthDate",
      "birthYear",
      "importKey",
      "azhl-p",
      "jerseyNumberStatus",
      "PROVISIONAL",
      "ageDisplayAuthorized",
      "legacy",
      "2000-06-15",
    ]) {
      expect(serialized).not.toContain(leak);
    }
  });

  it("keeps the two Orkhan Kazimov players distinct", async () => {
    const orkhans = (await allPlayers()).filter((p) => p.fullName === "Orkhan Kazimov");
    expect(orkhans.map((p) => [p.jerseyNumber, p.position]).sort()).toEqual([
      [20, "G"],
      [7, "RW"],
    ]);
    expect(orkhans[0]!.id).not.toBe(orkhans[1]!.id);
  });

  it("returns team rosters, including a team with no permanent goaltender", async () => {
    const buta = await db.prisma.team.findUniqueOrThrow({ where: { abbreviation: "BUT" } });
    const roster = published(await service.getPlayersByTeamId(buta.id));
    expect(roster).toHaveLength(12);
    expect(roster.filter((p) => p.position === "G")).toEqual([]);
    expect(roster.find((p) => p.fullName === "Ellada Gadirova")).toMatchObject({
      position: null,
      rosterStatus: "RESERVE",
    });
    expect(roster.find((p) => p.fullName === "Rashid Rahimov")).toMatchObject({
      position: "F",
      line: null,
      jerseyNumber: null,
    });
  });

  it("serves profiles by immutable id and hides archived ones", async () => {
    expect(await profile(archivedId)).toBeNull();
    expect(await profile("does-not-exist")).toBeNull();
    const yusifli = await profile(await idOf("azhl-p0005"));
    expect(yusifli).toMatchObject({
      fullName: "Ismail Yusifli",
      jerseyNumber: 8,
      position: "RD",
      line: 1,
      shoots: "L",
    });
    expect(Object.keys(yusifli!).sort()).toEqual(PUBLIC_FIELDS);
  });

  it("never publishes an age — authorized, unauthorized, year-only or revoked (AZHL-001-02)", async () => {
    for (const key of ["azhl-p0002", "azhl-p0003", "azhl-p0004"]) {
      const p = await profile(await idOf(key));
      expect(p).not.toHaveProperty("age");
      expect(Object.keys(p!).sort()).toEqual(PUBLIC_FIELDS);
      expect(JSON.stringify(p)).not.toMatch(/2000-06-15|birth|ageDisplay/i);
    }
    await db.prisma.player.update({
      where: { importKey: "azhl-p0002" },
      data: { ageDisplayAuthorized: false },
    });
    expect(await profile(await idOf("azhl-p0002"))).not.toHaveProperty("age");
    expect("authorizedAge" in service).toBe(false); // no public age computation exists
  });

  it("passes a published portrait through and leaves others on the placeholder", async () => {
    expect((await profile(await idOf("azhl-p0001")))!.portraitUrl).toBe(
      "/players/fixture-portrait.webp",
    );
    expect((await profile(await idOf("azhl-p0005")))!.portraitUrl).toBeNull();
  });
});
