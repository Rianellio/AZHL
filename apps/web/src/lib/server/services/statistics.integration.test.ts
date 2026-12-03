import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  applyProtocolImport,
  applyProtocolPublication,
  parseProtocol,
  planProtocolImport,
  planProtocolPublication,
  type ProtocolFile,
  type PublishAction,
} from "@azhl/database/matches";
import {
  applyPrivateMetadata,
  parsePrivateMetadata,
  setPublicationState,
} from "@azhl/database/roster";
import {
  TEST_TARGET,
  V2,
  createAppIdentities,
  createTestDatabase,
  hasTestDatabase,
  importReviewed,
  type AppIdentities,
  type TestDatabase,
} from "@azhl/database/testing";
import type * as PlayerService from "./player.service";
import type * as GameProtocolService from "./game-protocol.service";

// Season/team lookups still use Next's data cache (they carry no results); results, standings and
// statistics are uncached (AZHL-003-R2), so this pass-through doesn't hide staleness here. The
// built-application HTTP check (apps/web/scripts/http-release-check.test.ts) covers the routes.
vi.mock("next/cache", () => ({
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));

const PROTOCOL = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../../../../packages/database/src/matches/data/protocols/2026-27-reg-qar-uld-20261201-v1.json",
);

describe.skipIf(!hasTestDatabase)(
  "public statistics, game center and measurement privacy under the web login (AZHL-003-R2)",
  () => {
    let db: TestDatabase;
    let identities: AppIdentities;
    let players: typeof PlayerService;
    let center: typeof GameProtocolService;
    let seasonId: string;
    let gameId: string;
    let teamIds: { home: string; away: string };
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Baku" }).format(new Date());
    const idOf = async (importKey: string) =>
      (await db.prisma.player.findUniqueOrThrow({ where: { importKey } })).id;
    const original = () => parseProtocol(JSON.parse(readFileSync(PROTOCOL, "utf8")));
    const correction = () => {
      const raw = JSON.parse(readFileSync(PROTOCOL, "utf8"));
      raw.version = "2026-27-reg-qar-uld-20261201-v2";
      raw.correctionReason = "test correction";
      raw.events[8].player = { importKey: "azhl-p0014", number: 99 };
      return parseProtocol(raw);
    };
    /** Every write goes through the operator login, exactly as the reviewed CLIs run. */
    async function run(protocol: ProtocolFile, action: PublishAction | "import", reason?: string) {
      const op = identities.operator;
      if (action === "import") {
        const plan = await op.$transaction((tx) =>
          planProtocolImport(tx, protocol, { target: TEST_TARGET }),
        );
        return applyProtocolImport(op, protocol, {
          target: TEST_TARGET,
          planChecksum: plan.planChecksum,
        });
      }
      const options = { target: TEST_TARGET, action, ...(reason ? { reason } : {}) };
      const plan = await op.$transaction((tx) => planProtocolPublication(tx, protocol, options));
      return applyProtocolPublication(op, protocol, {
        ...options,
        planChecksum: plan.planChecksum,
      });
    }
    const profile = async (importKey: string) => {
      const read = await players.getPlayerById(await idOf(importKey));
      if (!read.available) throw new Error("roster unexpectedly in maintenance");
      return read.data!;
    };
    const metadata = (version: string, entry: Record<string, unknown>, source?: string) =>
      applyPrivateMetadata(
        identities.operator,
        parsePrivateMetadata(
          {
            version,
            league: "azhl",
            season: "2026-27",
            ...(source ? { measurementSource: source } : {}),
            players: [{ importKey: "azhl-p0026", ...entry }],
          },
          today,
        ),
        { target: TEST_TARGET },
      );

    beforeAll(async () => {
      db = await createTestDatabase("web_statistics");
      await importReviewed(db.prisma);
      await importReviewed(db.prisma, V2);
      const game = await db.prisma.game.findUniqueOrThrow({
        where: { fixtureKey: "2026-27:REGULAR_SEASON:2026-12-01:QAR-ULD" },
      });
      seasonId = game.seasonId;
      gameId = game.id;
      teamIds = { home: game.homeTeamId, away: game.awayTeamId };
      await setPublicationState(db.prisma, {
        seasonId,
        target: TEST_TARGET,
        state: "PUBLISHED",
        reason: "test",
      });
      identities = await createAppIdentities(db, "web_stats");
      process.env.DATABASE_URL = identities.webUrl;
      players = await import("./player.service");
      center = await import("./game-protocol.service");
    });
    afterAll(async () => {
      const { prisma } = await import("@/lib/server/db");
      await prisma.$disconnect();
      await identities?.cleanup();
      await db?.drop();
    });

    it("shows no statistics and no events while the protocol is only a draft", async () => {
      await run(original(), "import");
      expect((await profile("azhl-p0004")).seasonStats).toBeNull();
      const read = await center.getGameCenter(gameId);
      expect(read!.events).toBeNull();
      expect(read!.game).toMatchObject({ status: "SCHEDULED", homeScore: null });
    });

    it("derives public lines from the published protocol; teams that haven't played stay unavailable", async () => {
      await run(original(), "publish");
      expect((await profile("azhl-p0004")).seasonStats).toEqual({
        gamesPlayed: null, // no official lineup — never inferred
        goals: 2,
        assists: 1,
        points: 3,
        penalties: 0,
        penaltyMinutes: 0,
        powerPlayGoals: 0,
      });
      expect((await profile("azhl-p0002")).seasonStats).toMatchObject({ assists: 4, points: 4 });
      expect((await profile("azhl-p0005")).seasonStats).toMatchObject({ powerPlayGoals: 1 });
      expect((await profile("azhl-p0017")).seasonStats).toMatchObject({ penaltyMinutes: 2 });
      expect((await profile("azhl-p0011")).seasonStats).toMatchObject({
        goals: 0,
        gamesPlayed: null,
      });
      expect((await profile("azhl-p0026")).seasonStats).toBeNull(); // GALA hasn't played
      const all = await players.getAllPlayers();
      if (!all.available) throw new Error("unavailable");
      const lines = all.data.flatMap((p) => (p.seasonStats ? [p.seasonStats] : []));
      expect(lines.reduce((n, l) => n + l.goals, 0)).toBe(9);
      expect(lines.reduce((n, l) => n + l.assists, 0)).toBe(11);
      expect(lines.reduce((n, l) => n + l.points, 0)).toBe(20);
    });

    it("team shots and saves (QA Patch 1): weighted team figures read through the web role", async () => {
      const { getCurrentSeasonTeamStats } = await import("./statistics.service");
      const { teamShotMetrics } = await import("@azhl/database");
      const teams = (await getCurrentSeasonTeamStats())!;
      const qar = teamShotMetrics(teams.get(teamIds.home)!)!;
      const uld = teamShotMetrics(teams.get(teamIds.away)!)!;
      expect(qar).toMatchObject({
        shotsOnGoal: 29,
        shotsAgainst: 15,
        goalsFor: 5,
        goalsAgainst: 4,
      });
      expect(qar).toMatchObject({ saves: 11, shotDifferential: 14, penaltyMinutes: 0 });
      expect(uld).toMatchObject({
        shotsOnGoal: 15,
        shotsAgainst: 29,
        goalsFor: 4,
        goalsAgainst: 5,
      });
      expect(uld).toMatchObject({ saves: 24, shotDifferential: -14, penaltyMinutes: 2 });
      expect(qar.savePercentage!.toFixed(4)).toBe("0.7333");
      expect(qar.shootingPercentage!.toFixed(4)).toBe("0.1724");
      expect(uld.savePercentage!.toFixed(4)).toBe("0.8276");
      expect(uld.shootingPercentage!.toFixed(4)).toBe("0.2667");
    });

    it("the public schedule lists all 24 fixtures; only the March ones carry the holiday qualification", async () => {
      const { getCurrentSeasonSchedule } = await import("./schedule.service");
      const games = await getCurrentSeasonSchedule();
      expect(games).toHaveLength(24);
      expect(games.every((g) => g.startTimeConfirmed)).toBe(true);
      expect(games.every((g) => g.startTime.endsWith("T17:45:00.000Z"))).toBe(true);
      const qualified = games.filter((g) => g.dateQualification === "HOLIDAY_CONFIRMATION");
      expect(qualified).toHaveLength(6);
      expect(qualified.every((g) => g.startTime.startsWith("2027-03-"))).toBe(true);
    });

    it("the game center returns score and events from one snapshot; names follow the roster gate", async () => {
      const read = (await center.getGameCenter(gameId))!;
      expect(read.game).toMatchObject({ status: "FINAL", homeScore: 5, awayScore: 4 });
      expect(read.events).toHaveLength(10);
      const goals = read.events!.filter((e) => e.type === "GOAL");
      expect(goals.at(-1)!.score).toEqual({ home: 5, away: 4 });
      expect(read.events!.find((e) => e.strength === "POWER_PLAY")).toMatchObject({
        period: 1,
        clock: "18:10",
        player: { name: "Ismail Yusifli", number: 8 },
      });
      expect(read.events!.find((e) => e.clock === "23:10")).toMatchObject({ periodClock: "03:10" });
      expect(JSON.stringify(read)).not.toMatch(/azhl-p|importKey|inputChecksum|correctionReason/);

      await setPublicationState(db.prisma, {
        seasonId,
        target: TEST_TARGET,
        state: "MAINTENANCE",
        reason: "t",
      });
      const hidden = (await center.getGameCenter(gameId))!;
      expect(hidden.events![0]!.player).toEqual({ id: null, name: null, number: 79 });
      expect(JSON.stringify(hidden.events)).not.toMatch(/Guseynov|Kazimov/);
      await setPublicationState(db.prisma, {
        seasonId,
        target: TEST_TARGET,
        state: "PUBLISHED",
        reason: "t",
      });
    });

    it("a correction is visible immediately and consistently (score, events, statistics)", async () => {
      await run(correction(), "import");
      // The draft is invisible.
      expect((await center.getGameCenter(gameId))!.events![8]!.player!.name).toBe("Orkhan Kazimov");
      await run(correction(), "publish");
      const read = (await center.getGameCenter(gameId))!;
      expect(read.events![8]!.player).toMatchObject({ name: "Nurlan Isayev", number: 99 });
      expect(read.game).toMatchObject({ homeScore: 5, awayScore: 4 });
      expect((await profile("azhl-p0015")).seasonStats).toMatchObject({ goals: 0, assists: 3 });
      expect((await profile("azhl-p0014")).seasonStats).toMatchObject({ goals: 3 });
    });

    it("withdrawal removes the result, events and statistics on the next read", async () => {
      await run(correction(), "withdraw", "test");
      const read = (await center.getGameCenter(gameId))!;
      expect(read.game).toMatchObject({ status: "SCHEDULED", homeScore: null, awayScore: null });
      expect(read.events).toBeNull();
      expect((await profile("azhl-p0004")).seasonStats).toBeNull();
    });

    it("measurements stay private without consent and never reach list DTOs", async () => {
      await metadata(
        "2026-27-private-801",
        { heightCm: 187, weightKg: 88 },
        "synthetic test values",
      );
      expect((await profile("azhl-p0026")).measurements).toBeNull();
      const all = await players.getAllPlayers();
      if (!all.available) throw new Error("unavailable");
      const serialized = JSON.stringify(all.data) + JSON.stringify(await profile("azhl-p0026"));
      expect(serialized).not.toMatch(/:(187|88)[,}]/);
      for (const leak of ["heightCm", "weightKg", "synthetic test values", "measurementSource"])
        expect(serialized).not.toContain(leak);
    });

    it("measurements appear on the profile only after a valid consent, and disappear on revocation", async () => {
      await metadata("2026-27-private-802", {
        birthDate: "1990-01-01", // synthetic
        measurementConsent: {
          action: "GRANTED",
          grantor: "PLAYER",
          consentDate: today,
          evidenceReference: "test-form",
        },
      });
      expect((await profile("azhl-p0026")).measurements).toEqual({ heightCm: 187, weightKg: 88 });
      const all = await players.getAllPlayers();
      if (!all.available) throw new Error("unavailable");
      expect(JSON.stringify(all.data)).not.toMatch(/heightCm|:187[,}]/);
      await metadata("2026-27-private-803", {
        measurementConsent: {
          action: "REVOKED",
          consentDate: today,
          evidenceReference: "test-email",
        },
      });
      expect((await profile("azhl-p0026")).measurements).toBeNull();
    });
  },
);
