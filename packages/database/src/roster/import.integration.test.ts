import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { applyRosterImport, planRosterImport, verifyRosterState, type ApplyOptions } from "./apply";
import { applyJerseyUpdate, planJerseyUpdate, type JerseyUpdateBatch } from "./jersey-update";
import { ROSTER_2026_27_DRAFT_V1 } from "./manifests/2026-27-draft-v1";
import {
  TEST_TARGET,
  createTestDatabase,
  ensureTestTarget,
  hasTestDatabase,
  resetRoster,
  rosterSnapshot,
  unrelatedDataSnapshot,
  type TestDatabase,
  recordLegacyResult,
} from "./test-support";
import {
  EMPTY_RECONCILIATION,
  PostconditionError,
  RosterPlanBlockedError,
  StalePlanError,
  type ManifestPlayer,
  type ReconciliationFile,
  type RosterManifest,
} from "./types";
import { parseManifest } from "./validate-manifest";

const V1 = parseManifest(JSON.parse(JSON.stringify(ROSTER_2026_27_DRAFT_V1)));
const NO_RECON = EMPTY_RECONCILIATION(V1);
const T = { target: TEST_TARGET };

/** The only apply path: dry-run, then apply exactly the reviewed checksum. */
async function applyReviewed(
  prisma: PrismaClient,
  manifest: RosterManifest,
  reconciliation: ReconciliationFile,
  extra: Pick<ApplyOptions, "testHooks"> = {},
) {
  const plan = await planRosterImport(prisma, manifest, reconciliation, T);
  return applyRosterImport(prisma, manifest, reconciliation, {
    ...T,
    planChecksum: plan.planChecksum,
    ...extra,
  });
}

/** An approved jersey correction through the real roster:numbers path. */
async function confirmNumbers(
  prisma: PrismaClient,
  version: string,
  updates: JerseyUpdateBatch["updates"],
) {
  const batch = { version, league: "azhl", season: "2026-27", updates };
  const plan = await planJerseyUpdate(prisma, batch, T);
  expect(plan.status).toBe("READY");
  return applyJerseyUpdate(prisma, batch, { ...T, planChecksum: plan.planChecksum });
}

/** A follow-up manifest version — the only sanctioned way to change roster facts in bulk. */
function nextVersion(
  base: RosterManifest,
  version: string,
  change: (p: ManifestPlayer) => ManifestPlayer,
): RosterManifest {
  return {
    ...base,
    version,
    previousVersion: base.version,
    players: base.players.map((p) => change({ ...p })),
  };
}

