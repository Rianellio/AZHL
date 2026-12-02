/**
 * AZHL-001-D2 — the public player service on the 2026-27-draft-v2 roster (v1, then its reviewed
 * successor v2). Separate file: the service's Prisma client is a per-process singleton.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setPublicationState } from "@azhl/database/roster";
import {
  TEST_TARGET,
  V1,
  V2,
  createAppIdentities,
  createTestDatabase,
  hasTestDatabase,
  importReviewed,
  type AppIdentities,
  type TestDatabase,
} from "@azhl/database/testing";
import type * as PlayerService from "./player.service";

vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

describe.skipIf(!hasTestDatabase)(
  "player.service on the 2026-27-draft-v2 roster (AZHL-001-D2)",
  () => {
    let db: TestDatabase;
    let identities: AppIdentities;
    let service: typeof PlayerService;

    beforeAll(async () => {
      db = await createTestDatabase("web_service_v2");
      await importReviewed(db.prisma, V1);
      await importReviewed(db.prisma, V2);
      const seasonId = (await db.prisma.season.findFirstOrThrow({ where: { label: "2026-27" } }))
        .id;
      await setPublicationState(db.prisma, {
        seasonId,
        target: TEST_TARGET,
        state: "PUBLISHED",
        reason: "test",
      });
      // The service runs as the restricted web login (deny-by-default grants, AZHL-003-R2), never
      // as the owner — every public query here is proven to work under the deployment privileges.
      identities = await createAppIdentities(db, "web_v2");
      process.env.DATABASE_URL = identities.webUrl;
      service = await import("./player.service");
    });
    afterAll(async () => {
      const { prisma } = await import("@/lib/server/db");
      await prisma.$disconnect();
      await identities?.cleanup();
      await db?.drop();
    });

    it("serves 55 players with BUTA's goaltender and only confirmed numbers", async () => {
      const read = await service.getAllPlayers();
      if (!read.available) throw new Error("roster unexpectedly in maintenance");
      expect(read.data).toHaveLength(55);
      const buta = await db.prisma.team.findUniqueOrThrow({ where: { abbreviation: "BUT" } });
      const butaRead = await service.getPlayersByTeamId(buta.id);
      if (!butaRead.available) throw new Error("roster unexpectedly in maintenance");
      expect(butaRead.data.filter((p) => p.position === "G").map((p) => p.fullName)).toEqual([
        "Abucamal Mammadaliyev",
      ]);
      // 46 confirmed numbers are public; the 9 provisional placeholders never are.
      expect(read.data.filter((p) => p.jerseyNumber !== null)).toHaveLength(46);
      const hidden = read.data.filter((p) => p.jerseyNumber === null).map((p) => p.fullName);
      expect(hidden).toHaveLength(9);
      expect(hidden).toEqual(
        expect.arrayContaining(["Togrul Rahimov", "Rashid Rahimov", "Jamal Amirbayov"]),
      );
      expect(JSON.stringify(read.data)).not.toMatch(/PROVISIONAL|azhl-p\d{4}/);
    });
  },
);
