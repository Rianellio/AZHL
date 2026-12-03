/**
 * AZHL-001-R2 regressions — one block per finding of the AZHL-001-R1 re-audit, each reproducing
 * the audited failure mechanism against real PostgreSQL. Interleavings between connections are
 * coordinated with gates and lock-wait observation (pg_stat_activity), never with sleeps.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Prisma, PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyRosterAdoption, planRosterAdoption } from "./adopt";
import { applyRosterImport, planRosterImport } from "./apply";
import { applyJerseyUpdate, planJerseyUpdate, type JerseyUpdateBatch } from "./jersey-update";
import { buildImportPlan, type RosterDbState } from "./plan";
import { setPublicationState } from "./publication";
import { applyRecovery, detachIdentity, planIdentityDetach, planRecovery } from "./recovery";
import type { ExpectedState } from "./snapshot";
import {
  PACKAGE_ROOT,
  TEST_TARGET,
  V1,
  createTestDatabase,
  ensureTestTarget,
  gate,
  hasTestDatabase,
  importReviewed,
  migrate,
  resetRoster,
  rosterSnapshot,
  runPrisma,
  runRosterCli,
  schemaAtMigration,
  seed,
  waitForLockWait,
  type TestDatabase,
} from "./test-support";
import {
  EMPTY_RECONCILIATION,
  PostconditionError,
  RosterPlanBlockedError,
  type ManifestPlayer,
  type ReconciliationFile,
  type RosterManifest,
} from "./types";
import { verifyApprovedState } from "./verify";

const T = { target: TEST_TARGET };
const NO_RECON = EMPTY_RECONCILIATION(V1);
const PRE_REMEDIATION = "20261126120000_player_registry_rosters";
const HARDENING = "20261126210000_player_registry_hardening";
const R2_MIGRATION = "20261129120000_player_registry_r2";

const numbersBatch = (version: string, updates: JerseyUpdateBatch["updates"]) => ({
  version,
  league: "azhl",
  season: "2026-27",
  updates,
});

function successor(base: RosterManifest, version: string): RosterManifest {
  return {
    ...base,
    version,
    previousVersion: base.version,
    players: base.players.map((p: ManifestPlayer) => ({ ...p })),
  };
}

/** An error, or null when the promise fulfilled. */
const settle = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (error: unknown) => error,
  );

/** Matches PostgreSQL serialization failures (40001) as surfaced by Prisma. */
const SERIALIZATION = /could not serialize|40001|P2034|write conflict/i;

const PRE_AZHL003_SEED = "prisma/fixtures/seed-pre-azhl003.ts";

/** A database at an earlier point of the migration history, then bootstrapped by the seed. */
async function databaseAt(label: string, lastMigration: string): Promise<TestDatabase> {
  const db = await createTestDatabase(label, { migrate: false, seed: false });
  const schema = schemaAtMigration(lastMigration);
  try {
    migrate(db.url, schema.schemaPath);
    seed(db.url, PRE_AZHL003_SEED); // the bootstrap of that era (today's seed needs today's schema)
  } catch (error) {
    await db.drop();
    throw error;
  } finally {
    schema.cleanup();
  }
  return db;
}