describe.skipIf(!hasTestDatabase)("roster import (PostgreSQL)", () => {
  let db: TestDatabase;
  const prisma = () => db.prisma;
  const membershipOf = (importKey: string) =>
    prisma().rosterMembership.findFirstOrThrow({
      where: { player: { importKey } },
      include: { player: true, team: true },
    });

  beforeAll(async () => {
    db = await createTestDatabase("import");
    await ensureTestTarget(db.prisma);
    // Make unrelated data realistic: a finished game with a confirmed time and a news article.
    const game = await db.prisma.game.findUniqueOrThrow({
      where: { fixtureKey: "2026-27:REGULAR_SEASON:2026-12-01:QAR-ULD" },
    });
    // A legacy final (no protocol): result + standings in one transaction (AZHL-003-R2 triggers).
    await recordLegacyResult(db.prisma, game.id, {
      status: "FINAL",
      homeScore: 4,
      awayScore: 2,
      decidedBy: "REGULATION",
      startTimeConfirmed: true,
      homePeriodScores: [1, 2, 1],
      awayPeriodScores: [0, 1, 1],
    });
    await db.prisma.newsArticle.create({
      data: { slug: "it-article", title: "Title", excerpt: "Excerpt", body: "Body" },
    });
  });
  afterAll(async () => db?.drop());
  beforeEach(async () => resetRoster(db.prisma));

  it("dry-run performs zero writes", async () => {
    const before = await rosterSnapshot(prisma());
    const plan = await planRosterImport(prisma(), V1, NO_RECON, T);
    expect(plan.status).toBe("READY");
    expect(plan.createPlayers).toHaveLength(50);
    expect(await rosterSnapshot(prisma())).toEqual(before);
  });

  it("first import produces exactly the official roster", async () => {
    const unrelatedBefore = await unrelatedDataSnapshot(prisma());
    const { applied } = await applyReviewed(prisma(), V1, NO_RECON);
    expect(applied).toBe(true);

    const memberships = await prisma().rosterMembership.findMany({
      include: { player: true, team: true },
    });
    expect(memberships).toHaveLength(50);
    expect(await prisma().player.count()).toBe(50);
    const count = (filter: (m: (typeof memberships)[number]) => boolean) =>
      memberships.filter(filter).length;
    for (const [team, players, goalies] of [
      ["QAR", 12, 1],
      ["ULD", 13, 1],
      ["GAL", 13, 1],
      ["BUT", 12, 0],
    ] as const) {
      expect(count((m) => m.team.abbreviation === team)).toBe(players);
      expect(count((m) => m.team.abbreviation === team && m.position === "G")).toBe(goalies);
    }
    expect(count((m) => m.position === "G")).toBe(3);
    expect(count((m) => m.rosterStatus === "RESERVE")).toBe(3);
    expect(count((m) => m.jerseyNumberStatus === "CONFIRMED")).toBe(13);
    expect(count((m) => m.jerseyNumberStatus === "PROVISIONAL")).toBe(37);
    expect(count((m) => m.jerseyNumber === null)).toBe(0);

    const orkhans = memberships.filter((m) => m.player.fullName === "Orkhan Kazimov");
    expect(new Set(orkhans.map((m) => m.playerId)).size).toBe(2);
    expect(orkhans.map((m) => [m.jerseyNumber, m.position]).sort()).toEqual([
      [20, "G"],
      [7, "RW"],
    ]);

    expect(await membershipOf("azhl-p0005")).toMatchObject({
      jerseyNumber: 8,
      jerseyNumberStatus: "CONFIRMED",
      position: "RD",
      line: 1,
      player: { fullName: "Ismail Yusifli" },
    });
    expect(await membershipOf("azhl-p0002")).toMatchObject({ position: "C", line: 1 });
    expect(await membershipOf("azhl-p0007")).toMatchObject({ position: "C", line: 2 });
    expect(await membershipOf("azhl-p0038")).toMatchObject({
      position: "D",
      jerseyNumber: 78,
      jerseyNumberStatus: "PROVISIONAL",
      line: null,
    });
    expect(await membershipOf("azhl-p0050")).toMatchObject({
      position: "F",
      jerseyNumber: 18,
      jerseyNumberStatus: "PROVISIONAL",
      line: null,
    });
    expect(await membershipOf("azhl-p0025")).toMatchObject({
      position: null,
      line: null,
      rosterStatus: "ACTIVE",
      jerseyNumberStatus: "PROVISIONAL",
    });
    expect(await membershipOf("azhl-p0049")).toMatchObject({
      position: null,
      rosterStatus: "RESERVE",
      line: null,
    });

    // Nothing biographical is invented.
    expect(
      await prisma().player.count({
        where: {
          OR: [
            { birthDate: { not: null } },
            { birthYear: { not: null } },
            { portraitUrl: { not: null } },
          ],
        },
      }),
    ).toBe(0);
    expect(await verifyRosterState(prisma(), V1, memberships[0]!.seasonId)).toEqual([]);
    expect(await unrelatedDataSnapshot(prisma())).toEqual(unrelatedBefore);
  });

  it("allocates provisional numbers deterministically, never on top of confirmed ones", async () => {
    await applyReviewed(prisma(), V1, NO_RECON);
    const first = (await prisma().rosterMembership.findMany({ include: { player: true } }))
      .map((m) => [m.player.importKey, m.jerseyNumber])
      .sort();
    await resetRoster(prisma());
    const reordered = { ...V1, players: [...V1.players].reverse() };
    await applyReviewed(prisma(), reordered, NO_RECON);
    const second = (await prisma().rosterMembership.findMany({ include: { player: true } }))
      .map((m) => [m.player.importKey, m.jerseyNumber])
      .sort();
    expect(second).toEqual(first);
    // ULD: every supplied number is confirmed; Tamerlan Karimov gets the lowest number none of them use.
    expect(await membershipOf("azhl-p0025")).toMatchObject({ jerseyNumber: 1 });
  });

  it("a repeated import is a no-op that preserves identities", async () => {
    await applyReviewed(prisma(), V1, NO_RECON);
    const before = await rosterSnapshot(prisma());
    const plan = await planRosterImport(prisma(), V1, NO_RECON, T);
    expect(plan.status).toBe("ALREADY_APPLIED");
    const rerun = await applyRosterImport(prisma(), V1, NO_RECON, {
      ...T,
      planChecksum: plan.planChecksum,
    });
    expect(rerun.applied).toBe(false);
    const reordered = { ...V1, players: [...V1.players].reverse() };
    expect((await planRosterImport(prisma(), reordered, NO_RECON, T)).status).toBe(
      "ALREADY_APPLIED",
    );
    expect(await rosterSnapshot(prisma())).toEqual(before);
  });

  it("rejects an edited manifest re-using an applied version", async () => {
    await applyReviewed(prisma(), V1, NO_RECON);
    const edited = {
      ...V1,
      players: V1.players.map((p) =>
        p.importKey === "azhl-p0014" ? { ...p, fullName: "Nurlan Isaev" } : p,
      ),
    };
    const plan = await planRosterImport(prisma(), edited, NO_RECON, T);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.blockers.join()).toMatch(/already applied with a different manifest/);
  });

  it("rejects a stale reviewed plan", async () => {
    const plan = await planRosterImport(prisma(), V1, NO_RECON, T);
    // The database changes after the dry-run was reviewed (a keyed row outside the manifest is
    // not a blocker on its own, so only the checksum can catch it).
    await prisma().player.create({ data: { importKey: "azhl-p9999", fullName: "Keyed Stranger" } });
    await expect(
      applyRosterImport(prisma(), V1, NO_RECON, {
        ...T,
        planChecksum: plan.planChecksum,
      }),
    ).rejects.toThrow(StalePlanError);
    expect(await prisma().rosterMembership.count()).toBe(0);
    expect(await prisma().player.count()).toBe(1);
  });

  it("blocks an apply when an unclassified record appears after review", async () => {
    const plan = await planRosterImport(prisma(), V1, NO_RECON, T);
    await prisma().player.create({ data: { fullName: "Someone Unexpected" } });
    await expect(
      applyRosterImport(prisma(), V1, NO_RECON, {
        ...T,
        planChecksum: plan.planChecksum,
      }),
    ).rejects.toThrow(RosterPlanBlockedError);
  });

  it("has no unreviewed apply: an apply without a reviewed checksum writes nothing", async () => {
    // AZHL-001-07: this database has no players but does hold real league fixtures.
    expect(await prisma().game.count()).toBeGreaterThan(0);
    const before = await rosterSnapshot(prisma());
    await expect(
      applyRosterImport(prisma(), V1, NO_RECON, { ...T, planChecksum: "" }),
    ).rejects.toThrow(/reviewed dry-run/);
    await expect(
      applyRosterImport(prisma(), V1, NO_RECON, { ...T, planChecksum: "0000000000000000" }),
    ).rejects.toThrow(StalePlanError);
    expect(await rosterSnapshot(prisma())).toEqual(before);
  });

  it.each(["players", "memberships"] as const)(
    "rolls back everything when the transaction fails after %s writes",
    async (step) => {
      const before = await rosterSnapshot(prisma());
      await expect(
        applyReviewed(prisma(), V1, NO_RECON, { testHooks: { failAfterStep: step } }),
      ).rejects.toThrow(/Injected failure/);
      expect(await rosterSnapshot(prisma())).toEqual(before);
    },
  );

  it("verifies postconditions before commit and rolls back on any violation", async () => {
    const before = await rosterSnapshot(prisma());
    await expect(
      applyReviewed(prisma(), V1, NO_RECON, {
        testHooks: {
          afterWrites: async (tx) =>
            void (await tx.player.create({ data: { fullName: "Out-of-band Insert" } })),
        },
      }),
    ).rejects.toThrow(PostconditionError);
    expect(await rosterSnapshot(prisma())).toEqual(before);
  });

  it("blocks when a season membership belongs to a player outside the manifest", async () => {
    const outsider = await prisma().player.create({
      data: { importKey: "azhl-p9998", fullName: "Not In Manifest" },
    });
    const season = await prisma().season.findFirstOrThrow();
    const team = await prisma().team.findFirstOrThrow({ where: { abbreviation: "QAR" } });
    await prisma().rosterMembership.create({
      data: { playerId: outsider.id, seasonId: season.id, teamId: team.id },
    });
    const plan = await planRosterImport(prisma(), V1, NO_RECON, T);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.blockers.join()).toMatch(/azhl-p9998 .* is not in manifest/);
  });

  it("serializes concurrent imports — no duplicate identities or memberships", async () => {
    const plan = await planRosterImport(prisma(), V1, NO_RECON, T);
    const options = { ...T, planChecksum: plan.planChecksum };
    const results = await Promise.allSettled([
      applyRosterImport(prisma(), V1, NO_RECON, options),
      applyRosterImport(db.prisma, V1, NO_RECON, options),
      applyRosterImport(prisma(), V1, NO_RECON, options),
    ]);
    const applied = results.filter((r) => r.status === "fulfilled" && r.value.applied).length;
    expect(applied).toBe(1);
    // The losers either saw the version as already applied or were refused; none wrote anything.
    expect(await prisma().player.count()).toBe(50);
    expect(await prisma().rosterMembership.count()).toBe(50);
    expect(await prisma().rosterOperation.count()).toBe(1);
  });

  it("serializes concurrent reviewed applies of the same plan", async () => {
    const plan = await planRosterImport(prisma(), V1, NO_RECON, T);
    const mode = { ...T, planChecksum: plan.planChecksum };
    const results = await Promise.allSettled([
      applyRosterImport(prisma(), V1, NO_RECON, mode),
      applyRosterImport(prisma(), V1, NO_RECON, mode),
    ]);
    expect(results.filter((r) => r.status === "fulfilled" && r.value.applied)).toHaveLength(1);
    expect(await prisma().player.count()).toBe(50);
    expect(await prisma().rosterMembership.count()).toBe(50);
  });

  describe("subsequent versions and field ownership", () => {
    beforeEach(async () => {
      await applyReviewed(prisma(), V1, NO_RECON);
    });

    it("preserves portraits, biography and confirmed numbers through a later manifest", async () => {
      const yusifli = await membershipOf("azhl-p0005");
      await prisma().player.update({
        where: { id: yusifli.playerId },
        data: { portraitUrl: "/players/p0005.webp", birthYear: 1999 },
      });
      // Operator confirmed Mirzoyev's number after the initial import (real roster:numbers path).
      await confirmNumbers(prisma(), "2026-27-numbers-001", [
        { importKey: "azhl-p0001", number: 91 },
      ]);

      // v2 corrects a spelling and leaves numbers TBD / provisional hints as in v1.
      const v2 = nextVersion(V1, "2026-27-draft-v2", (p) =>
        p.importKey === "azhl-p0014" ? { ...p, fullName: "Nurlan Isaev" } : p,
      );
      const plan = await planRosterImport(prisma(), v2, EMPTY_RECONCILIATION(v2), T);
      expect(plan.status).toBe("READY");
      expect(plan.updatePlayers).toEqual([
        expect.objectContaining({
          importKey: "azhl-p0014",
          changes: [{ field: "fullName", from: "Nurlan Isayev", to: "Nurlan Isaev" }],
        }),
      ]);
      expect(plan.updateMemberships).toEqual([]);
      const isayevBefore = await membershipOf("azhl-p0014");
      await applyRosterImport(prisma(), v2, EMPTY_RECONCILIATION(v2), {
        ...T,
        planChecksum: plan.planChecksum,
      });

      expect(await membershipOf("azhl-p0014")).toMatchObject({
        playerId: isayevBefore.playerId,
        player: { fullName: "Nurlan Isaev" },
      });
      expect(await membershipOf("azhl-p0005")).toMatchObject({
        player: { portraitUrl: "/players/p0005.webp", birthYear: 1999 },
      });
      expect(await membershipOf("azhl-p0001")).toMatchObject({
        jerseyNumber: 91,
        jerseyNumberStatus: "CONFIRMED",
      });
    });

    it("never lets an obsolete manifest reset later roster corrections", async () => {
      // v2 swaps two QARTAL line slots.
      const v2 = nextVersion(V1, "2026-27-draft-v2", (p) => {
        if (p.importKey === "azhl-p0001") return { ...p, line: 2 };
        if (p.importKey === "azhl-p0006") return { ...p, line: 1 };
        return p;
      });
      const plan = await planRosterImport(prisma(), v2, EMPTY_RECONCILIATION(v2), T);
      expect(plan.status).toBe("READY");
      await applyRosterImport(prisma(), v2, EMPTY_RECONCILIATION(v2), {
        ...T,
        planChecksum: plan.planChecksum,
      });
      expect(await membershipOf("azhl-p0001")).toMatchObject({ line: 2 });

      expect((await planRosterImport(prisma(), V1, NO_RECON, T)).status).toBe("ALREADY_APPLIED");
      const reissued = { ...V1, version: "2026-27-draft-v1b" };
      const blocked = await planRosterImport(prisma(), reissued, EMPTY_RECONCILIATION(reissued), T);
      expect(blocked.blockers.join()).toMatch(/latest applied version is 2026-27-draft-v2/);
      expect(await membershipOf("azhl-p0001")).toMatchObject({ line: 2 });
      expect(await membershipOf("azhl-p0006")).toMatchObject({ line: 1 });
    });

    it("never reactivates an archived player because a manifest lists them", async () => {
      await resetRoster(prisma());
      const archived = await prisma().player.create({
        data: {
          importKey: "azhl-p0049",
          fullName: "Archived Earlier",
          status: "ARCHIVED",
          archivedAt: new Date(),
          archiveReason: "verified demo record (test)",
        },
      });
      const plan = await planRosterImport(prisma(), V1, NO_RECON, T);
      expect(plan.status).toBe("BLOCKED");
      expect(plan.blockers.join()).toMatch(/azhl-p0049 .* is archived/);
      expect((await prisma().player.findUniqueOrThrow({ where: { id: archived.id } })).status).toBe(
        "ARCHIVED",
      );
    });

    it("the database itself refuses to archive a player who holds a membership", async () => {
      const m = await membershipOf("azhl-p0049");
      await expect(
        prisma().player.update({
          where: { id: m.playerId },
          data: { status: "ARCHIVED", archivedAt: new Date(), archiveReason: "left league" },
        }),
      ).rejects.toThrow(/has roster memberships and cannot be archived/);
    });

    it("keeps the profile identity when a jersey number changes", async () => {
      const before = await membershipOf("azhl-p0003");
      const changed = nextVersion(V1, "2026-27-draft-v2", (p) =>
        p.importKey === "azhl-p0003" ? { ...p, jersey: { number: 33, status: "CONFIRMED" } } : p,
      );
      const v2 = { ...changed, expectations: { ...changed.expectations, confirmedNumbers: 14 } };
      const plan = await planRosterImport(prisma(), v2, EMPTY_RECONCILIATION(v2), T);
      await applyRosterImport(prisma(), v2, EMPTY_RECONCILIATION(v2), {
        ...T,
        planChecksum: plan.planChecksum,
      });
      expect(await membershipOf("azhl-p0003")).toMatchObject({
        playerId: before.playerId,
        id: before.id,
        jerseyNumber: 33,
        jerseyNumberStatus: "CONFIRMED",
      });
    });
  });
});

