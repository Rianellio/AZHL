import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setPublicationState } from "@azhl/database/roster";
import {
  TEST_TARGET,
  createAppIdentities,
  createTestDatabase,
  hasTestDatabase,
  importReviewed,
  type AppIdentities,
  type TestDatabase,
} from "@azhl/database/testing";
import type * as PlayerService from "./player.service";
import { fakeStore } from "@/lib/server/portrait-fixtures";
import type { PortraitManifest, PortraitStorage } from "@/lib/server/portrait-storage.mjs";
import { resetPortraitCache } from "@/lib/server/portraits";
import { removePortrait } from "../../../../scripts/portraits.mjs";

// Next's data cache is a framework concern; the service logic under test is the query + mapping.
vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

/** Fields a public roster DTO may carry — anything else is a leak. */
const PUBLIC_FIELDS = [
  "avatarUrl",
  "fullName",
  "id",
  "jerseyNumber",
  "line",
  "portraitUrl",
  "position",
  "rosterStatus",
  "seasonStats",
  "shoots",
  "team",
  "teamId",
];
/** A profile additionally carries consent-gated measurements (AZHL-003) — nothing else. */
const PROFILE_FIELDS = [...PUBLIC_FIELDS, "measurements"].sort();

describe.skipIf(!hasTestDatabase)("player.service against PostgreSQL", () => {
  let db: TestDatabase;
  let identities: AppIdentities;
  let service: typeof PlayerService;
  let archivedId: string;
  let seasonId: string;
  let portraitId: string;
  let portraitStorage: PortraitStorage;
  let portraitManifest: PortraitManifest;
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
    // A fictional official portrait for azhl-p0005, in a store outside the repository.
    // azhl-p0901 / azhl-p0902 also have stored portraits but are never publicly visible.
    const portraits = await fakeStore(["azhl-p0005", "azhl-p0901", "azhl-p0902"]);
    portraitManifest = portraits.manifest;
    process.env.PORTRAIT_STORAGE = "filesystem";
    process.env.PORTRAIT_ASSET_DIR = portraits.dir!;
    portraitStorage = portraits.storage;
    portraitId = portraits.manifest.portraits["azhl-p0005"]!.id;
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
    // Players with an import key and a stored portrait who are NOT publicly visible: one archived,
    // one active but without a membership in the current season.
    await db.prisma.player.create({
      data: {
        fullName: "Archived Keyed",
        importKey: "azhl-p0901",
        status: "ARCHIVED",
        archivedAt: new Date(),
        archiveReason: "demo",
      },
    });
    await db.prisma.player.create({ data: { fullName: "Off Roster", importKey: "azhl-p0902" } });
    // Fictional biography data.
    await db.prisma.player.update({
      // azhl-p0007 has no official AZHL-004 portrait, so the stored path is what applies.
      where: { importKey: "azhl-p0007" },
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

    // The service runs as the restricted web login (deny-by-default grants, AZHL-003-R2), never
    // as the owner — every public query here is proven to work under the deployment privileges.
    identities = await createAppIdentities(db, "web_service");
    process.env.DATABASE_URL = identities.webUrl;
    service = await import("./player.service");
  });
  afterAll(async () => {
    const { prisma } = await import("@/lib/server/db");
    await prisma.$disconnect();
    await identities?.cleanup();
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
    expect(Object.keys(yusifli!).sort()).toEqual(PROFILE_FIELDS);
  });

  it("never publishes an age — authorized, unauthorized, year-only or revoked (AZHL-001-02)", async () => {
    for (const key of ["azhl-p0002", "azhl-p0003", "azhl-p0004"]) {
      const p = await profile(await idOf(key));
      expect(p).not.toHaveProperty("age");
      expect(Object.keys(p!).sort()).toEqual(PROFILE_FIELDS);
      expect(JSON.stringify(p)).not.toMatch(/2000-06-15|birth|ageDisplay/i);
    }
    await db.prisma.player.update({
      where: { importKey: "azhl-p0002" },
      data: { ageDisplayAuthorized: false },
    });
    expect(await profile(await idOf("azhl-p0002"))).not.toHaveProperty("age");
    expect("authorizedAge" in service).toBe(false); // no public age computation exists
  });

  it("resolves official portraits to opaque, content-versioned URLs, then a stored portrait, else the placeholder", async () => {
    const official = await profile(await idOf("azhl-p0005"));
    expect(official!.portraitUrl).toMatch(
      new RegExp(`^/portraits/${portraitId}/profile[.][0-9a-f]{16}[.]webp$`),
    );
    expect(official!.avatarUrl).toMatch(
      new RegExp(`^/portraits/${portraitId}/avatar[.][0-9a-f]{16}[.]webp$`),
    );
    expect(JSON.stringify(official)).not.toMatch(/azhl-p\d{4}/);
    // No official photo: an operator-set portraitUrl serves both sizes.
    expect(await profile(await idOf("azhl-p0007"))).toMatchObject({
      portraitUrl: "/players/fixture-portrait.webp",
      avatarUrl: "/players/fixture-portrait.webp",
    });
    // Neither: placeholder.
    expect(await profile(await idOf("azhl-p0009"))).toMatchObject({
      portraitUrl: null,
      avatarUrl: null,
    });
  });

  it("serves a portrait only while the player is publicly visible", async () => {
    const { GET } = await import("@/app/portraits/[id]/[file]/route");
    const url = (await profile(await idOf("azhl-p0005")))!.avatarUrl!;
    const [, , id, file] = url.split("/");
    const get = (fileName = file!, publicId = id!) =>
      GET(new Request(`http://localhost${url}`), {
        params: Promise.resolve({ id: publicId, file: fileName }),
      });

    const ok = await get();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/webp");
    expect(ok.headers.get("cache-control")).toBe("private, max-age=60, must-revalidate");
    expect(ok.headers.get("x-robots-tag")).toBe("noindex, noimageindex");

    // Stale/guessed versions, the other variant's hash and the import key never resolve.
    expect((await get(file!.replace(/\.[0-9a-f]{16}\./, ".0000000000000000."))).status).toBe(404);
    expect((await get(file!.replace("avatar", "profile"))).status).toBe(404);
    expect((await get(file!, "azhl-p0005")).status).toBe(404);

    // Maintenance hides every portrait, including direct image requests (once the 30 s gate
    // cache has expired — resetPortraitGateCache stands in for that).
    await publish("MAINTENANCE");
    service.resetPortraitGateCache();
    try {
      expect(await service.isPortraitPublic("azhl-p0005")).toBe(false);
      expect((await get()).status).toBe(404);
    } finally {
      await publish("PUBLISHED");
      service.resetPortraitGateCache();
    }
    expect((await get()).status).toBe(200);

    // A stored portrait of an archived player, or of an active player without a membership in
    // the current season, is never served — even with its exact, current URL.
    for (const key of ["azhl-p0901", "azhl-p0902"]) {
      expect(await service.isPortraitPublic(key)).toBe(false);
      const entry = portraitManifest.portraits[key]!;
      for (const variant of ["profile", "avatar"] as const)
        expect((await get(`${variant}.${entry[variant]}.webp`, entry.id)).status).toBe(404);
    }
  });

  it("refuses missing and corrupted objects, and stops serving a withdrawn portrait", async () => {
    const { GET } = await import("@/app/portraits/[id]/[file]/route");
    const { portraitUrl, avatarUrl } = (await profile(await idOf("azhl-p0005")))!;
    const get = (url: string) => {
      const [, , id, file] = url.split("/");
      return GET(new Request(`http://localhost${url}`), {
        params: Promise.resolve({ id: id!, file: file! }),
      });
    };
    const keyOf = (url: string) => url.slice(1); // "/portraits/…" → "portraits/…"
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect((await get(portraitUrl!)).status).toBe(200);
      // Corrupted object (same key, different bytes).
      const original = (await portraitStorage.get(keyOf(portraitUrl!)))!;
      const corrupted = Buffer.from(original);
      corrupted[25] = corrupted[25]! ^ 0xff;
      await portraitStorage.put(keyOf(portraitUrl!), corrupted, "image/webp");
      expect((await get(portraitUrl!)).status).toBe(404);
      await portraitStorage.put(keyOf(portraitUrl!), original, "image/webp");
      expect((await get(portraitUrl!)).status).toBe(200);
      // Missing object.
      const avatar = (await portraitStorage.get(keyOf(avatarUrl!)))!;
      await portraitStorage.delete(keyOf(avatarUrl!));
      expect((await get(avatarUrl!)).status).toBe(404);
      await portraitStorage.put(keyOf(avatarUrl!), avatar, "image/webp");
      // Withdrawal: the URL stops resolving and the profile falls back to the placeholder.
      await removePortrait({ storage: portraitStorage, key: "azhl-p0005" });
      resetPortraitCache(); // = the manifest TTL elapsing
      expect((await get(portraitUrl!)).status).toBe(404);
      expect((await get(avatarUrl!)).status).toBe(404);
      expect(await profile(await idOf("azhl-p0005"))).toMatchObject({
        portraitUrl: null,
        avatarUrl: null,
      });
    } finally {
      errors.mockRestore();
    }
  });
});
