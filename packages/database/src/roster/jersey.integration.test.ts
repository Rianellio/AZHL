import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  applyJerseyUpdate,
  parseJerseyUpdateBatch,
  planJerseyUpdate,
  type JerseyUpdateBatch,
} from "./jersey-update";
import { ROSTER_2026_27_DRAFT_V1 } from "./manifests/2026-27-draft-v1";
import {
  TEST_TARGET,
  createTestDatabase,
  hasTestDatabase,
  importReviewed,
  resetRoster,
  rosterSnapshot,
  type TestDatabase,
} from "./test-support";
import { RosterPlanBlockedError, RosterValidationError, StalePlanError } from "./types";
import { parseManifest } from "./validate-manifest";

const V1 = parseManifest(JSON.parse(JSON.stringify(ROSTER_2026_27_DRAFT_V1)));
const T = { target: TEST_TARGET };
const batch = (version: string, updates: JerseyUpdateBatch["updates"]): JerseyUpdateBatch => ({
  version,
  league: "azhl",
  season: "2026-27",
  updates,
});

describe.skipIf(!hasTestDatabase)("jersey number management (PostgreSQL)", () => {
  let db: TestDatabase;
  const number = async (importKey: string) => {
    const m = await db.prisma.rosterMembership.findFirstOrThrow({
      where: { player: { importKey } },
    });
    return { n: m.jerseyNumber, s: m.jerseyNumberStatus, playerId: m.playerId, id: m.id };
  };
  const apply = async (b: JerseyUpdateBatch) =>
    applyJerseyUpdate(db.prisma, b, {
      ...T,
      planChecksum: (await planJerseyUpdate(db.prisma, b, T)).planChecksum,
    });

  beforeAll(async () => {
    db = await createTestDatabase("jersey");
  });
  afterAll(async () => db?.drop());
  beforeEach(async () => {
    await resetRoster(db.prisma);
    await importReviewed(db.prisma, V1);
  });

  it("confirms a provisional number without changing it", async () => {
    expect(await number("azhl-p0038")).toMatchObject({ n: 78, s: "PROVISIONAL" });
    await apply(batch("2026-27-numbers-001", [{ importKey: "azhl-p0038", number: 78 }]));
    expect(await number("azhl-p0038")).toMatchObject({ n: 78, s: "CONFIRMED" });
  });

  it("lets a confirmed number displace another player's provisional number, with a recorded reason", async () => {
    // QARTAL provisional numbers are allocated 1,2,3,... in import-key order: p0001 holds #1.
    expect(await number("azhl-p0001")).toMatchObject({ n: 1, s: "PROVISIONAL" });
    const plan = await planJerseyUpdate(
      db.prisma,
      batch("2026-27-numbers-001", [{ importKey: "azhl-p0002", number: 1 }]),
      T,
    );
    expect(plan.status).toBe("READY");
    expect(plan.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          importKey: "azhl-p0002",
          kind: "confirmed",
          to: { number: 1, status: "CONFIRMED" },
        }),
        expect.objectContaining({
          importKey: "azhl-p0001",
          kind: "displaced",
          reason: "provisional #1 displaced by confirmed #1 of azhl-p0002",
        }),
      ]),
    );
    const before = await number("azhl-p0001");
    await applyJerseyUpdate(
      db.prisma,
      batch("2026-27-numbers-001", [{ importKey: "azhl-p0002", number: 1 }]),
      { ...T, planChecksum: plan.planChecksum },
    );
    expect(await number("azhl-p0002")).toMatchObject({ n: 1, s: "CONFIRMED" });
    const after = await number("azhl-p0001");
    expect(after).toMatchObject({ s: "PROVISIONAL", playerId: before.playerId, id: before.id });
    expect(after.n).not.toBe(1);
    const op = await db.prisma.rosterOperation.findFirstOrThrow({
      where: { kind: "JERSEY_UPDATE" },
    });
    expect(JSON.stringify(op.summary)).toMatch(/displaced by confirmed #1/);
  });

  it("swaps two confirmed numbers atomically (despite the unique index)", async () => {
    await apply(
      batch("2026-27-numbers-001", [
        { importKey: "azhl-p0013", number: 99 },
        { importKey: "azhl-p0014", number: 22 },
      ]),
    );
    expect(await number("azhl-p0013")).toMatchObject({ n: 99, s: "CONFIRMED" });
    expect(await number("azhl-p0014")).toMatchObject({ n: 22, s: "CONFIRMED" });
  });

  it("applies a three-way rotation atomically", async () => {
    await apply(
      batch("2026-27-numbers-001", [
        { importKey: "azhl-p0013", number: 99 },
        { importKey: "azhl-p0014", number: 7 },
        { importKey: "azhl-p0015", number: 22 },
      ]),
    );
    expect([
      (await number("azhl-p0013")).n,
      (await number("azhl-p0014")).n,
      (await number("azhl-p0015")).n,
    ]).toEqual([99, 7, 22]);
  });

  it("proves a naive sequential swap would violate the unique index", async () => {
    const a = await number("azhl-p0013");
    await expect(
      db.prisma.rosterMembership.update({ where: { id: a.id }, data: { jerseyNumber: 99 } }),
    ).rejects.toThrow(/Unique constraint/);
  });

  it("rejects a confirmed-confirmed conflict and leaves state unchanged", async () => {
    const before = await rosterSnapshot(db.prisma);
    const conflicting = batch("2026-27-numbers-001", [{ importKey: "azhl-p0013", number: 99 }]); // 99 is Nurlan Isayev's confirmed number
    const plan = await planJerseyUpdate(db.prisma, conflicting, T);
    expect(plan.status).toBe("BLOCKED");
    expect(plan.blockers.join()).toMatch(
      /ULD #99: newly confirmed for azhl-p0013 but already confirmed for azhl-p0014/,
    );
    await expect(
      applyJerseyUpdate(db.prisma, conflicting, { ...T, planChecksum: plan.planChecksum }),
    ).rejects.toThrow(RosterPlanBlockedError);
    expect(await rosterSnapshot(db.prisma)).toEqual(before);
  });

  it("allows the same number on different teams", async () => {
    await apply(batch("2026-27-numbers-001", [{ importKey: "azhl-p0026", number: 8 }])); // GALA #8; QARTAL and ULDUZ already have a confirmed #8
    expect(await number("azhl-p0026")).toMatchObject({ n: 8, s: "CONFIRMED" });
  });

  it("is idempotent per batch version and rejects edited content under the same version", async () => {
    const b = batch("2026-27-numbers-001", [{ importKey: "azhl-p0038", number: 78 }]);
    await apply(b);
    expect((await planJerseyUpdate(db.prisma, b, T)).status).toBe("ALREADY_APPLIED");
    const edited = batch("2026-27-numbers-001", [{ importKey: "azhl-p0038", number: 79 }]);
    expect((await planJerseyUpdate(db.prisma, edited, T)).blockers.join()).toMatch(
      /already applied with different content/,
    );
  });

  it("rejects a stale reviewed plan", async () => {
    const b = batch("2026-27-numbers-002", [{ importKey: "azhl-p0026", number: 50 }]);
    const plan = await planJerseyUpdate(db.prisma, b, T);
    await apply(batch("2026-27-numbers-001", [{ importKey: "azhl-p0027", number: 51 }]));
    await expect(
      applyJerseyUpdate(db.prisma, b, { ...T, planChecksum: plan.planChecksum }),
    ).rejects.toThrow(StalePlanError);
  });

  it("rejects invalid input before touching the database", () => {
    for (const bad of [0, 100, 7.5, "7"]) {
      expect(() =>
        parseJerseyUpdateBatch({
          version: "2026-27-numbers-009",
          league: "azhl",
          season: "2026-27",
          updates: [{ importKey: "azhl-p0001", number: bad }],
        }),
      ).toThrow(RosterValidationError);
    }
    expect(() =>
      parseJerseyUpdateBatch({
        version: "2026-27-numbers-009",
        league: "azhl",
        season: "2026-27",
        updates: [
          { importKey: "azhl-p0001", number: 5 },
          { importKey: "azhl-p0001", number: 6 },
        ],
      }),
    ).toThrow(/more than once/);
  });

  it("rolls a multi-row update back completely when a later statement fails", async () => {
    const before = await rosterSnapshot(db.prisma);
    const b = batch("2026-27-numbers-001", [
      { importKey: "azhl-p0013", number: 99 },
      { importKey: "azhl-p0014", number: 22 },
    ]);
    const plan = await planJerseyUpdate(db.prisma, b, T);
    // Fail the final assignment from inside PostgreSQL, after the staging NULLs and the first
    // assignment have already executed in the same transaction.
    await db.prisma.$executeRawUnsafe(`CREATE FUNCTION it_fail_22() RETURNS trigger AS $$ BEGIN
      IF NEW."jerseyNumber" = 22 THEN RAISE EXCEPTION 'injected failure on #22'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await db.prisma.$executeRawUnsafe(
      `CREATE TRIGGER it_fail_22 BEFORE UPDATE ON roster_memberships FOR EACH ROW EXECUTE FUNCTION it_fail_22()`,
    );
    try {
      await expect(
        applyJerseyUpdate(db.prisma, b, { ...T, planChecksum: plan.planChecksum }),
      ).rejects.toThrow(/injected failure on #22/);
    } finally {
      await db.prisma.$executeRawUnsafe(`DROP TRIGGER it_fail_22 ON roster_memberships`);
      await db.prisma.$executeRawUnsafe(`DROP FUNCTION it_fail_22()`);
    }
    expect(await rosterSnapshot(db.prisma)).toEqual(before);
    expect(await number("azhl-p0013")).toMatchObject({ n: 22, s: "CONFIRMED" });
  });
});