describe.skipIf(!hasTestDatabase)("legacy reconciliation (PostgreSQL)", () => {
  let db: TestDatabase;
  const legacyIds: Record<string, string> = {};

  beforeAll(async () => {
    db = await createTestDatabase("legacy");
    await ensureTestTarget(db.prisma);
  });
  afterAll(async () => db?.drop());

  beforeEach(async () => {
    await resetRoster(db.prisma);
    const teams = await db.prisma.team.findMany();
    const qar = teams.find((t) => t.abbreviation === "QAR")!;
    const gal = teams.find((t) => t.abbreviation === "GAL")!;
    // Shape of the pre-AZHL-001 data: a real person under an old spelling plus generated demo rows.
    const rows = [
      {
        key: "iusifli",
        fullName: "Ismail Iusifli",
        legacyTeamId: qar.id,
        legacyJerseyNumber: 8,
        legacyPosition: "C" as const,
      },
      {
        key: "demo1",
        fullName: "Elvin Zamanov",
        legacyTeamId: qar.id,
        legacyJerseyNumber: 15,
        legacyPosition: "G" as const,
      },
      {
        key: "demo2",
        fullName: "Rashad Hajiyev",
        legacyTeamId: gal.id,
        legacyJerseyNumber: 40,
        legacyPosition: "D" as const,
      },
      {
        key: "unknown",
        fullName: "Mystery Person",
        legacyTeamId: gal.id,
        legacyJerseyNumber: 41,
        legacyPosition: "LW" as const,
      },
    ];
    for (const { key, ...data } of rows)
      legacyIds[key] = (await db.prisma.player.create({ data })).id;
  });

  const reconciliation = (link: { playerId: string; importKey: string }[], archive: string[]) => ({
    datasetVersion: V1.version,
    season: V1.season,
    link: link.map((l) => ({ ...l, evidence: "operator-verified in test" })),
    archive: archive.map((playerId) => ({ playerId, reason: "generated by the old seed (test)" })),
  });

  it("blocks while any active legacy record is unclassified, and classifies candidates", async () => {
    const plan = await planRosterImport(db.prisma, V1, NO_RECON, T);
    expect(plan.status).toBe("BLOCKED");
    const byName = Object.fromEntries(plan.legacyInventory.map((r) => [r.fullName, r]));
    expect(byName["Ismail Iusifli"]).toMatchObject({
      classification: "POTENTIAL_MATCH",
      candidates: [{ importKey: "azhl-p0005", fullName: "Ismail Yusifli" }],
    });
    expect(byName["Mystery Person"]!.classification).toBe("UNKNOWN");
    expect(byName["Elvin Zamanov"]!.evidence.join()).toMatch(/generated-name pattern/);
  });

  it("does not archive or delete records the operator did not list", async () => {
    const recon = reconciliation(
      [{ playerId: legacyIds.iusifli!, importKey: "azhl-p0005" }],
      [legacyIds.demo1!, legacyIds.demo2!],
    );
    const plan = await planRosterImport(db.prisma, V1, recon, T);
    expect(plan.status).toBe("BLOCKED");
    await expect(
      applyRosterImport(db.prisma, V1, recon, {
        ...T,
        planChecksum: plan.planChecksum,
      }),
    ).rejects.toThrow(RosterPlanBlockedError);
    expect(
      await db.prisma.player.findUniqueOrThrow({ where: { id: legacyIds.unknown! } }),
    ).toMatchObject({ status: "ACTIVE" });
    expect(await db.prisma.player.count()).toBe(4);
  });

  it("links the real player (keeping id and profile URL) and archives verified demo rows", async () => {
    const recon = reconciliation(
      [{ playerId: legacyIds.iusifli!, importKey: "azhl-p0005" }],
      [legacyIds.demo1!, legacyIds.demo2!, legacyIds.unknown!],
    );
    const plan = await planRosterImport(db.prisma, V1, recon, T);
    expect(plan.status).toBe("READY");
    expect(plan.linkPlayers).toEqual([
      expect.objectContaining({
        playerId: legacyIds.iusifli,
        importKey: "azhl-p0005",
        fromName: "Ismail Iusifli",
        toName: "Ismail Yusifli",
      }),
    ]);
    await applyRosterImport(db.prisma, V1, recon, {
      ...T,
      planChecksum: plan.planChecksum,
    });

    const yusifli = await db.prisma.player.findUniqueOrThrow({
      where: { id: legacyIds.iusifli! },
      include: { memberships: true },
    });
    expect(yusifli).toMatchObject({
      importKey: "azhl-p0005",
      fullName: "Ismail Yusifli",
      status: "ACTIVE",
    });
    expect(yusifli.memberships).toEqual([
      expect.objectContaining({ jerseyNumber: 8, jerseyNumberStatus: "CONFIRMED", position: "RD" }),
    ]);
    for (const id of [legacyIds.demo1!, legacyIds.demo2!, legacyIds.unknown!]) {
      expect(await db.prisma.player.findUniqueOrThrow({ where: { id } })).toMatchObject({
        status: "ARCHIVED",
        archiveReason: "generated by the old seed (test)",
      });
    }
    expect(await db.prisma.player.count()).toBe(53); // archived, never deleted
    expect(await db.prisma.player.count({ where: { status: "ACTIVE" } })).toBe(50);
  });

  it("never links by name alone — the two Orkhan Kazimov rows need explicit mappings", async () => {
    const orkhan = await db.prisma.player.create({ data: { fullName: "Orkhan Kazimov" } });
    const plan = await planRosterImport(
      db.prisma,
      V1,
      reconciliation(
        [{ playerId: legacyIds.iusifli!, importKey: "azhl-p0005" }],
        [legacyIds.demo1!, legacyIds.demo2!, legacyIds.unknown!],
      ),
      T,
    );
    expect(plan.status).toBe("BLOCKED");
    const record = plan.legacyInventory.find((r) => r.playerId === orkhan.id)!;
    expect(record.classification).toBe("POTENTIAL_MATCH");
    expect(record.candidates.map((c) => c.importKey)).toEqual(["azhl-p0015", "azhl-p0023"]);
    expect(plan.linkPlayers.map((l) => l.playerId)).not.toContain(orkhan.id);
  });

  it("rejects inconsistent mappings", async () => {
    const twice = reconciliation(
      [
        { playerId: legacyIds.iusifli!, importKey: "azhl-p0005" },
        { playerId: legacyIds.demo1!, importKey: "azhl-p0005" },
      ],
      [legacyIds.iusifli!],
    );
    const blockers = (await planRosterImport(db.prisma, V1, twice, T)).blockers.join("\n");
    expect(blockers).toMatch(/links azhl-p0005 to more than one player/);
    expect(blockers).toMatch(/both linked and archived/);
  });
});
