/**
 * AZHL-001-D2 — the official 2026-27-draft-v2 roster update, applied as a reviewed successor of
 * v1 through the existing tooling: transition, repeated import, identity preservation and number
 * conflicts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyRosterImport, planRosterImport, verifyRosterState } from "./apply";
import { applyJerseyUpdate, planJerseyUpdate } from "./jersey-update";
import { setPublicationState } from "./publication";
import {
  TEST_TARGET,
  V1,
  V2,
  createTestDatabase,
  ensureTestTarget,
  hasTestDatabase,
  importReviewed,
  resetRoster,
  rosterSnapshot,
  unrelatedDataSnapshot,
  type TestDatabase,
} from "./test-support";
import { EMPTY_RECONCILIATION, RosterPlanBlockedError, type RosterManifest } from "./types";
import { verifyApprovedState } from "./verify";

const T = { target: TEST_TARGET };

describe.skipIf(!hasTestDatabase)("2026-27-draft-v2 roster update (PostgreSQL)", () => {
  let db: TestDatabase;
  let seasonId: string;
  const prisma = () => db.prisma;
  const planV2 = (manifest: RosterManifest = V2) =>
    planRosterImport(prisma(), manifest, EMPTY_RECONCILIATION(manifest), T);
  const applyV2 = async (manifest: RosterManifest = V2) => {
    const plan = await planV2(manifest);
    expect(plan.blockers).toEqual([]);
    return applyRosterImport(prisma(), manifest, EMPTY_RECONCILIATION(manifest), {
      ...T,
      planChecksum: plan.planChecksum,
    });
  };
  const roster = () =>
    prisma().rosterMembership.findMany({
      where: { seasonId },
      include: { player: true, team: true },
      orderBy: { player: { importKey: "asc" } },
    });
  const confirm = async (version: string, updates: { importKey: string; number: number }[]) => {
    const batch = { version, league: "azhl", season: "2026-27", updates };
    const plan = await planJerseyUpdate(prisma(), batch, T);
    expect(plan.blockers).toEqual([]);
    return applyJerseyUpdate(prisma(), batch, { ...T, planChecksum: plan.planChecksum });
  };

  beforeAll(async () => {
    db = await createTestDatabase("d2");
    await ensureTestTarget(db.prisma);
    seasonId = (await db.prisma.season.findFirstOrThrow({ where: { label: "2026-27" } })).id;
  });
  afterAll(async () => db?.drop());
  beforeEach(async () => {
    await resetRoster(db.prisma);
    await importReviewed(db.prisma, V1);
  });

  it("plans exactly the v2 changes: 5 new players, 33 confirmed numbers, nothing else", async () => {
    const plan = await planV2();
    expect(plan.status).toBe("READY");
    expect(plan.createPlayers.map((p) => p.importKey).sort()).toEqual([
      "azhl-p0051",
      "azhl-p0052",
      "azhl-p0053",
      "azhl-p0054",
      "azhl-p0055",
    ]);
    expect(plan.linkPlayers).toEqual([]);
    expect(plan.updatePlayers).toEqual([]);
    expect(plan.archivePlayers).toEqual([]);
    expect(plan.successorChanges).toHaveLength(33);
    expect(new Set(plan.successorChanges.map((c) => c.field))).toEqual(new Set(["jersey"]));
    // Existing memberships only ever change number fields (confirmations or displacements).
    for (const m of plan.updateMemberships)
      for (const c of m.changes) expect(["jerseyNumber", "jerseyNumberStatus"]).toContain(c.field);
    expect(plan.numberConflicts).toEqual([]);
  });

  it("applies v1 → v2 preserving all 50 identities and every unrelated record", async () => {
    const before = await prisma().player.findMany({ orderBy: { id: "asc" } });
    const membershipIds = (await roster()).map((m) => [m.player.importKey, m.id]);
    const league = await unrelatedDataSnapshot(prisma());
    expect((await applyV2()).applied).toBe(true);

    const after = await roster();
    const players = await prisma().player.findMany({ orderBy: { id: "asc" } });
    expect(players).toHaveLength(55);
    // The 50 v1 identities: same ids, keys, names, handedness — only numbers may have changed.
    for (const p of before)
      expect(players.find((x) => x.id === p.id)).toMatchObject({
        importKey: p.importKey,
        fullName: p.fullName,
        shoots: p.shoots,
        status: "ACTIVE",
      });
    for (const [key, id] of membershipIds)
      expect(after.find((m) => m.player.importKey === key)?.id).toBe(id);
    expect(await unrelatedDataSnapshot(prisma())).toEqual(league);

    const byTeam = (abbr: string) => after.filter((m) => m.team.abbreviation === abbr);
    expect(["QAR", "GAL", "ULD", "BUT"].map((t) => byTeam(t).length)).toEqual([14, 14, 14, 13]);
    expect(
      after
        .filter((m) => m.position === "G")
        .map((m) => m.team.abbreviation)
        .sort(),
    ).toEqual(["BUT", "GAL", "QAR", "ULD"]);
    const confirmed = after.filter((m) => m.jerseyNumberStatus === "CONFIRMED");
    const provisional = after.filter((m) => m.jerseyNumberStatus === "PROVISIONAL");
    expect([confirmed.length, provisional.length]).toEqual([46, 9]);
    expect(provisional.map((m) => m.player.importKey).sort()).toEqual([
      "azhl-p0012",
      "azhl-p0025",
      "azhl-p0038",
      "azhl-p0050",
      "azhl-p0051",
      "azhl-p0052",
      "azhl-p0053",
      "azhl-p0054",
      "azhl-p0055",
    ]);
    // Every confirmed number is exactly the manifest's; every membership has a number.
    for (const mp of V2.players.filter((p) => p.jersey?.status === "CONFIRMED")) {
      const m = after.find((x) => x.player.importKey === mp.importKey)!;
      expect([mp.importKey, m.jerseyNumber]).toEqual([mp.importKey, mp.jersey!.number]);
    }
    expect(after.every((m) => m.jerseyNumber !== null)).toBe(true);
    // Lines and reserves preserved; new players get no line, no reserve status, no invented facts.
    for (const mp of V1.players) {
      const m = after.find((x) => x.player.importKey === mp.importKey)!;
      expect([mp.importKey, m.line, m.rosterStatus, m.position]).toEqual([
        mp.importKey,
        mp.line,
        mp.rosterStatus,
        mp.position,
      ]);
    }
    const fresh = after.filter((m) => Number(m.player.importKey!.slice(-4)) > 50);
    expect(
      fresh.map((m) => [m.player.importKey, m.team.abbreviation, m.position, m.player.shoots]),
    ).toEqual([
      ["azhl-p0051", "BUT", "G", null],
      ["azhl-p0052", "ULD", null, "L"],
      ["azhl-p0053", "QAR", null, null],
      ["azhl-p0054", "GAL", null, null],
      ["azhl-p0055", "QAR", null, null],
    ]);
    expect(fresh.every((m) => m.line === null && m.rosterStatus === "ACTIVE")).toBe(true);
    expect(fresh.every((m) => m.player.birthDate === null && m.player.birthYear === null)).toBe(
      true,
    );
    // Both Orkhan Kazimov identities stay distinct.
    const orkhans = after.filter((m) => m.player.fullName === "Orkhan Kazimov");
    expect(orkhans.map((m) => [m.player.importKey, m.jerseyNumber, m.position])).toEqual([
      ["azhl-p0015", 7, "RW"],
      ["azhl-p0023", 20, "G"],
    ]);
    expect(orkhans[0]!.playerId).not.toBe(orkhans[1]!.playerId);

    expect(await verifyRosterState(prisma(), V2, seasonId)).toEqual([]);
    expect((await verifyApprovedState(prisma(), seasonId)).violations).toEqual([]);
  });

  it("re-importing v2 is a no-op; re-running the superseded v1 is refused with zero writes", async () => {
    await applyV2();
    const snapshot = await rosterSnapshot(prisma());
    const again = await planV2();
    expect([again.status, again.blockers]).toEqual(["ALREADY_APPLIED", []]);
    expect(
      (
        await applyRosterImport(prisma(), V2, EMPTY_RECONCILIATION(V2), {
          ...T,
          planChecksum: again.planChecksum,
        })
      ).applied,
    ).toBe(false);
    // v1 doesn't describe the current roster (it lacks the five v2 players): never re-applied.
    const old = await planRosterImport(prisma(), V1, EMPTY_RECONCILIATION(V1), T);
    expect(old.status).toBe("BLOCKED");
    expect(old.blockers.join("\n")).toMatch(
      /azhl-p0051 .* has a 2026-27 membership but is not in manifest 2026-27-draft-v1/,
    );
    await expect(
      applyRosterImport(prisma(), V1, EMPTY_RECONCILIATION(V1), {
        ...T,
        planChecksum: old.planChecksum,
      }),
    ).rejects.toThrow(RosterPlanBlockedError);
    expect(await rosterSnapshot(prisma())).toEqual(snapshot);
  });

  it("edited v2 content under the same version is rejected once v2 is applied", async () => {
    await applyV2();
    const edited: RosterManifest = {
      ...V2,
      players: V2.players.map((p) =>
        p.importKey === "azhl-p0002" ? { ...p, jersey: { number: 16, status: "CONFIRMED" } } : p,
      ),
    };
    const plan = await planV2(edited);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.blockers.join()).toMatch(/already applied with a different manifest/);
  });

  it("a confirmed number already held by another confirmed player blocks v2", async () => {
    // Before v2, the league confirmed #17 for Imran Nasibov; v2 confirms #17 for Volkov.
    await confirm("2026-27-numbers-001", [{ importKey: "azhl-p0012", number: 17 }]);
    const before = await rosterSnapshot(prisma());
    const plan = await planV2();
    expect(plan.status).toBe("BLOCKED");
    expect(plan.blockers.join()).toMatch(/number conflict: .*17/);
    await expect(
      applyRosterImport(prisma(), V2, EMPTY_RECONCILIATION(V2), {
        ...T,
        planChecksum: plan.planChecksum,
      }),
    ).rejects.toThrow(RosterPlanBlockedError);
    expect(await rosterSnapshot(prisma())).toEqual(before);
  });

  it("a v2 number that contradicts a later approved correction is a correction conflict", async () => {
    await confirm("2026-27-numbers-001", [{ importKey: "azhl-p0001", number: 36 }]);
    const plan = await planV2();
    expect(plan.status).toBe("BLOCKED");
    expect(plan.blockers.join()).toMatch(/correction conflict: azhl-p0001 jersey/);
  });

  it("provisional holders of newly confirmed numbers are moved, never left in conflict", async () => {
    await applyV2();
    const after = await roster();
    for (const abbr of ["QAR", "ULD", "GAL", "BUT"]) {
      const numbers = after.filter((m) => m.team.abbreviation === abbr).map((m) => m.jerseyNumber);
      expect(new Set(numbers).size).toBe(numbers.length);
    }
    // Togrul and Rashid keep their unverified (provisional) numbers unless displaced.
    for (const [key, hint] of [
      ["azhl-p0038", 78],
      ["azhl-p0050", 18],
    ] as const) {
      const m = after.find((x) => x.player.importKey === key)!;
      expect([m.jerseyNumberStatus, m.jerseyNumber]).toEqual(["PROVISIONAL", hint]);
    }
  });

  it("v2 requires maintenance like every roster import", async () => {
    await setPublicationState(prisma(), { seasonId, ...T, state: "PUBLISHED", reason: "test" });
    const plan = await planV2();
    await expect(
      applyRosterImport(prisma(), V2, EMPTY_RECONCILIATION(V2), {
        ...T,
        planChecksum: plan.planChecksum,
      }),
    ).rejects.toThrow(/PUBLISHED/);
    await setPublicationState(prisma(), { seasonId, ...T, state: "MAINTENANCE", reason: "test" });
  });
});
