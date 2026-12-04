import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadSeasonStatistics } from "../statistics";
import {
  TEST_TARGET,
  V2,
  createTestDatabase,
  hasTestDatabase,
  importReviewed,
  seed,
  type TestDatabase,
  recordLegacyResult,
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
  type ProtocolFile,
  type PublishAction,
} from "./index";

const DATA = path.join(path.dirname(fileURLToPath(import.meta.url)), "data");
const rawProtocol = () =>
  JSON.parse(
    readFileSync(path.join(DATA, "protocols", "2026-27-reg-qar-uld-20261201-v1.json"), "utf8"),
  ) as Record<string, any>;

/** The AZHL-003 expected individual scoring for 2026-12-01 (import key → [G, A, P]). */
const EXPECTED_SCORING: Record<string, [number, number, number]> = {
  "azhl-p0002": [0, 4, 4], // Volkov #17
  "azhl-p0015": [1, 3, 4], // Kazimov #7
  "azhl-p0004": [2, 1, 3], // Kislov #13
  "azhl-p0005": [1, 1, 2], // Yusifli #8
  "azhl-p0014": [2, 0, 2], // Isayev #99
  "azhl-p0007": [1, 0, 1], // Guliyev #33
  "azhl-p0001": [1, 0, 1], // Mirzoyev #37
  "azhl-p0020": [1, 0, 1], // Guseynov #79
  "azhl-p0006": [0, 1, 1], // Abdulaev #27
  "azhl-p0003": [0, 1, 1], // Kobelev #22
};