describe.skipIf(!hasTestDatabase)("AZHL-001-R2 remediation (PostgreSQL)", () => {
  let db: TestDatabase;
  let other: PrismaClient; // an independent connection pool: a non-cooperating writer
  let seasonId: string;
  let season2Id: string;
  const prisma = () => db.prisma;
  const membershipOf = (importKey: string) =>
    prisma().rosterMembership.findFirstOrThrow({
      where: { player: { importKey }, seasonId },
      include: { player: true, team: true },
    });
  const latestOp = () =>
    prisma().rosterOperation.findFirstOrThrow({ orderBy: { sequence: "desc" } });
  const importWith = async (client: PrismaClient, recon: ReconciliationFile) => {
    const plan = await planRosterImport(client, V1, recon, T);
    expect(plan.blockers).toEqual([]);
    return applyRosterImport(client, V1, recon, { ...T, planChecksum: plan.planChecksum });
  };
  const recoverWith = async (client: PrismaClient, sequence: number) => {
    const plan = await planRecovery(client, { operation: String(sequence), ...T });
    expect(plan.blockers).toEqual([]);
    return applyRecovery(client, {
      operation: String(sequence),
      ...T,
      planChecksum: plan.planChecksum,
      reason: "reviewed recovery",
    });
  };
  const confirmNumbers = async (
    version: string,
    updates: JerseyUpdateBatch["updates"],
    testHooks?: Parameters<typeof applyJerseyUpdate>[2]["testHooks"],
  ) => {
    const batch = numbersBatch(version, updates);
    const plan = await planJerseyUpdate(prisma(), batch, T);
    expect(plan.blockers).toEqual([]);
    return applyJerseyUpdate(prisma(), batch, {
      ...T,
      planChecksum: plan.planChecksum,
      ...(testHooks ? { testHooks } : {}),
    });
  };

  beforeAll(async () => {
    db = await createTestDatabase("r2");
    other = new PrismaClient({ datasources: { db: { url: db.url } } });
    await ensureTestTarget(db.prisma);
    const season = await db.prisma.season.findFirstOrThrow({ where: { label: "2026-27" } });
    seasonId = season.id;
    season2Id = (
      await db.prisma.season.create({
        data: {
          leagueId: season.leagueId,
          label: "2025-26",
          startDate: new Date("2025-10-01"),
          endDate: new Date("2026-04-01"),
        },
      })
    ).id;
  });
  afterAll(async () => {
    await other?.$disconnect();
    await db?.drop();
  });
  beforeEach(async () => resetRoster(db.prisma));

  // -------------------------------------------------------------------------------------------
  // R1 re-audit P1 #1 — recovery with the documented restricted roles
  // -------------------------------------------------------------------------------------------
  describe("recovery authorization with the documented roles (AZHL-001-01)", () => {
    const suffix = `${process.pid}_${Date.now().toString(36)}`;
    const roles = { web: `azhl_it_web_${suffix}`, operator: `azhl_it_operator_${suffix}` };
    const password = "it-only-disposable";
    let operator: PrismaClient;
    let web: PrismaClient;
    const clientFor = (role: string) => {
      const url = new URL(db.url);
      url.username = role;
      url.password = password;
      return new PrismaClient({ datasources: { db: { url: url.toString() } } });
    };

    beforeAll(async () => {
      for (const role of Object.values(roles))
        await prisma().$executeRawUnsafe(
          `CREATE ROLE "${role}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD '${password}'`,
        );
      // Exactly the documented grant script (runbook §12), with its psql variables substituted.
      const script = readFileSync(
        path.join(PACKAGE_ROOT, "prisma", "roles", "roster-role-grants.sql"),
        "utf8",
      )
        .replace(/:"web_role"/g, `"${roles.web}"`)
        .replace(/:"operator_role"/g, `"${roles.operator}"`)
        .replace(/--[^\n]*/g, "");
      for (const statement of script.split(";").map((s) => s.trim()))
        if (statement) await prisma().$executeRawUnsafe(statement);
      operator = clientFor(roles.operator);
      web = clientFor(roles.web);
    });
    afterAll(async () => {
      await operator?.$disconnect();
      await web?.$disconnect();
      for (const role of Object.values(roles)) {
        await prisma().$executeRawUnsafe(`DROP OWNED BY "${role}"`);
        await prisma().$executeRawUnsafe(`DROP ROLE "${role}"`);
      }
    });

    it("the operator role completes a reviewed recovery and identity repair; history is kept", async () => {
      const real = await prisma().player.create({ data: { fullName: "Ismail Iusifli" } });
      const demo = await prisma().player.create({ data: { fullName: "Elvin Zamanov" } });
      const wrong: ReconciliationFile = {
        ...NO_RECON,
        link: [{ playerId: demo.id, importKey: "azhl-p0005", evidence: "mistake" }],
        archive: [{ playerId: real.id, reason: "mistake" }],
      };
      await importWith(operator, wrong);
      const imported = await latestOp();

      const result = await recoverWith(operator, imported.sequence);
      expect(result.status).toBe("READY");
      expect(await prisma().player.findUniqueOrThrow({ where: { id: demo.id } })).toMatchObject({
        id: demo.id,
        importKey: null,
        fullName: "Elvin Zamanov",
      });
      expect(await prisma().playerIdentityRepair.findMany()).toEqual([
        expect.objectContaining({
          playerId: demo.id,
          fromImportKey: "azhl-p0005",
          toImportKey: null,
          operationId: result.recoveryOperationId,
        }),
      ]);

      // Corrected re-apply by the same role: the real row keeps its id and becomes azhl-p0005.
      await importWith(operator, {
        ...wrong,
        link: [{ playerId: real.id, importKey: "azhl-p0005", evidence: "same person" }],
        archive: [{ playerId: demo.id, reason: "generated demo row" }],
      });
      expect(await membershipOf("azhl-p0005")).toMatchObject({ playerId: real.id });
      const orkhans = await prisma().player.findMany({
        where: { fullName: "Orkhan Kazimov" },
        orderBy: { importKey: "asc" },
      });
      expect(orkhans.map((p) => p.importKey)).toEqual(["azhl-p0015", "azhl-p0023"]);
      expect(new Set(orkhans.map((p) => p.id)).size).toBe(2);
      expect((await verifyApprovedState(operator, seasonId)).violations).toEqual([]);

      // Identity detachment by the operator role.
      const stray = await prisma().player.create({
        data: { importKey: "azhl-p0777", fullName: "Stray" },
      });
      const detach = await planIdentityDetach(operator, { playerId: stray.id, seasonId, ...T });
      expect(detach.blockers).toEqual([]);
      await detachIdentity(operator, {
        playerId: stray.id,
        seasonId,
        ...T,
        planChecksum: detach.planChecksum,
        reason: "key belongs to nobody",
      });
      expect(await prisma().player.findUniqueOrThrow({ where: { id: stray.id } })).toMatchObject({
        importKey: null,
      });
      expect(await prisma().playerIdentityRepair.count()).toBe(2);
      expect((await verifyApprovedState(operator, seasonId)).violations).toEqual([]);
    });

    it("the operator role cannot fabricate an identity repair", async () => {
      await importReviewed(prisma());
      const imported = await latestOp();
      const target = await membershipOf("azhl-p0003");
      const keyChange = (operationId: string | null) => Prisma.sql`
        INSERT INTO player_identity_repairs (id, "playerId", "fromImportKey", "toImportKey", reason, "operationId", "transactionId")
        VALUES (gen_random_uuid()::text, ${target.playerId}, 'azhl-p0003', NULL, 'forged', ${operationId}, 0)`;
      const changeSet = JSON.stringify({
        players: [
          {
            id: target.playerId,
            before: { importKey: "azhl-p0003" },
            after: { importKey: null },
          },
        ],
        memberships: [],
      });
      const forge = (kind: string, input: object) => Prisma.sql`
        INSERT INTO roster_operations (id, kind, "seasonId", version, "inputChecksum", "planChecksum", summary, input, "changeSet")
        VALUES (${`forged-${kind}`}, ${kind}::"RosterOperationKind", ${seasonId}, 'forged', 'x', 'x', '{}'::jsonb, ${JSON.stringify(input)}::jsonb, ${changeSet}::jsonb)`;
      const attempts: [string, (tx: Prisma.TransactionClient) => Promise<unknown>, RegExp][] = [
        [
          "a repair row on its own",
          (tx) => tx.$executeRaw(keyChange(null)),
          /must name the reviewed roster operation/,
        ],
        [
          "a direct key change",
          (tx) =>
            tx.$executeRaw`UPDATE players SET "importKey" = NULL WHERE id = ${target.playerId}`,
          /importKey is immutable/,
        ],
        [
          "a fabricated recovery that reverts nothing",
          async (tx) => {
            await tx.$executeRaw(forge("ROSTER_RECOVERY", { revertedOperationId: imported.id }));
            await tx.$executeRaw(keyChange("forged-ROSTER_RECOVERY"));
          },
          /does not revert a recorded roster operation/,
        ],
        [
          "a fabricated recovery of a recorded operation that never made the change",
          async (tx) => {
            await tx.$executeRaw(forge("ROSTER_RECOVERY", { revertedOperationId: imported.id }));
            await tx.$executeRaw`UPDATE roster_operations SET "revertedAt" = now(), "revertedByOperationId" = 'forged-ROSTER_RECOVERY' WHERE id = ${imported.id}`;
            await tx.$executeRaw(keyChange("forged-ROSTER_RECOVERY"));
          },
          /never made the key change/,
        ],
        [
          "a fabricated reverted operation in the same transaction",
          async (tx) => {
            await tx.$executeRaw(forge("MANIFEST_IMPORT", {}));
            await tx.$executeRaw(
              forge("ROSTER_RECOVERY", { revertedOperationId: "forged-MANIFEST_IMPORT" }),
            );
            await tx.$executeRaw`UPDATE roster_operations SET "revertedAt" = now(), "revertedByOperationId" = 'forged-ROSTER_RECOVERY' WHERE id = 'forged-MANIFEST_IMPORT'`;
          },
          /cannot be reverted in the transaction that recorded it/,
        ],
        [
          "a fabricated detachment of an identity with roster history",
          async (tx) => {
            await tx.$executeRaw(
              forge("IDENTITY_REPAIR", {
                playerId: target.playerId,
                detachedImportKey: "azhl-p0003",
              }),
            );
            await tx.$executeRaw(keyChange("forged-IDENTITY_REPAIR"));
          },
          /has roster history/,
        ],
        [
          "a repair from another operation kind",
          async (tx) => {
            await tx.$executeRaw(forge("JERSEY_UPDATE", {}));
            await tx.$executeRaw(keyChange("forged-JERSEY_UPDATE"));
          },
          /only ROSTER_RECOVERY and IDENTITY_REPAIR/,
        ],
      ];
      const before = await rosterSnapshot(prisma());
      for (const [label, attempt, pattern] of attempts) {
        const error = await settle(operator.$transaction((tx) => attempt(tx)));
        expect(String(error), label).toMatch(pattern);
      }
      expect(await rosterSnapshot(prisma())).toEqual(before);
      expect(await prisma().playerIdentityRepair.count()).toBe(0);
    });

    it("repair records stay append-only and ordinary application roles can't write them", async () => {
      const stray = await prisma().player.create({
        data: { importKey: "azhl-p0778", fullName: "Stray" },
      });
      const plan = await planIdentityDetach(prisma(), { playerId: stray.id, seasonId, ...T });
      await detachIdentity(prisma(), {
        playerId: stray.id,
        seasonId,
        ...T,
        planChecksum: plan.planChecksum,
        reason: "audit",
      });
      for (const statement of [
        `UPDATE player_identity_repairs SET reason = 'edited'`,
        `DELETE FROM player_identity_repairs`,
        `TRUNCATE player_identity_repairs`,
      ])
        await expect(operator.$executeRawUnsafe(statement)).rejects.toThrow(/permission denied/);
      for (const statement of [
        `INSERT INTO player_identity_repairs (id, "playerId", "fromImportKey", reason, "transactionId") VALUES ('w', '${stray.id}', 'azhl-p0778', 'x', 0)`,
        `INSERT INTO roster_operations (id, kind, "seasonId", version, "inputChecksum", "planChecksum", summary) VALUES ('w', 'IDENTITY_REPAIR', '${seasonId}', 'w', 'x', 'x', '{}')`,
        `UPDATE players SET "fullName" = 'x' WHERE id = '${stray.id}'`,
      ])
        await expect(web.$executeRawUnsafe(statement)).rejects.toThrow(/permission denied/);
      // AZHL-003-R2 (P0): identity repairs are private audit records — no web read either.
      await expect(web.playerIdentityRepair.count()).rejects.toThrow(/permission denied/);
      expect(await prisma().playerIdentityRepair.count()).toBe(1);
      // Even the owner can't rewrite the audit trail through row operations.
      await expect(
        prisma().$executeRawUnsafe(`UPDATE player_identity_repairs SET reason = 'edited'`),
      ).rejects.toThrow(/append-only/);
    });
  });

  // -------------------------------------------------------------------------------------------
  // R1 re-audit P1 #2 — approved-state integrity
  // -------------------------------------------------------------------------------------------
  describe("approved state = previous approved state + exactly the reviewed changes (AZHL-001-08)", () => {
    const editName = (client: PrismaClient, importKey: string, name: string) =>
      client.$executeRaw`UPDATE players SET "fullName" = ${name} WHERE "importKey" = ${importKey}`;

    it("a concurrent unrelated name change during a number batch aborts it and stays detectable", async () => {
      await importReviewed(prisma());
      const opsBefore = await prisma().rosterOperation.count();
      const error = await settle(
        confirmNumbers("2026-27-numbers-001", [{ importKey: "azhl-p0015", number: 17 }], {
          afterWrites: async () => {
            await editName(other, "azhl-p0003", "Concurrent Edit"); // commits immediately
          },
        }),
      );
      expect(error).toBeInstanceOf(PostconditionError);
      expect(String(error)).toMatch(/azhl-p0003: fullName/);
      expect(await membershipOf("azhl-p0015")).toMatchObject({ jerseyNumber: 7 });
      expect(await prisma().rosterOperation.count()).toBe(opsBefore);
      expect((await verifyApprovedState(prisma(), seasonId)).violations).toEqual([
        "azhl-p0003: fullName is Concurrent Edit, approved Daniil Kobelev",
      ]);
    });

    it("a change committed after the postcondition check is not approved by the batch", async () => {
      await importReviewed(prisma());
      await confirmNumbers("2026-27-numbers-001", [{ importKey: "azhl-p0015", number: 17 }], {
        afterPostconditions: async () => {
          await editName(other, "azhl-p0003", "Late Edit");
        },
      });
      expect(await membershipOf("azhl-p0015")).toMatchObject({ jerseyNumber: 17 });
      expect((await verifyApprovedState(prisma(), seasonId)).violations).toEqual([
        "azhl-p0003: fullName is Late Edit, approved Daniil Kobelev",
      ]);
    });

    it("existing drift blocks a number batch and is not legitimized", async () => {
      await importReviewed(prisma());
      await editName(prisma(), "azhl-p0003", "Drifted");
      const batch = numbersBatch("2026-27-numbers-001", [{ importKey: "azhl-p0015", number: 17 }]);
      const plan = await planJerseyUpdate(prisma(), batch, T);
      expect(plan.status).toBe("BLOCKED");
      expect(plan.blockers.join()).toMatch(/unexplained drift .*azhl-p0003: fullName/);
      await expect(
        applyJerseyUpdate(prisma(), batch, { ...T, planChecksum: plan.planChecksum }),
      ).rejects.toThrow(RosterPlanBlockedError);
      expect((await verifyApprovedState(prisma(), seasonId)).violations).toHaveLength(1);
    });

    it("existing drift blocks identity detachment and is not legitimized", async () => {
      await importReviewed(prisma());
      const stray = await prisma().player.create({
        data: { importKey: "azhl-p0779", fullName: "Stray" },
      });
      await editName(prisma(), "azhl-p0003", "Drifted");
      const plan = await planIdentityDetach(prisma(), { playerId: stray.id, seasonId, ...T });
      expect(plan.status).toBe("BLOCKED");
      expect(plan.blockers.join()).toMatch(/unexplained drift .*azhl-p0003: fullName/);
      await expect(
        detachIdentity(prisma(), {
          playerId: stray.id,
          seasonId,
          ...T,
          planChecksum: plan.planChecksum,
          reason: "x",
        }),
      ).rejects.toThrow(RosterPlanBlockedError);
      expect(await prisma().player.findUniqueOrThrow({ where: { id: stray.id } })).toMatchObject({
        importKey: "azhl-p0779",
      });
      expect((await verifyApprovedState(prisma(), seasonId)).violations).toEqual([
        "azhl-p0003: fullName is Drifted, approved Daniil Kobelev",
      ]);
    });

    it("identity detachment requires maintenance", async () => {
      await importReviewed(prisma());
      await setPublicationState(prisma(), { seasonId, ...T, state: "PUBLISHED", reason: "test" });
      const stray = await prisma().player.create({
        data: { importKey: "azhl-p0780", fullName: "Stray" },
      });
      const plan = await planIdentityDetach(prisma(), { playerId: stray.id, seasonId, ...T });
      expect(plan.blockers.join()).toMatch(/PUBLISHED/);
      await expect(
        detachIdentity(prisma(), {
          playerId: stray.id,
          seasonId,
          ...T,
          planChecksum: plan.planChecksum,
          reason: "x",
        }),
      ).rejects.toThrow(/PUBLISHED/);
      await setPublicationState(prisma(), { seasonId, ...T, state: "MAINTENANCE", reason: "t" });
    });

    it("existing drift blocks a recovery of an unrelated operation", async () => {
      await importReviewed(prisma());
      await confirmNumbers("2026-27-numbers-001", [{ importKey: "azhl-p0015", number: 17 }]);
      const numbers = await latestOp();
      await editName(prisma(), "azhl-p0003", "Drifted");
      const plan = await planRecovery(prisma(), { operation: String(numbers.sequence), ...T });
      expect(plan.status).toBe("BLOCKED");
      expect(plan.blockers.join()).toMatch(/unexplained drift .*azhl-p0003: fullName/);
    });

    it("a successor import doesn't approve a concurrent change to a player it leaves alone", async () => {
      await importReviewed(prisma());
      const v2 = successor(V1, "2026-27-draft-v2");
      const recon = EMPTY_RECONCILIATION(v2);
      const plan = await planRosterImport(prisma(), v2, recon, T);
      expect(plan.status).toBe("READY");
      const error = await settle(
        applyRosterImport(prisma(), v2, recon, {
          ...T,
          planChecksum: plan.planChecksum,
          testHooks: { afterWrites: async () => void (await editName(other, "azhl-p0003", "X")) },
        }),
      );
      expect(error).toBeInstanceOf(PostconditionError);
      expect(await prisma().rosterOperation.count({ where: { version: v2.version } })).toBe(0);
    });

    it("a legitimate number batch records exactly the previous state plus its numbers", async () => {
      await importReviewed(prisma());
      const previous = (await latestOp()).expectedState as unknown as ExpectedState;
      await confirmNumbers("2026-27-numbers-001", [{ importKey: "azhl-p0015", number: 17 }]);
      const next = (await latestOp()).expectedState as unknown as ExpectedState;
      // Only number fields may differ, and only for the batch (and any displaced holder).
      const withoutNumbers = (s: ExpectedState) =>
        s.entries.map((e) => ({ ...e, jerseyNumber: null, jerseyNumberStatus: null }));
      expect(withoutNumbers(next)).toEqual(withoutNumbers(previous));
      expect(next.entries.find((e) => e.importKey === "azhl-p0015")).toMatchObject({
        jerseyNumber: 17,
        jerseyNumberStatus: "CONFIRMED",
      });
      expect((await verifyApprovedState(prisma(), seasonId)).violations).toEqual([]);
      // Both Orkhan Kazimov identities stay separate through corrections.
      const [rw, g] = await Promise.all([membershipOf("azhl-p0015"), membershipOf("azhl-p0023")]);
      expect(rw.playerId).not.toBe(g.playerId);
      expect([rw.player.fullName, g.player.fullName]).toEqual(["Orkhan Kazimov", "Orkhan Kazimov"]);
      expect([rw.position, g.position, g.jerseyNumber]).toEqual(["RW", "G", 20]);
    });
  });

  // -------------------------------------------------------------------------------------------
  // R1 re-audit P1 #3 — the archive invariant under every isolation level
  // -------------------------------------------------------------------------------------------
  describe("archive invariant across isolation levels (AZHL-001-06)", () => {
    const LEVELS = [
      Prisma.TransactionIsolationLevel.ReadCommitted,
      Prisma.TransactionIsolationLevel.RepeatableRead,
      Prisma.TransactionIsolationLevel.Serializable,
    ] as const;
    type Level = (typeof LEVELS)[number];
    const RC = Prisma.TransactionIsolationLevel.ReadCommitted;
    let teamId: string;

    const fixture = async () => {
      teamId ??= (await prisma().team.findUniqueOrThrow({ where: { abbreviation: "QAR" } })).id;
      const player = await prisma().player.create({ data: { fullName: "Demo Candidate" } });
      const holder = await prisma().player.create({ data: { fullName: "Holder" } });
      const held = await prisma().rosterMembership.create({
        data: { playerId: holder.id, seasonId: season2Id, teamId },
      });
      return { playerId: player.id, heldMembershipId: held.id };
    };
    const archive = (tx: Prisma.TransactionClient | PrismaClient, playerId: string) =>
      tx.$executeRaw`UPDATE players SET status = 'ARCHIVED', "archivedAt" = now(), "archiveReason" = 'demo' WHERE id = ${playerId}`;
    const insertMembership = (tx: Prisma.TransactionClient | PrismaClient, playerId: string) =>
      tx.$executeRaw`INSERT INTO roster_memberships (id, "playerId", "seasonId", "teamId", "updatedAt") VALUES (gen_random_uuid()::text, ${playerId}, ${season2Id}, ${teamId}, now())`;
    const reassign = (tx: Prisma.TransactionClient | PrismaClient, id: string, playerId: string) =>
      tx.$executeRaw`UPDATE roster_memberships SET "playerId" = ${playerId} WHERE id = ${id}`;
    const inTx = (
      client: PrismaClient,
      level: Level,
      body: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) => client.$transaction(body, { isolationLevel: level, timeout: 60_000 });
    /** The invariant itself: no archived player holds any membership. */
    const violations = async () =>
      (
        await prisma().$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM roster_memberships m JOIN players p ON p.id = m."playerId"
          WHERE p.status = 'ARCHIVED'`
      )[0]!.n;
    const status = async (playerId: string) =>
      (await prisma().player.findUniqueOrThrow({ where: { id: playerId } })).status;
    const memberships = (playerId: string) =>
      prisma().rosterMembership.count({ where: { playerId } });

    describe.each(LEVELS)("%s", (level) => {
      const expectRejected = (error: unknown, readCommitted: RegExp) =>
        expect(String(error)).toMatch(level === RC ? readCommitted : SERIALIZATION);

      it("membership committed inside the archiver's snapshot: the archive fails", async () => {
        const { playerId } = await fixture();
        const snapshot = gate();
        const proceed = gate();
        const archiving = settle(
          inTx(prisma(), level, async (tx) => {
            await tx.$queryRaw`SELECT count(*)::int FROM roster_memberships WHERE "playerId" = ${playerId}`;
            snapshot.open();
            await proceed.wait;
            await archive(tx, playerId);
          }),
        );
        await snapshot.wait;
        await insertMembership(other, playerId); // commits
        proceed.open();
        expectRejected(await archiving, /has roster memberships and cannot be archived/);
        expect([await status(playerId), await memberships(playerId), await violations()]).toEqual([
          "ACTIVE",
          1,
          0,
        ]);
      });

      it("archive committed inside the membership writer's snapshot: the membership fails", async () => {
        const { playerId } = await fixture();
        const snapshot = gate();
        const proceed = gate();
        const inserting = settle(
          inTx(prisma(), level, async (tx) => {
            await tx.$queryRaw`SELECT status::text FROM players WHERE id = ${playerId}`;
            snapshot.open();
            await proceed.wait;
            await insertMembership(tx, playerId);
          }),
        );
        await snapshot.wait;
        await archive(other, playerId); // commits
        proceed.open();
        expectRejected(await inserting, /is archived and cannot hold a roster membership/);
        expect([await status(playerId), await memberships(playerId), await violations()]).toEqual([
          "ARCHIVED",
          0,
          0,
        ]);
      });

      it("membership writer waiting on an uncommitted archive fails once it commits", async () => {
        const { playerId } = await fixture();
        const archived = gate();
        const commit = gate();
        const archiving = inTx(other, RC, async (tx) => {
          await archive(tx, playerId);
          archived.open();
          await commit.wait;
        });
        await archived.wait;
        const inserting = settle(inTx(prisma(), level, (tx) => insertMembership(tx, playerId)));
        await waitForLockWait(other, "%INSERT INTO roster_memberships%");
        commit.open();
        await archiving;
        expectRejected(await inserting, /is archived and cannot hold a roster membership/);
        expect([await status(playerId), await memberships(playerId), await violations()]).toEqual([
          "ARCHIVED",
          0,
          0,
        ]);
      });

      it("archiver waiting on an uncommitted membership fails once it commits", async () => {
        const { playerId } = await fixture();
        const inserted = gate();
        const commit = gate();
        const inserting = inTx(other, RC, async (tx) => {
          await insertMembership(tx, playerId);
          inserted.open();
          await commit.wait;
        });
        await inserted.wait;
        const archiving = settle(inTx(prisma(), level, (tx) => archive(tx, playerId)));
        await waitForLockWait(other, "%UPDATE players SET status%");
        commit.open();
        await inserting;
        expectRejected(await archiving, /has roster memberships and cannot be archived/);
        expect([await status(playerId), await memberships(playerId), await violations()]).toEqual([
          "ACTIVE",
          1,
          0,
        ]);
      });

      it("reassignment committed inside the archiver's snapshot: the archive fails", async () => {
        const { playerId, heldMembershipId } = await fixture();
        const snapshot = gate();
        const proceed = gate();
        const archiving = settle(
          inTx(prisma(), level, async (tx) => {
            await tx.$queryRaw`SELECT count(*)::int FROM roster_memberships WHERE "playerId" = ${playerId}`;
            snapshot.open();
            await proceed.wait;
            await archive(tx, playerId);
          }),
        );
        await snapshot.wait;
        await reassign(other, heldMembershipId, playerId); // commits
        proceed.open();
        expectRejected(await archiving, /has roster memberships and cannot be archived/);
        expect([await status(playerId), await memberships(playerId), await violations()]).toEqual([
          "ACTIVE",
          1,
          0,
        ]);
      });

      it("reassignment waiting on an uncommitted archive fails once it commits", async () => {
        const { playerId, heldMembershipId } = await fixture();
        const archived = gate();
        const commit = gate();
        const archiving = inTx(other, RC, async (tx) => {
          await archive(tx, playerId);
          archived.open();
          await commit.wait;
        });
        await archived.wait;
        const moving = settle(
          inTx(prisma(), level, (tx) => reassign(tx, heldMembershipId, playerId)),
        );
        await waitForLockWait(other, '%UPDATE roster_memberships SET "playerId"%');
        commit.open();
        await archiving;
        expectRejected(await moving, /is archived and cannot hold a roster membership/);
        expect([await status(playerId), await memberships(playerId), await violations()]).toEqual([
          "ARCHIVED",
          0,
          0,
        ]);
      });

      it("a membership writer that rolls back leaves the archive free to commit", async () => {
        const { playerId } = await fixture();
        const inserted = gate();
        const rollback = gate();
        const inserting = settle(
          inTx(other, RC, async (tx) => {
            await insertMembership(tx, playerId);
            inserted.open();
            await rollback.wait;
            throw new Error("injected rollback");
          }),
        );
        await inserted.wait;
        const archiving = inTx(prisma(), level, (tx) => archive(tx, playerId));
        await waitForLockWait(other, "%UPDATE players SET status%");
        rollback.open();
        expect(String(await inserting)).toMatch(/injected rollback/);
        await archiving;
        expect([await status(playerId), await memberships(playerId), await violations()]).toEqual([
          "ARCHIVED",
          0,
          0,
        ]);
      });
    });

    it("documented deadlock: player-first locking vs direct reassignment aborts one side safely", async () => {
      const { playerId, heldMembershipId } = await fixture();
      const locked = gate();
      const proceed = gate();
      const playerFirst = settle(
        inTx(other, RC, async (tx) => {
          await tx.$queryRaw`SELECT id FROM players WHERE id = ${playerId} FOR UPDATE`;
          locked.open();
          await proceed.wait;
          await tx.$executeRaw`UPDATE roster_memberships SET "rosterStatus" = 'RESERVE' WHERE id = ${heldMembershipId}`;
          await archive(tx, playerId);
        }),
      );
      await locked.wait;
      const moving = settle(inTx(prisma(), RC, (tx) => reassign(tx, heldMembershipId, playerId)));
      await waitForLockWait(other, '%UPDATE roster_memberships SET "playerId"%');
      proceed.open();
      const errors = [await playerFirst, await moving];
      // PostgreSQL detects the cycle and aborts one transaction (40P01); the survivor either
      // archives a player without memberships or moves the membership to an active player.
      expect(
        errors
          .filter((e) => e !== null)
          .map(String)
          .join(),
      ).toMatch(/deadlock|40P01|P2034|is archived|has roster memberships/i);
      expect(errors.filter((e) => e === null).length).toBeLessThanOrEqual(1);
      expect(await violations()).toBe(0);
    });
  });

  // -------------------------------------------------------------------------------------------
  // R1 re-audit P2 #6 — rejected report destinations print nothing private
  // -------------------------------------------------------------------------------------------
  describe("private report destinations are validated before any output (AZHL-001-17)", () => {
    const SENTINEL_NAME = "Zzqx Sentinellegacy";
    const SENTINEL_ID = "zzqx-sentinel-legacy-id";
    let dir: string;
    beforeAll(() => {
      dir = mkdtempSync(path.join(tmpdir(), "azhl-r2-cli-"));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it("refuses inside-worktree and existing destinations with exit 1, no file, no writes, no inventory", async () => {
      await importReviewed(prisma());
      await prisma().player.create({ data: { id: SENTINEL_ID, fullName: SENTINEL_NAME } });
      const existing = path.join(dir, "exists.json");
      writeFileSync(existing, "{}");
      const insideName = `r2-refused-${process.pid}.json`;
      const before = await rosterSnapshot(prisma());
      for (const args of [
        ["--json", insideName],
        ["--json", existing],
        ["--write-reconciliation-template", insideName],
        ["--write-reconciliation-template", existing],
      ]) {
        const result = runRosterCli("roster-import", ["--target", TEST_TARGET, ...args], db.url);
        expect(result.status, args.join(" ")).toBe(1);
        expect(result.stderr).toMatch(/inside the repository worktree|Refusing to overwrite/);
        for (const out of [result.stdout, result.stderr]) {
          expect(out).not.toContain(SENTINEL_NAME);
          expect(out).not.toContain(SENTINEL_ID);
        }
      }
      expect(existsSync(path.join(PACKAGE_ROOT, insideName))).toBe(false);
      expect(readFileSync(existing, "utf8")).toBe("{}");
      expect(await rosterSnapshot(prisma())).toEqual(before);
      // The same inventory is reported normally to an accepted destination.
      const accepted = runRosterCli(
        "roster-import",
        ["--target", TEST_TARGET, "--json", path.join(dir, "plan.json")],
        db.url,
      );
      expect(accepted.stdout).toContain(SENTINEL_NAME);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// R1 re-audit P1 #4 — adoption of a database imported by the original AZHL-001 tooling
// ---------------------------------------------------------------------------------------------
describe.skipIf(!hasTestDatabase)("predecessor database adoption (AZHL-001-05/-08)", () => {
  /**
   * Original AZHL-001 schema + the roster exactly as the original importer wrote it: the same
   * planner and allocation rules (unchanged since), written in that schema's shape, plus one
   * number batch recorded the way the original number tool recorded it.
   */
  async function predecessor(label: string, tamper: string[] = []) {
    const db = await databaseAt(label, PRE_REMEDIATION);
    const raw = db.prisma;
    const [league] = await raw.$queryRaw<{ id: string; slug: string }[]>`
      SELECT id, slug FROM leagues WHERE slug = 'azhl'`;
    const [season] = await raw.$queryRaw<{ id: string; label: string }[]>`
      SELECT id, label FROM seasons WHERE label = '2026-27'`;
    const teams = await raw.$queryRaw<{ id: string; abbreviation: string }[]>`
      SELECT id, abbreviation FROM teams ORDER BY abbreviation`;
    const state: RosterDbState = {
      league: league!,
      season: season!,
      teams,
      players: [],
      memberships: [],
      operations: [],
      approved: null,
      actual: { seasonId: season!.id, entries: [] },
      previousManifest: null,
    };
    const plan = buildImportPlan(V1, EMPTY_RECONCILIATION(V1), state, { target: "original" });
    expect(plan.blockers).toEqual([]);
    for (const p of plan.createPlayers)
      await raw.$executeRaw`
        INSERT INTO players (id, "importKey", "fullName", shoots, "updatedAt")
        VALUES (${`orig-${p.importKey}`}, ${p.importKey}, ${p.fullName}, ${p.shoots}::"Handedness", now())`;
    for (const m of plan.createMemberships)
      await raw.$executeRaw`
        INSERT INTO roster_memberships (id, "playerId", "seasonId", "teamId", "jerseyNumber", "jerseyNumberStatus", position, line, "rosterStatus", "updatedAt")
        VALUES (${`origm-${m.importKey}`}, ${`orig-${m.importKey}`}, ${season!.id}, ${m.teamId}, ${m.jerseyNumber}::int,
                ${m.jerseyNumberStatus}::"JerseyNumberStatus", ${m.position}::"RosterPosition", ${m.line}::int, ${m.rosterStatus}::"RosterStatus", now())`;
    await raw.$executeRaw`
      INSERT INTO roster_operations (id, kind, "seasonId", version, "inputChecksum", "planChecksum", summary, "appliedAt")
      VALUES ('orig-import', 'MANIFEST_IMPORT', ${season!.id}, ${V1.version}, ${plan.manifestChecksum}, ${plan.planChecksum}, '{}'::jsonb, '2026-11-26T10:00:00Z')`;
    // A recorded number batch: azhl-p0003's provisional number confirmed by the league.
    const confirmed = plan.createMemberships.find((m) => m.importKey === "azhl-p0003")!;
    expect(confirmed.jerseyNumberStatus).toBe("PROVISIONAL");
    await raw.$executeRaw`UPDATE roster_memberships SET "jerseyNumberStatus" = 'CONFIRMED' WHERE id = 'origm-azhl-p0003'`;
    const summary = JSON.stringify([
      {
        importKey: "azhl-p0003",
        team: "QAR",
        from: { number: confirmed.jerseyNumber, status: "PROVISIONAL" },
        to: { number: confirmed.jerseyNumber, status: "CONFIRMED" },
        kind: "confirmed",
        reason: null,
      },
    ]);
    await raw.$executeRaw`
      INSERT INTO roster_operations (id, kind, "seasonId", version, "inputChecksum", "planChecksum", summary, "appliedAt")
      VALUES ('orig-numbers', 'JERSEY_UPDATE', ${season!.id}, '2026-27-numbers-001', 'n', 'n', ${summary}::jsonb, '2026-11-26T12:00:00Z')`;
    for (const sql of tamper) await raw.$executeRawUnsafe(sql);

    const ids = await raw.$queryRaw<{ id: string; importKey: string }[]>`
      SELECT id, "importKey" FROM players ORDER BY id`;
    const memberships = await raw.$queryRaw<unknown[]>`
      SELECT id, "playerId", "teamId", "jerseyNumber", "jerseyNumberStatus"::text, position::text, line, "rosterStatus"::text
      FROM roster_memberships ORDER BY id`;
    migrate(db.url); // every later migration, including the corrective ones
    await ensureTestTarget(db.prisma);
    return { db, ids, memberships, seasonId: season!.id };
  }
  const membershipRows = (db: TestDatabase) =>
    db.prisma.$queryRaw<unknown[]>`
      SELECT id, "playerId", "teamId", "jerseyNumber", "jerseyNumberStatus"::text, position::text, line, "rosterStatus"::text
      FROM roster_memberships ORDER BY id`;

  it("adopts the original import through a reviewed plan, then verifies and publishes it", async () => {
    const { db, ids, memberships, seasonId } = await predecessor("pred_adopt");
    try {
      const cli = (script: string, ...args: string[]) => runRosterCli(script, args, db.url);
      expect(ids).toHaveLength(50);

      // Blocked exactly as the re-audit found it.
      const blocked = cli("roster-import", "--target", TEST_TARGET, "--verify");
      expect(blocked.status).toBe(1);
      expect(blocked.stdout).toMatch(/predates recorded approved states/);
      expect(
        cli("roster-publication", "--target", TEST_TARGET, "publish", "--reason", "x").status,
      ).toBe(1);

      // Reviewed adoption: dry-run (explicit comparison), then apply exactly that plan.
      const dry = cli("roster-import", "--target", TEST_TARGET, "--adopt");
      expect(dry.status).toBe(0);
      expect(dry.stdout).toMatch(/AZHL roster adoption — READY/);
      expect(dry.stdout).toMatch(/recorded import: #1 2026-27-draft-v1/);
      expect(dry.stdout).toMatch(/recorded correction: #2 2026-27-numbers-001 \(1 number/);
      expect(dry.stdout).toMatch(/Facts not asserted by the manifest, adopted as they are \(\d+\)/);
      expect(dry.stdout).toMatch(/azhl-p0001: provisional #\d+/);
      const checksum = /PLAN CHECKSUM: (\S+)/.exec(dry.stdout)![1]!;
      expect(
        cli("roster-import", "--target", TEST_TARGET, "--adopt", "--apply", "--plan", checksum)
          .status,
      ).toBe(2); // a reason is required
      const applied = cli(
        "roster-import",
        "--target",
        TEST_TARGET,
        "--adopt",
        "--apply",
        "--plan",
        checksum,
        "--reason",
        "adopt the original AZHL-001 import after review",
      );
      expect(applied.status).toBe(0);
      expect(applied.stdout).toMatch(/Adopted 50 memberships/);

      const verified = cli("roster-import", "--target", TEST_TARGET, "--verify");
      expect(verified.status).toBe(0);
      expect(verified.stdout).toMatch(/OK — 50 memberships match the approved roster/);
      expect(
        cli("roster-publication", "--target", TEST_TARGET, "publish", "--reason", "adopted").status,
      ).toBe(0);

      // Nothing was re-created or rewritten; the history is intact and extended by one entry.
      expect(await db.prisma.$queryRaw`SELECT id, "importKey" FROM players ORDER BY id`).toEqual(
        ids,
      );
      expect(await membershipRows(db)).toEqual(memberships);
      const ops = await db.prisma.rosterOperation.findMany({ orderBy: { sequence: "asc" } });
      expect(ops.map((o) => [o.id, o.kind, o.sequence])).toEqual([
        ["orig-import", "MANIFEST_IMPORT", 1],
        ["orig-numbers", "JERSEY_UPDATE", 2],
        [ops[2]!.id, "ROSTER_ADOPTION", 3],
      ]);
      expect(await membershipOrkhans(db)).toEqual(["orig-azhl-p0015", "orig-azhl-p0023"]);

      // Repeating the adoption is a safe no-op.
      const again = cli("roster-import", "--target", TEST_TARGET, "--adopt");
      expect(again.status).toBe(0);
      expect(again.stdout).toMatch(/nothing to adopt/);
      const repeat = await applyRosterAdoption(db.prisma, V1, {
        ...T,
        planChecksum: checksum,
        reason: "again",
      });
      expect(repeat.adopted).toBe(false);
      expect(await db.prisma.rosterOperation.count()).toBe(3);

      // Normal operation resumes on the adopted state: re-importing v1 is a no-op, a successor
      // merges against the adopted manifest, and number batches work.
      expect((await planRosterImport(db.prisma, V1, NO_RECON, T)).status).toBe("ALREADY_APPLIED");
      const v2 = successor(V1, "2026-27-draft-v2");
      const v2Plan = await planRosterImport(db.prisma, v2, EMPTY_RECONCILIATION(v2), T);
      expect(v2Plan.blockers).toEqual([]);
      expect(v2Plan.updateMemberships).toEqual([]);
      const batch = numbersBatch("2026-27-numbers-002", [{ importKey: "azhl-p0015", number: 7 }]);
      expect((await planJerseyUpdate(db.prisma, batch, T)).blockers).toEqual([]);
      expect((await verifyApprovedState(db.prisma, seasonId)).violations).toEqual([]);
    } finally {
      await db.drop();
    }
  });

  it("lists an unexpected roster modification explicitly and refuses to adopt it", async () => {
    const { db, seasonId } = await predecessor("pred_tampered", [
      `UPDATE players SET "fullName" = 'Edited By Hand' WHERE "importKey" = 'azhl-p0004'`,
      `UPDATE roster_memberships SET position = 'LD' WHERE id = 'origm-azhl-p0024'`,
    ]);
    try {
      const plan = await planRosterAdoption(db.prisma, V1, T);
      expect(plan.status).toBe("BLOCKED");
      expect(plan.discrepancies).toEqual([
        "azhl-p0004: fullName is Edited By Hand, 2026-27-draft-v1 says Dmitry Kislov",
        "azhl-p0024: position is LD, 2026-27-draft-v1 says D",
      ]);
      const cli = runRosterCli("roster-import", ["--target", TEST_TARGET, "--adopt"], db.url);
      expect(cli.status).toBe(1);
      expect(cli.stdout).toMatch(/DISCREPANCIES \(2\)/);
      const before = await rosterSnapshot(db.prisma);
      await expect(
        applyRosterAdoption(db.prisma, V1, { ...T, planChecksum: plan.planChecksum, reason: "x" }),
      ).rejects.toThrow(/azhl-p0004: fullName/);
      expect(await rosterSnapshot(db.prisma)).toEqual(before);
      expect((await verifyApprovedState(db.prisma, seasonId)).violations.join()).toMatch(
        /predates recorded approved states/,
      );
    } finally {
      await db.drop();
    }
  });

  it("refuses to adopt when the recorded import isn't the authoritative manifest", async () => {
    const { db } = await predecessor("pred_checksum", [
      `UPDATE roster_operations SET "inputChecksum" = 'not-the-manifest' WHERE id = 'orig-import'`,
    ]);
    try {
      const plan = await planRosterAdoption(db.prisma, V1, T);
      expect(plan.status).toBe("BLOCKED");
      expect(plan.blockers.join()).toMatch(/different 2026-27-draft-v1 content/);
    } finally {
      await db.drop();
    }
  });

  async function membershipOrkhans(db: TestDatabase) {
    return (
      await db.prisma.player.findMany({
        where: { fullName: "Orkhan Kazimov" },
        orderBy: { id: "asc" },
      })
    ).map((p) => p.id);
  }
});

// ---------------------------------------------------------------------------------------------
// R1 re-audit P2 #5 — invalid biography dates stored before the write-time rules
// ---------------------------------------------------------------------------------------------
describe.skipIf(!hasTestDatabase)("upgrade validation of stored birth dates (AZHL-001-12)", () => {
  const SENTINEL_FUTURE = "2099-06-01";
  const birthRows = (db: TestDatabase) =>
    db.prisma.$queryRaw<{ id: string; birthDate: string | null; birthYear: number | null }[]>`
      SELECT id, "birthDate"::text AS "birthDate", "birthYear" FROM players ORDER BY id`;
  const r2Applied = async (db: TestDatabase) =>
    (
      await db.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM _prisma_migrations
        WHERE migration_name = ${R2_MIGRATION} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`
    )[0]!.n === 1;

  it("keeps legitimate predecessor dates and applies cleanly", async () => {
    const db = await databaseAt("birth_valid", PRE_REMEDIATION);
    try {
      await db.prisma.$executeRawUnsafe(
        `INSERT INTO players (id, "fullName", "birthDate", "birthYear", "updatedAt") VALUES ('p-valid', 'Valid', '1990-05-05', 1990, now()), ('p-year', 'Year Only', NULL, 1988, now())`,
      );
      migrate(db.url);
      expect(await r2Applied(db)).toBe(true);
      expect(await birthRows(db)).toEqual([
        { id: "p-valid", birthDate: "1990-05-05", birthYear: 1990 },
        { id: "p-year", birthDate: null, birthYear: 1988 },
      ]);
    } finally {
      await db.drop();
    }
  });

  it("stops on stored future dates, names ids only, invents and erases nothing", async () => {
    const db = await databaseAt("birth_invalid", PRE_REMEDIATION);
    try {
      await db.prisma.$executeRawUnsafe(
        `INSERT INTO players (id, "fullName", "birthDate", "birthYear", "updatedAt") VALUES
           ('p-future-date', 'Future Date', '${SENTINEL_FUTURE}', NULL, now()),
           ('p-future-year', 'Future Year', NULL, 2098, now()),
           ('p-valid', 'Valid', '1990-05-05', 1990, now())`,
      );
      const result = runPrisma(["migrate", "deploy"], db.url);
      expect(result.status).not.toBe(0);
      const output = result.stdout + result.stderr;
      expect(output).toMatch(/2 player\(s\) hold a birth date or birth year in the future/);
      expect(output).toMatch(/p-future-date, p-future-year/);
      expect(output).not.toContain(SENTINEL_FUTURE);
      expect(output).not.toContain("2098");
      expect(await r2Applied(db)).toBe(false);
      // Nothing replaced or erased by the migration.
      expect(await birthRows(db)).toEqual([
        { id: "p-future-date", birthDate: SENTINEL_FUTURE, birthYear: null },
        { id: "p-future-year", birthDate: null, birthYear: 2098 },
        { id: "p-valid", birthDate: "1990-05-05", birthYear: 1990 },
      ]);

      // Documented resolution (runbook §3): the data owner corrects the rows explicitly, the
      // failed migration is marked rolled back, and the deploy is repeated.
      await db.prisma.$executeRawUnsafe(
        `UPDATE players SET "birthDate" = NULL WHERE id = 'p-future-date'`,
      );
      await db.prisma.$executeRawUnsafe(
        `UPDATE players SET "birthYear" = NULL WHERE id = 'p-future-year'`,
      );
      expect(runPrisma(["migrate", "resolve", "--rolled-back", R2_MIGRATION], db.url).status).toBe(
        0,
      );
      migrate(db.url);
      expect(await r2Applied(db)).toBe(true);
    } finally {
      await db.drop();
    }
  });

  it("also validates databases that already have the hardening migration", async () => {
    const db = await databaseAt("birth_hardened", HARDENING);
    try {
      // Write-time rule bypassed the way a pre-rule write would have been: trigger disabled.
      await db.prisma.$transaction([
        db.prisma.$executeRawUnsafe(
          `ALTER TABLE players DISABLE TRIGGER players_biography_guard_trg`,
        ),
        db.prisma.$executeRawUnsafe(
          `INSERT INTO players (id, "fullName", "birthDate", "updatedAt") VALUES ('p-old', 'Old', '${SENTINEL_FUTURE}', now())`,
        ),
        db.prisma.$executeRawUnsafe(
          `ALTER TABLE players ENABLE TRIGGER players_biography_guard_trg`,
        ),
      ]);
      const result = runPrisma(["migrate", "deploy"], db.url);
      expect(result.status).not.toBe(0);
      expect(result.stdout + result.stderr).toMatch(/player ids: p-old/);
      expect(result.stdout + result.stderr).not.toContain(SENTINEL_FUTURE);
    } finally {
      await db.drop();
    }
  });
});