describe.skipIf(!hasTestDatabase)("AZHL-003 match protocols (PostgreSQL)", () => {
  let db: TestDatabase;
  let seasonId: string;
  let gameId: string;
  let ids: Map<string, string>; // import key → player id
  const prisma = () => db.prisma;

  async function importProtocol(
    protocol: ProtocolFile,
    hooks?: Parameters<typeof applyProtocolImport>[2]["testHooks"],
  ) {
    const plan = await prisma().$transaction((tx) =>
      planProtocolImport(tx, protocol, { target: TEST_TARGET }),
    );
    return applyProtocolImport(prisma(), protocol, {
      target: TEST_TARGET,
      planChecksum: plan.planChecksum,
      ...(hooks ? { testHooks: hooks } : {}),
    });
  }
  async function publish(
    protocol: ProtocolFile,
    action: PublishAction = "publish",
    reason?: string,
    hooks?: { beforeCommit?: () => Promise<void> },
  ) {
    const options = { target: TEST_TARGET, action, ...(reason ? { reason } : {}) };
    const plan = await prisma().$transaction((tx) =>
      planProtocolPublication(tx, protocol, options),
    );
    return applyProtocolPublication(prisma(), protocol, {
      ...options,
      planChecksum: plan.planChecksum,
      ...(hooks ? { testHooks: hooks } : {}),
    });
  }
  const stats = (stage: "REGULAR_SEASON" | "PRESEASON" = "REGULAR_SEASON") =>
    loadSeasonStatistics(prisma(), seasonId, stage);
  const standings = async () =>
    Object.fromEntries(
      (await prisma().standing.findMany({ include: { team: true } })).map((s) => [
        s.team.abbreviation,
        {
          gp: s.gamesPlayed,
          w: s.wins,
          l: s.losses,
          pts: s.points,
          gf: s.goalsFor,
          ga: s.goalsAgainst,
        },
      ]),
    );
  const counts = async () => ({
    protocols: await prisma().gameProtocol.count(),
    events: await prisma().gameEvent.count(),
    operations: await prisma().matchOperation.count(),
  });

  beforeAll(async () => {
    db = await createTestDatabase("matches");
    await importReviewed(prisma());
    await importReviewed(prisma(), V2);
    seasonId = (await prisma().season.findFirstOrThrow()).id;
    gameId = (
      await prisma().game.findUniqueOrThrow({
        where: { fixtureKey: "2026-27:REGULAR_SEASON:2026-12-01:QAR-ULD" },
      })
    ).id;
    ids = new Map(
      (await prisma().player.findMany({ where: { importKey: { not: null } } })).map((p) => [
        p.importKey!,
        p.id,
      ]),
    );
  });
  afterAll(async () => db?.drop());

  it("seeds the confirmed 24-game calendar: every game at 21:45 Baku, one venue, no numbers", async () => {
    const games = await prisma().game.findMany({
      include: { homeTeam: true, awayTeam: true },
      orderBy: { startTime: "asc" },
    });
    expect(games).toHaveLength(24);
    expect(games[0]).toMatchObject({
      id: gameId,
      stage: "REGULAR_SEASON",
      status: "SCHEDULED",
      calendarStatus: "CONFIRMED",
      startTime: new Date("2026-12-01T17:45:00Z"),
      startTimeConfirmed: true,
      matchNumber: null,
    });
    expect([games[0]!.homeTeam.abbreviation, games[0]!.awayTeam.abbreviation]).toEqual([
      "QAR",
      "ULD",
    ]);
    // The league confirmed 21:45 Asia/Baku (17:45 UTC) for every game and a single venue.
    const future = games.slice(1);
    expect(future.every((g) => g.startTimeConfirmed && g.matchNumber === null)).toBe(true);
    expect(future.every((g) => g.startTime.toISOString().endsWith("T17:45:00.000Z"))).toBe(true);
    expect(new Set(games.map((g) => g.venue))).toEqual(
      new Set(["Heydar Aliyev Sports and Concert Complex"]),
    );
    expect(future.every((g) => g.calendarStatus === "CONFIRMED" && g.calendarNote)).toBe(true);
    expect(
      future.filter((g) => g.calendarNote!.includes("holiday")).map((g) => g.fixtureKey),
    ).toHaveLength(6); // the March fixtures
    expect((await prisma().season.findFirstOrThrow()).startDate).toEqual(
      new Date("2026-12-01T00:00:00Z"),
    );
    const ids = games.map((g) => g.id).sort();
    seed(db.url); // re-running adopts the same rows — never a duplicate, never a delete
    expect(
      (await prisma().game.findMany({ select: { id: true } })).map((g) => g.id).sort(),
    ).toEqual(ids);
  });

  it("a seed re-run restores the official face-off when a row's time drifted", async () => {
    const key = "2026-27:REGULAR_SEASON:2026-12-08:QAR-BUT";
    await prisma().game.update({
      where: { fixtureKey: key },
      data: { startTime: new Date("2026-12-08T12:00:00Z"), startTimeConfirmed: false },
    });
    seed(db.url);
    expect(await prisma().game.findUniqueOrThrow({ where: { fixtureKey: key } })).toMatchObject({
      startTime: new Date("2026-12-08T17:45:00Z"),
      startTimeConfirmed: true,
    });
  });

  it("a dry-run writes nothing; a reviewed import creates one DRAFT revision that changes nothing public", async () => {
    const protocol = parseProtocol(rawProtocol());
    const before = await counts();
    const plan = await prisma().$transaction((tx) =>
      planProtocolImport(tx, protocol, { target: TEST_TARGET }),
    );
    expect(plan).toMatchObject({ status: "READY", revision: 1, gameId });
    expect(await counts()).toEqual(before);

    const result = await importProtocol(protocol);
    expect(result.status).toBe("READY");
    const row = await prisma().gameProtocol.findFirstOrThrow({ include: { events: true } });
    expect(row).toMatchObject({
      state: "DRAFT",
      revision: 1,
      homeScore: 5,
      awayScore: 4,
      participantsVerified: false,
    });
    expect(row.events).toHaveLength(10);
    expect(await prisma().game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({
      status: "SCHEDULED",
      homeScore: null,
    });
    expect((await stats()).players).toBeNull();
    expect((await standings()).QAR).toMatchObject({ gp: 0, pts: 0 });
  });

  it("re-importing the same protocol is a no-op (no duplicate events)", async () => {
    const before = await counts();
    const again = await importProtocol(parseProtocol(rawProtocol()));
    expect(again.status).toBe("ALREADY_IMPORTED");
    expect(await counts()).toEqual(before);
  });

  it("stores stable player ids with the jersey number worn — #7 is the skater, not the goaltender", async () => {
    const events = await prisma().gameEvent.findMany({ orderBy: { sequence: "asc" } });
    expect(events[0]).toMatchObject({
      type: "GOAL",
      period: 1,
      gameClockSeconds: 22,
      playerId: ids.get("azhl-p0020"),
      jerseyNumber: 79,
      assist1PlayerId: ids.get("azhl-p0015"),
      assist1JerseyNumber: 7,
      assist2PlayerId: null,
    });
    expect(
      events.some((e) => [e.playerId, e.assist1PlayerId].includes(ids.get("azhl-p0023")!)),
    ).toBe(false);
    const pp = events.filter((e) => e.strength === "POWER_PLAY");
    expect(pp).toHaveLength(1);
    expect(pp[0]).toMatchObject({
      gameClockSeconds: 18 * 60 + 10,
      playerId: ids.get("azhl-p0005"),
    });
  });

  it("a failed publication rolls back completely", async () => {
    const before = { counts: await counts(), standings: await standings() };
    await expect(
      publish(parseProtocol(rawProtocol()), "publish", undefined, {
        beforeCommit: async () => {
          throw new Error("injected failure");
        },
      }),
    ).rejects.toThrow("injected failure");
    expect(await counts()).toEqual(before.counts);
    expect(await standings()).toEqual(before.standings);
    expect(await prisma().game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({
      status: "SCHEDULED",
    });
    expect(await prisma().gameProtocol.findFirstOrThrow()).toMatchObject({ state: "DRAFT" });
  });

  it("publishing makes the result official, updates standings and derives the expected statistics", async () => {
    const result = await publish(parseProtocol(rawProtocol()));
    expect(result.status).toBe("READY");
    expect(await prisma().game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({
      status: "FINAL",
      homeScore: 5,
      awayScore: 4,
      decidedBy: "REGULATION",
      homePeriodScores: [2, 3, 0],
      awayPeriodScores: [2, 1, 1],
      homeShots: 29,
      awayShots: 15,
    });
    const table = await standings();
    expect(table.QAR).toEqual({ gp: 1, w: 1, l: 0, pts: 2, gf: 5, ga: 4 });
    expect(table.ULD).toEqual({ gp: 1, w: 0, l: 1, pts: 0, gf: 4, ga: 5 });
    expect(table.GAL).toMatchObject({ gp: 0, pts: 0 });

    const s = await stats();
    const players = s.players!;
    for (const [key, [g, a, p]] of Object.entries(EXPECTED_SCORING))
      expect(players.get(ids.get(key)!), key).toMatchObject({
        goals: g,
        assists: a,
        points: p,
        gamesPlayed: null,
      });
    const lines = [...players.values()];
    expect(lines.reduce((n, l) => n + l.goals, 0)).toBe(9);
    expect(lines.reduce((n, l) => n + l.assists, 0)).toBe(11);
    expect(lines.reduce((n, l) => n + l.points, 0)).toBe(20);
    expect(players.get(ids.get("azhl-p0005")!)!.powerPlayGoals).toBe(1);
    expect(players.get(ids.get("azhl-p0017")!)).toMatchObject({
      penalties: 1,
      penaltyMinutes: 2,
      points: 0,
    });
    const qar = s.teams.get(
      table.QAR
        ? (await prisma().team.findUniqueOrThrow({ where: { abbreviation: "QAR" } })).id
        : "",
    )!;
    expect(qar).toMatchObject({
      gamesPlayed: 1,
      wins: 1,
      points: 2,
      shotsFor: 29,
      shotsAgainst: 15,
      penaltyMinutes: 0,
    });
    const uld = s.teams.get(
      (await prisma().team.findUniqueOrThrow({ where: { abbreviation: "ULD" } })).id,
    )!;
    expect(uld).toMatchObject({
      losses: 1,
      points: 0,
      shotsFor: 15,
      penalties: 1,
      penaltyMinutes: 2,
    });

    expect(await verifyMatchData(prisma(), { target: TEST_TARGET, seasonId })).toEqual({
      problems: [],
      notes: [],
      published: 1,
    });
    expect((await publish(parseProtocol(rawProtocol()))).status).toBe("ALREADY_DONE");
  });

  it("a stale reviewed plan is refused", async () => {
    const protocol = parseProtocol(rawProtocol());
    await expect(
      applyProtocolPublication(prisma(), protocol, {
        target: TEST_TARGET,
        action: "publish",
        planChecksum: "0000000000000000",
      }),
    ).rejects.toThrow(/no longer matches/);
  });

  it("the database enforces immutability, team assignment, assists, clocks and one published revision", async () => {
    const protocol = await prisma().gameProtocol.findFirstOrThrow({
      where: { state: "PUBLISHED" },
    });
    const event = await prisma().gameEvent.findFirstOrThrow({ where: { protocolId: protocol.id } });
    await expect(
      prisma().gameEvent.update({ where: { id: event.id }, data: { jerseyNumber: 1 } }),
    ).rejects.toThrow(/append-only/);
    await expect(prisma().gameEvent.delete({ where: { id: event.id } })).rejects.toThrow(
      /append-only/,
    );
    await expect(
      prisma().gameProtocol.update({ where: { id: protocol.id }, data: { homeScore: 6 } }),
    ).rejects.toThrow(/immutable/);
    await expect(prisma().gameProtocol.delete({ where: { id: protocol.id } })).rejects.toThrow(
      /append-only/,
    );
    await expect(
      prisma().gameProtocol.update({ where: { id: protocol.id }, data: { state: "DRAFT" } }),
    ).rejects.toThrow(/invalid protocol transition/);
    // No rows into a published revision.
    await expect(
      prisma().gameEvent.create({
        data: {
          protocolId: protocol.id,
          sequence: 99,
          type: "GOAL",
          period: 3,
          gameClockSeconds: 3000,
          teamId: event.teamId,
          playerId: event.playerId,
        },
      }),
    ).rejects.toThrow(/DRAFT/);

    // A scratch DRAFT revision to probe the row rules (rolled back at the end).
    await prisma()
      .$transaction(async (tx) => {
        const draft = await tx.gameProtocol.create({
          data: {
            gameId,
            revision: 99,
            version: "probe",
            inputChecksum: "probe",
            source: "probe",
            correctionReason: "probe",
            homeScore: 1,
            awayScore: 0,
            decidedBy: "REGULATION",
            homePeriodScores: [1, 0, 0],
            awayPeriodScores: [0, 0, 0],
            input: {},
          },
        });
        const qar = (await tx.team.findUniqueOrThrow({ where: { abbreviation: "QAR" } })).id;
        const gal = (await tx.team.findUniqueOrThrow({ where: { abbreviation: "GAL" } })).id;
        const probe = async (data: Record<string, unknown>, pattern: RegExp) => {
          await tx.$executeRawUnsafe("SAVEPOINT probe");
          await expect(
            tx.gameEvent.create({
              data: {
                protocolId: draft.id,
                sequence: 1,
                type: "GOAL",
                period: 1,
                gameClockSeconds: 60,
                teamId: qar,
                playerId: ids.get("azhl-p0004")!,
                ...data,
              } as never,
            }),
          ).rejects.toThrow(pattern);
          await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT probe");
        };
        await probe({ assist1PlayerId: ids.get("azhl-p0004") }, /game_events_goal_chk/); // self-assist
        await probe(
          { assist1PlayerId: ids.get("azhl-p0002"), assist2PlayerId: ids.get("azhl-p0002") },
          /game_events_goal_chk/,
        ); // duplicate assist
        await probe({ gameClockSeconds: 1300 }, /game_events_clock_chk/); // 21:40 is not period 1
        await probe({ teamId: gal, playerId: ids.get("azhl-p0026") }, /did not play in this game/);
        await probe({ playerId: ids.get("azhl-p0014") }, /not on team/); // a ULD player credited to QAR
        await probe({ assist1PlayerId: ids.get("azhl-p0015") }, /not on team/); // a ULD assist on a QAR goal
        // Second PUBLISHED revision for the same game.
        await tx.$executeRawUnsafe("SAVEPOINT probe");
        await expect(
          tx.gameProtocol.update({ where: { id: draft.id }, data: { state: "PUBLISHED" } }),
        ).rejects.toThrow(/game_protocols_one_published_idx|Unique constraint/);
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT probe");
        throw new Error("rollback probe");
      })
      .catch((error: Error) => {
        if (error.message !== "rollback probe") throw error;
      });
    expect(await prisma().gameProtocol.count()).toBe(1);
  });

  describe("corrections", () => {
    // Correction: the 37:15 ULDUZ goal credited to Isayev #99 instead of Kazimov #7.
    const corrected = () => {
      const raw = rawProtocol();
      raw.version = "2026-27-reg-qar-uld-20261201-v2";
      raw.correctionReason = "Test correction: 37:15 scorer";
      raw.events[8].player = { importKey: "azhl-p0014", number: 99, ref: "Isaev N." };
      return parseProtocol(raw);
    };

    it("requires a correction reason for a second revision", async () => {
      const raw = rawProtocol();
      raw.version = "2026-27-reg-qar-uld-20261201-v2";
      raw.events[8].player = { importKey: "azhl-p0014", number: 99 };
      const plan = await prisma().$transaction((tx) =>
        planProtocolImport(tx, parseProtocol(raw), { target: TEST_TARGET }),
      );
      expect(plan.status).toBe("BLOCKED");
      expect(plan.blockers.join()).toMatch(/correctionReason is required/);
    });

    it("a published correction supersedes the earlier revision; statistics follow, standings stay", async () => {
      await importProtocol(corrected());
      expect((await publish(corrected())).supersedes).toBe(1);
      const revisions = await prisma().gameProtocol.findMany({ orderBy: { revision: "asc" } });
      expect(revisions.map((r) => r.state)).toEqual(["SUPERSEDED", "PUBLISHED"]);
      const players = (await stats()).players!;
      expect(players.get(ids.get("azhl-p0015")!)).toMatchObject({
        goals: 0,
        assists: 3,
        points: 3,
      });
      expect(players.get(ids.get("azhl-p0014")!)).toMatchObject({ goals: 3, points: 3 });
      expect((await standings()).QAR).toMatchObject({ pts: 2, gf: 5 });
      expect((await verifyMatchData(prisma(), { target: TEST_TARGET, seasonId })).problems).toEqual(
        [],
      );
    });

    it("re-publishing the original restores it; the audit log keeps every step", async () => {
      await publish(parseProtocol(rawProtocol()));
      const players = (await stats()).players!;
      for (const [key, [g, a, p]] of Object.entries(EXPECTED_SCORING))
        expect(players.get(ids.get(key)!), key).toMatchObject({ goals: g, assists: a, points: p });
      const kinds = (await prisma().matchOperation.findMany({ orderBy: { sequence: "asc" } })).map(
        (o) => o.kind,
      );
      expect(kinds).toEqual([
        "PROTOCOL_IMPORT",
        "PROTOCOL_PUBLISH",
        "PROTOCOL_IMPORT",
        "PROTOCOL_PUBLISH",
        "PROTOCOL_PUBLISH",
      ]);
      await expect(prisma().matchOperation.deleteMany({})).rejects.toThrow(/append-only/);
    });

    it("withdrawal removes the result, its standings and its statistics; a withdrawn revision stays withdrawn", async () => {
      expect(
        (
          await prisma().$transaction((tx) =>
            planProtocolPublication(tx, parseProtocol(rawProtocol()), {
              target: TEST_TARGET,
              action: "withdraw",
            }),
          )
        ).blockers.join(),
      ).toMatch(/--reason is required/);
      await publish(parseProtocol(rawProtocol()), "withdraw", "test withdrawal");
      expect(await prisma().game.findUniqueOrThrow({ where: { id: gameId } })).toMatchObject({
        status: "SCHEDULED",
        homeScore: null,
        homePeriodScores: [],
      });
      expect((await standings()).QAR).toMatchObject({ gp: 0, pts: 0 });
      expect((await stats()).players).toBeNull();
      const again = await prisma().$transaction((tx) =>
        planProtocolPublication(tx, parseProtocol(rawProtocol()), {
          target: TEST_TARGET,
          action: "publish",
        }),
      );
      expect(again.blockers.join()).toMatch(/withdrawn/);
      // The superseded correction can still be published (restoring the official record).
      await publish(corrected());
      await publish(corrected(), "withdraw", "back to original for the next tests");
    });
  });

  it("friendly games never touch regular-season standings or statistics", async () => {
    // Restore the official regular-season result (a fresh revision, as a withdrawn one is final).
    const restored = rawProtocol();
    restored.version = "2026-27-reg-qar-uld-20261201-v3";
    restored.correctionReason = "Test: re-issue after withdrawal";
    await importProtocol(parseProtocol(restored));
    await publish(parseProtocol(restored));

    const gal = await prisma().team.findUniqueOrThrow({ where: { abbreviation: "GAL" } });
    const but = await prisma().team.findUniqueOrThrow({ where: { abbreviation: "BUT" } });
    await prisma().game.create({
      data: {
        seasonId,
        stage: "PRESEASON",
        calendarStatus: "CONFIRMED",
        startTime: new Date("2026-11-20T17:45:00Z"),
        startTimeConfirmed: true,
        venue: "Test rink",
        homeTeamId: gal.id,
        awayTeamId: but.id,
      },
    });
    const friendly = parseProtocol({
      version: "2026-27-pre-gal-but-test-v1",
      league: "azhl",
      season: "2026-27",
      game: { stage: "PRESEASON", home: "GAL", away: "BUT", start: "2026-11-20T21:45:00+04:00" },
      source: "synthetic test protocol",
      correctionReason: null,
      result: {
        home: 1,
        away: 0,
        decidedBy: "REGULATION",
        periods: { home: [1, 0, 0], away: [0, 0, 0] },
        shootout: null,
        shots: null,
      },
      participants: [
        { importKey: "azhl-p0026", number: 19, team: "GAL", role: "SKATER" },
        { importKey: "azhl-p0039", number: 17, team: "BUT", role: "SKATER" },
      ],
      events: [
        {
          type: "GOAL",
          period: 1,
          clock: "05:00",
          team: "GAL",
          player: { importKey: "azhl-p0026", number: 19 },
          assists: [],
          strength: null,
        },
      ],
    });
    const before = { standings: await standings(), regular: await stats() };
    await importProtocol(friendly);
    await publish(friendly);
    expect(await standings()).toEqual(before.standings);
    const regular = await stats();
    expect([...regular.players!.entries()]).toEqual([...before.regular.players!.entries()]);
    const preseason = await stats("PRESEASON");
    expect(preseason.players!.get(ids.get("azhl-p0026")!)).toMatchObject({
      goals: 1,
      gamesPlayed: 1,
    });
    expect(preseason.players!.get(ids.get("azhl-p0039")!)).toMatchObject({
      goals: 0,
      gamesPlayed: 1,
    });
    expect(preseason.teams.get(gal.id)).toMatchObject({ wins: 1, points: null });
    expect((await verifyMatchData(prisma(), { target: TEST_TARGET, seasonId })).problems).toEqual(
      [],
    );
  });

  it("historical events survive a later roster change", async () => {
    // Kislov moves to another number after the game: the protocol keeps #13 as worn on 2026-12-01.
    await prisma().rosterMembership.updateMany({
      where: { playerId: ids.get("azhl-p0004")! },
      data: { jerseyNumber: 44 },
    });
    const events = await prisma().gameEvent.findMany({
      where: { playerId: ids.get("azhl-p0004")!, protocol: { state: "PUBLISHED" } },
    });
    expect(events.map((e) => e.jerseyNumber)).toEqual([13, 13]);
    expect((await stats()).players!.get(ids.get("azhl-p0004")!)).toMatchObject({
      goals: 2,
      assists: 1,
    });
    await prisma().rosterMembership.updateMany({
      where: { playerId: ids.get("azhl-p0004")! },
      data: { jerseyNumber: 13 },
    });
  });

  it("an import naming a number the roster does not confirm is blocked", async () => {
    const raw = rawProtocol();
    raw.version = "2026-27-reg-qar-uld-20261201-v9";
    raw.correctionReason = "probe";
    raw.events[1].player.number = 34; // Guliyev wears #33
    const plan = await prisma().$transaction((tx) =>
      planProtocolImport(tx, parseProtocol(raw), { target: TEST_TARGET }),
    );
    expect(plan.status).toBe("BLOCKED");
    expect(plan.blockers.join()).toMatch(/azhl-p0007: protocol says QAR #34/);
  });

  it("a failed import rolls back completely", async () => {
    const raw = rawProtocol();
    raw.version = "2026-27-reg-qar-uld-20261201-v8";
    raw.correctionReason = "probe";
    raw.events[0].assists = [];
    const before = await counts();
    await expect(
      importProtocol(parseProtocol(raw), {
        beforeCommit: async () => {
          throw new Error("injected failure");
        },
      }),
    ).rejects.toThrow("injected failure");
    expect(await counts()).toEqual(before);
  });
});

describe.skipIf(!hasTestDatabase)("AZHL-003 calendar reconciliation (PostgreSQL)", () => {
  let db: TestDatabase;
  const prisma = () => db.prisma;
  const file = (entries: unknown[], version = "2026-27-calendar-901") =>
    parseCalendarFile({ version, league: "azhl", season: "2026-27", entries });
  const plan = (f: ReturnType<typeof file>) =>
    prisma().$transaction((tx) => planCalendarReconcile(tx, f, { target: TEST_TARGET }));

  beforeAll(async () => {
    db = await createTestDatabase("calendar");
    await importReviewed(prisma());
    const season = await prisma().season.findFirstOrThrow();
    const team = (abbreviation: string) =>
      prisma().team.findUniqueOrThrow({ where: { abbreviation } });
    const [qar, uld, gal, but] = await Promise.all(["QAR", "ULD", "GAL", "BUT"].map(team));
    // Rows as the superseded calendar left them (12:00 UTC placeholders, numbered).
    for (const [n, date, home, away] of [
      [1, "2026-10-20", qar, uld],
      [2, "2026-10-22", but, gal],
      [14, "2026-12-03", but, gal],
    ] as const)
      await prisma().game.create({
        data: {
          seasonId: season.id,
          stage: "REGULAR_SEASON",
          matchNumber: n,
          startTime: new Date(`${date}T12:00:00Z`),
          venue: "Rink",
          homeTeamId: home!.id,
          awayTeamId: away!.id,
        },
      });
  });
  afterAll(async () => db?.drop());

  const entries = [
    {
      action: "VOID",
      stage: "REGULAR_SEASON",
      matchNumber: 1,
      date: "2026-10-20",
      home: "QAR",
      away: "ULD",
      note: "superseded",
    },
    {
      action: "UNCONFIRM",
      stage: "REGULAR_SEASON",
      matchNumber: 14,
      date: "2026-12-03",
      home: "BUT",
      away: "GAL",
      note: "not confirmed",
    },
  ];

  it("refuses a file that describes a different fixture", async () => {
    const wrong = file([{ ...entries[0], date: "2026-10-21" }]);
    const p = await plan(wrong);
    expect(p.status).toBe("BLOCKED");
    expect(p.blockers.join()).toMatch(/describes a different fixture/);
  });

  it("voids and unconfirms without deleting, keeps the old number, reports untouched rows, and is idempotent", async () => {
    const before = await prisma().game.count();
    const f = file(entries);
    const p = await plan(f);
    expect(p.status).toBe("READY");
    expect(p.unmentioned.join()).toMatch(/2026-10-22 BUT–GAL/);
    await applyCalendarReconcile(prisma(), f, {
      target: TEST_TARGET,
      planChecksum: p.planChecksum,
    });
    expect(await prisma().game.count()).toBe(before);
    expect(await prisma().game.findFirstOrThrow({ where: { legacyMatchNumber: 1 } })).toMatchObject(
      {
        calendarStatus: "VOIDED",
        matchNumber: null,
        calendarNote: "superseded",
        status: "SCHEDULED",
      },
    );
    expect(
      await prisma().game.findFirstOrThrow({ where: { legacyMatchNumber: 14 } }),
    ).toMatchObject({
      calendarStatus: "UNCONFIRMED",
      matchNumber: null,
    });
    expect((await plan(f)).status).toBe("ALREADY_APPLIED");
    expect(await prisma().matchOperation.count({ where: { kind: "CALENDAR_RECONCILE" } })).toBe(1);
  });

  it("never voids a played game, and a voided game can't become FINAL", async () => {
    const g2 = await prisma().game.findFirstOrThrow({ where: { matchNumber: 2 } });
    await expect(
      prisma().game.update({
        where: { id: g2.id },
        data: { status: "FINAL", homeScore: 1, awayScore: 0, decidedBy: "REGULATION" },
      }),
    ).rejects.toThrow(/games_played_is_confirmed_chk/);
    await prisma().game.update({ where: { id: g2.id }, data: { calendarStatus: "CONFIRMED" } });
    await recordLegacyResult(prisma(), g2.id, {
      status: "FINAL",
      homeScore: 1,
      awayScore: 0,
      decidedBy: "REGULATION",
    });
    const p = await plan(
      file(
        [
          {
            action: "VOID",
            stage: "REGULAR_SEASON",
            matchNumber: 2,
            date: "2026-10-22",
            home: "BUT",
            away: "GAL",
            note: "x",
          },
        ],
        "2026-27-calendar-902",
      ),
    );
    expect(p.blockers.join()).toMatch(/has a result or protocol/);
    await expect(
      prisma().game.update({
        where: { id: g2.id },
        data: { calendarStatus: "VOIDED", calendarNote: "x" },
      }),
    ).rejects.toThrow(/games_played_is_confirmed_chk/);
  });
});

describe.skipIf(!hasTestDatabase)("AZHL-003 real calendar reconciliation (PostgreSQL)", () => {
  let db: TestDatabase;
  const prisma = () => db.prisma;
  const calendar = () =>
    parseCalendarFile(
      JSON.parse(readFileSync(path.join(DATA, "2026-27-calendar-001.json"), "utf8")),
    );

  beforeAll(async () => {
    // A database bootstrapped before AZHL-003: the superseded 36-fixture calendar.
    db = await createTestDatabase("calendar_real", { seed: false });
    seed(db.url, "prisma/fixtures/seed-pre-azhl003.ts");
    await importReviewed(prisma());
  });
  afterAll(async () => db?.drop());

  it("applies the reviewed 2026-27-calendar-001 file: 12 voided, 1 confirmed, 23 unconfirmed, none deleted", async () => {
    const ids = (
      await prisma().game.findMany({ select: { id: true }, orderBy: { id: "asc" } })
    ).map((g) => g.id);
    expect(ids).toHaveLength(36);
    const plan = await prisma().$transaction((tx) =>
      planCalendarReconcile(tx, calendar(), { target: TEST_TARGET }),
    );
    expect(plan).toMatchObject({ status: "READY", blockers: [], unmentioned: [] });
    await applyCalendarReconcile(prisma(), calendar(), {
      target: TEST_TARGET,
      planChecksum: plan.planChecksum,
    });

    const games = await prisma().game.findMany({ orderBy: { legacyMatchNumber: "asc" } });
    expect(games.map((g) => g.id).sort()).toEqual(ids);
    const by = (status: string) =>
      games.filter((g) => g.calendarStatus === status).map((g) => g.legacyMatchNumber);
    expect(by("VOIDED")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(by("CONFIRMED")).toEqual([13]);
    expect(by("UNCONFIRMED")).toHaveLength(23);
    expect(games.every((g) => g.matchNumber === null && g.status === "SCHEDULED")).toBe(true);
    expect(games.find((g) => g.legacyMatchNumber === 13)).toMatchObject({
      startTime: new Date("2026-12-01T17:45:00Z"),
      startTimeConfirmed: true,
    });
    expect(games.filter((g) => g.stage === "PRESEASON")).toEqual([]); // nothing converted to friendlies
  });

  it("the seed then adopts the opener and confirms #14–#36 on their own rows, never a voided one", async () => {
    const before = await prisma().game.findMany({ orderBy: { id: "asc" } });
    seed(db.url);
    const after = await prisma().game.findMany({ orderBy: { legacyMatchNumber: "asc" } });
    expect(after.map((g) => g.id).sort()).toEqual(before.map((g) => g.id));
    const by = (status: string) =>
      after.filter((g) => g.calendarStatus === status).map((g) => g.legacyMatchNumber);
    expect(by("CONFIRMED")).toEqual(Array.from({ length: 24 }, (_, i) => 13 + i));
    expect(by("VOIDED")).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(by("UNCONFIRMED")).toEqual([]);
    expect(after.filter((g) => g.fixtureKey !== null)).toHaveLength(24);
    const confirmed = after.filter((g) => g.calendarStatus === "CONFIRMED");
    expect(confirmed.every((g) => g.startTimeConfirmed)).toBe(true);
    expect(confirmed.every((g) => g.startTime.toISOString().endsWith("T17:45:00.000Z"))).toBe(true);
    // The superseded "hidden until confirmed" notes are replaced; the opener keeps its record.
    expect(confirmed.filter((g) => g.calendarNote!.includes("21:45 Asia/Baku"))).toHaveLength(24);
    expect(
      (
        await prisma().$transaction((tx) =>
          planCalendarReconcile(tx, calendar(), { target: TEST_TARGET }),
        )
      ).status,
    ).toBe("ALREADY_APPLIED");
  });

  it("the Dec 1 protocol imports and publishes on the reconciled fixture", async () => {
    await importReviewed(prisma(), V2);
    const protocol = parseProtocol(rawProtocol());
    const plan = await prisma().$transaction((tx) =>
      planProtocolImport(tx, protocol, { target: TEST_TARGET }),
    );
    expect(plan.status).toBe("READY");
    await applyProtocolImport(prisma(), protocol, {
      target: TEST_TARGET,
      planChecksum: plan.planChecksum,
    });
    const publication = await prisma().$transaction((tx) =>
      planProtocolPublication(tx, protocol, { target: TEST_TARGET, action: "publish" }),
    );
    await applyProtocolPublication(prisma(), protocol, {
      target: TEST_TARGET,
      action: "publish",
      planChecksum: publication.planChecksum,
    });
    const seasonId = (await prisma().season.findFirstOrThrow()).id;
    expect(await verifyMatchData(prisma(), { target: TEST_TARGET, seasonId })).toMatchObject({
      problems: [],
      published: 1,
    });
  });
});
