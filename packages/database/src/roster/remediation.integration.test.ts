/**
 * AZHL-001-R1 regressions — each block reproduces an independent-audit failure mechanism
 * against real PostgreSQL and asserts the remediated behaviour. Interleavings between
 * connections are coordinated by observing lock waits (pg_stat_activity), never by sleeps.
 */
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyRosterImport, planRosterImport } from "./apply";
import { applyJerseyUpdate, planJerseyUpdate, type JerseyUpdateBatch } from "./jersey-update";
import {
  applyPrivateMetadata,
  parsePrivateMetadata,
  planPrivateMetadata,
} from "./private-metadata";
import { setPublicationState } from "./publication";
import { applyRecovery, detachIdentity, planIdentityDetach, planRecovery } from "./recovery";
import { setDeploymentTarget } from "./target";
import {
  TEST_TARGET,
  V1,
  cloneTestDatabase,
  createTestDatabase,
  ensureTestTarget,
  gate,
  hasTestDatabase,
  importReviewed,
  resetRoster,
  rosterSnapshot,
  unrelatedDataSnapshot,
  waitForLockWait,
  type TestDatabase,
  recordLegacyResult,
} from "./test-support";
import {
  EMPTY_RECONCILIATION,
  PrerequisiteError,
  RosterPlanBlockedError,
  StalePlanError,
  type ManifestPlayer,
  type ReconciliationFile,
  type RosterManifest,
} from "./index";
import { verifyApprovedState } from "./verify";

const T = { target: TEST_TARGET };
const NO_RECON = EMPTY_RECONCILIATION(V1);

function successor(
  base: RosterManifest,
  version: string,
  change: (p: ManifestPlayer) => ManifestPlayer = (p) => p,
): RosterManifest {
  return {
    ...base,
    version,
    previousVersion: base.version,
    players: base.players.map((p) => change({ ...p })),
  };
}

const numbersBatch = (version: string, updates: JerseyUpdateBatch["updates"]) => ({
  version,
  league: "azhl",
  season: "2026-27",
  updates,
});

describe.skipIf(!hasTestDatabase)("AZHL-001-R1 remediation (PostgreSQL)", () => {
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
  const confirmNumbers = async (version: string, updates: JerseyUpdateBatch["updates"]) => {
    const batch = numbersBatch(version, updates);
    const plan = await planJerseyUpdate(prisma(), batch, T);
    expect(plan.blockers).toEqual([]);
    return applyJerseyUpdate(prisma(), batch, { ...T, planChecksum: plan.planChecksum });
  };
  const importWith = async (manifest: RosterManifest, recon: ReconciliationFile) => {
    const plan = await planRosterImport(prisma(), manifest, recon, T);
    expect(plan.blockers).toEqual([]);
    return applyRosterImport(prisma(), manifest, recon, { ...T, planChecksum: plan.planChecksum });
  };
  const recover = async (
    sequence: number,
    testHooks?: { failAfterStep?: "players" | "memberships" },
  ) => {
    const plan = await planRecovery(prisma(), { operation: String(sequence), target: TEST_TARGET });
    expect(plan.blockers).toEqual([]);
    return applyRecovery(prisma(), {
      operation: String(sequence),
      target: TEST_TARGET,
      planChecksum: plan.planChecksum,
      reason: "test recovery",
      ...(testHooks ? { testHooks } : {}),
    });
  };
  const latestOp = () =>
    prisma().rosterOperation.findFirstOrThrow({ orderBy: { sequence: "desc" } });

  beforeAll(async () => {
    db = await createTestDatabase("remediation");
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
  describe("AZHL-001-01 roster-only recovery", () => {
    it("reverts a failed publication while preserving later game and news writes", async () => {
      await importReviewed(prisma());
      const imported = await latestOp();
      const playerIdsBefore = (await prisma().player.findMany({ orderBy: { id: "asc" } })).map(
        (p) => p.id,
      );
      // League activity committed after the import.
      const game = await prisma().game.findUniqueOrThrow({
        where: { fixtureKey: "2026-27:REGULAR_SEASON:2026-12-01:QAR-ULD" },
      });
      await recordLegacyResult(prisma(), game.id, {
        status: "FINAL",
        homeScore: 5,
        awayScore: 3,
        decidedBy: "REGULATION",
      });
      await prisma().newsArticle.create({
        data: { slug: "after-import", title: "After", excerpt: "E", body: "B" },
      });
      const leagueAfterImport = await unrelatedDataSnapshot(prisma());

      // Publication fails verification → maintenance stays on → guarded roster-only recovery.
      const result = await recover(imported.sequence);
      expect(result.status).toBe("READY");

      expect(await unrelatedDataSnapshot(prisma())).toEqual(leagueAfterImport);
      expect(await prisma().rosterMembership.count()).toBe(0);
      // Identities are never deleted: all 50 remain, keyed, with unchanged ids.
      expect((await prisma().player.findMany({ orderBy: { id: "asc" } })).map((p) => p.id)).toEqual(
        playerIdsBefore,
      );
      const reverted = await prisma().rosterOperation.findUniqueOrThrow({
        where: { id: imported.id },
      });
      expect(reverted.revertedByOperationId).toBe(result.recoveryOperationId);
      expect((await verifyApprovedState(prisma(), seasonId)).violations).toEqual([]);

      // The corrected re-apply is attempt 2 and reuses the retained identities (same URLs).
      const again = await importReviewed(prisma());
      expect(again.plan.attempt).toBe(2);
      expect(again.plan.createPlayers).toHaveLength(0);
      expect(await prisma().rosterMembership.count()).toBe(50);
      expect((await prisma().player.findMany({ orderBy: { id: "asc" } })).map((p) => p.id)).toEqual(
        playerIdsBefore,
      );
      expect(await unrelatedDataSnapshot(prisma())).toEqual(leagueAfterImport);
    });

    it("refuses to overwrite a later roster operation and requires reverting it first", async () => {
      await importReviewed(prisma());
      const imported = await latestOp();
      await confirmNumbers("2026-27-numbers-001", [{ importKey: "azhl-p0015", number: 17 }]);
      const numbers = await latestOp();

      const blocked = await planRecovery(prisma(), {
        operation: String(imported.sequence),
        target: TEST_TARGET,
      });
      expect(blocked.status).toBe("BLOCKED");
      expect(blocked.blockers.join()).toMatch(/was applied after .* would overwrite it/);
      const before = await rosterSnapshot(prisma());
      await expect(
        applyRecovery(prisma(), {
          operation: String(imported.sequence),
          target: TEST_TARGET,
          planChecksum: blocked.planChecksum,
          reason: "x",
        }),
      ).rejects.toThrow(RosterPlanBlockedError);
      expect(await rosterSnapshot(prisma())).toEqual(before);

      await recover(numbers.sequence);
      expect(await membershipOf("azhl-p0015")).toMatchObject({ jerseyNumber: 7 });
      expect(
        (await planRecovery(prisma(), { operation: String(imported.sequence), ...T })).status,
      ).toBe("READY");
    });

    it("refuses when an affected row changed out of band after the operation", async () => {
      await importReviewed(prisma());
      const imported = await latestOp();
      await prisma().$executeRawUnsafe(
        `UPDATE players SET "fullName" = 'Edited Directly' WHERE "importKey" = 'azhl-p0003'`,
      );
      const plan = await planRecovery(prisma(), { operation: String(imported.sequence), ...T });
      expect(plan.status).toBe("BLOCKED");
      expect(plan.blockers.join()).toMatch(/changed after operation .*fullName.*forward repair/);
    });

    it("reverses an incorrect legacy identity reconciliation through an audited repair", async () => {
      const real = await prisma().player.create({ data: { fullName: "Ismail Iusifli" } });
      const demo = await prisma().player.create({ data: { fullName: "Elvin Zamanov" } });
      // Wrong: the demo row is linked to Ismail Yusifli's key and the real row is archived.
      const wrong: ReconciliationFile = {
        datasetVersion: V1.version,
        season: V1.season,
        link: [{ playerId: demo.id, importKey: "azhl-p0005", evidence: "mistake" }],
        archive: [{ playerId: real.id, reason: "mistake" }],
      };
      await importWith(V1, wrong);
      const imported = await latestOp();
      expect(await prisma().player.findUniqueOrThrow({ where: { id: demo.id } })).toMatchObject({
        importKey: "azhl-p0005",
      });
      // The key is immutable to ordinary writes…
      await expect(
        prisma().player.update({ where: { id: demo.id }, data: { importKey: null } }),
      ).rejects.toThrow(/importKey is immutable/);

      await recover(imported.sequence);
      expect(await prisma().player.findUniqueOrThrow({ where: { id: demo.id } })).toMatchObject({
        importKey: null,
        fullName: "Elvin Zamanov",
        status: "ACTIVE",
      });
      expect(await prisma().player.findUniqueOrThrow({ where: { id: real.id } })).toMatchObject({
        status: "ACTIVE",
        archivedAt: null,
      });
      const repairs = await prisma().playerIdentityRepair.findMany();
      expect(repairs).toEqual([
        expect.objectContaining({
          playerId: demo.id,
          fromImportKey: "azhl-p0005",
          toImportKey: null,
        }),
      ]);
      // …and the audit row is append-only.
      await expect(
        prisma().$executeRawUnsafe(`DELETE FROM player_identity_repairs`),
      ).rejects.toThrow(/append-only/);

      // Corrected reconciliation: the real row keeps its id and becomes azhl-p0005.
      await importWith(V1, {
        ...wrong,
        link: [
          { playerId: real.id, importKey: "azhl-p0005", evidence: "same person, old spelling" },
        ],
        archive: [{ playerId: demo.id, reason: "generated demo row" }],
      });
      expect(await membershipOf("azhl-p0005")).toMatchObject({
        playerId: real.id,
        jerseyNumber: 8,
        player: { fullName: "Ismail Yusifli" },
      });
    });

    it("detaches a wrongly created key only from an identity without roster history", async () => {
      const stray = await prisma().player.create({
        data: { importKey: "azhl-p0777", fullName: "Stray" },
      });
      const plan = await planIdentityDetach(prisma(), { playerId: stray.id, seasonId, ...T });
      expect(plan.status).toBe("READY");
      await detachIdentity(prisma(), {
        playerId: stray.id,
        seasonId,
        ...T,
        planChecksum: plan.planChecksum,
        reason: "key belongs to another identity",
      });
      expect(await prisma().player.findUniqueOrThrow({ where: { id: stray.id } })).toMatchObject({
        importKey: null,
        fullName: "Stray",
      });
      await importReviewed(prisma(), V1, {
        ...NO_RECON,
        archive: [{ playerId: stray.id, reason: "demo" }],
      });
      const keyed = await membershipOf("azhl-p0001");
      const blocked = await planIdentityDetach(prisma(), {
        playerId: keyed.playerId,
        seasonId,
        ...T,
      });
      expect(blocked.blockers.join()).toMatch(/roster membership/);
    });

    it("a key change needs a repair row from the same transaction", async () => {
      const p = await prisma().player.create({
        data: { importKey: "azhl-p0778", fullName: "Keyed" },
      });
      // Since AZHL-001-R2 a repair row not tied to a reviewed operation is refused outright.
      await expect(prisma().$executeRaw`
        INSERT INTO player_identity_repairs (id, "playerId", "fromImportKey", "toImportKey", reason, "transactionId")
        VALUES ('r-other-tx', ${p.id}, 'azhl-p0778', NULL, 'other transaction', txid_current())`).rejects.toThrow(
        /must name the reviewed roster operation/,
      );
      await expect(
        prisma().player.update({ where: { id: p.id }, data: { importKey: null } }),
      ).rejects.toThrow(/importKey is immutable/);
    });

    it("rolls a failed recovery back completely", async () => {
      await importReviewed(prisma());
      const imported = await latestOp();
      const before = await rosterSnapshot(prisma());
      for (const step of ["players", "memberships"] as const)
        await expect(recover(imported.sequence, { failAfterStep: step })).rejects.toThrow(
          /Injected failure/,
        );
      expect(await rosterSnapshot(prisma())).toEqual(before);
      expect(await prisma().playerIdentityRepair.count()).toBe(0);
    });

    it("runs only while the season is in maintenance", async () => {
      await importReviewed(prisma());
      const imported = await latestOp();
      await setPublicationState(prisma(), { seasonId, ...T, state: "PUBLISHED", reason: "test" });
      await expect(recover(imported.sequence)).rejects.toThrow(/PUBLISHED/);
      await setPublicationState(prisma(), { seasonId, ...T, state: "MAINTENANCE", reason: "test" });
    });

    it("keeps the operation log append-only", async () => {
      await importReviewed(prisma());
      await expect(prisma().$executeRawUnsafe(`DELETE FROM roster_operations`)).rejects.toThrow(
        /append-only/,
      );
      await expect(
        prisma().$executeRawUnsafe(`UPDATE roster_operations SET summary = '{}'::jsonb`),
      ).rejects.toThrow(/append-only/);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe("AZHL-001-04 permanent identities", () => {
    const tempTeam = () =>
      prisma().team.create({
        data: {
          name: `Temp ${Date.now()}`,
          city: "Baku",
          slug: `temp-${Date.now()}`,
          abbreviation: `T${Date.now() % 100000}`,
          colorPrimary: "#000",
          colorSecondary: "#fff",
          colorAccent: "#f00",
        },
      });

    it("deleting an unused legacy team keeps a keyed identity without memberships", async () => {
      const team = await tempTeam();
      const player = await prisma().player.create({
        data: {
          importKey: "azhl-p0901",
          fullName: "Legacy Linked",
          legacyTeamId: team.id,
          legacyJerseyNumber: 4,
          birthYear: 1995,
        },
      });
      await prisma().$executeRawUnsafe(`DELETE FROM teams WHERE id = '${team.id}'`);
      expect(await prisma().player.findUniqueOrThrow({ where: { id: player.id } })).toMatchObject({
        id: player.id,
        importKey: "azhl-p0901",
        birthYear: 1995,
        legacyTeamId: null,
      });
    });

    it("roster history blocks deleting its team or season; identities are never deleted", async () => {
      const team = await tempTeam();
      const retired = await prisma().player.create({
        data: { importKey: "azhl-p0902", fullName: "Retired Player" },
      });
      await prisma().rosterMembership.create({
        data: { playerId: retired.id, seasonId: season2Id, teamId: team.id },
      });
      await expect(
        prisma().$executeRawUnsafe(`DELETE FROM teams WHERE id = '${team.id}'`),
      ).rejects.toThrow(/foreign key/i);
      await expect(
        prisma().$executeRawUnsafe(`DELETE FROM seasons WHERE id = '${season2Id}'`),
      ).rejects.toThrow(/foreign key/i);
      await expect(
        prisma().$executeRawUnsafe(`DELETE FROM players WHERE id = '${retired.id}'`),
      ).rejects.toThrow(/permanent identity and is never deleted/);
      const unkeyed = await prisma().player.create({ data: { fullName: "No History" } });
      await expect(prisma().player.delete({ where: { id: unkeyed.id } })).rejects.toThrow(
        /never deleted/,
      );
    });

    it("ordinary application mutation privileges cannot delete or truncate identities", async () => {
      const role = `azhl_it_app_${process.pid}`;
      const p = await prisma().player.create({
        data: { importKey: "azhl-p0903", fullName: "Kept" },
      });
      await prisma().$executeRawUnsafe(`CREATE ROLE "${role}" NOLOGIN`);
      try {
        await prisma().$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO "${role}"`);
        await prisma().$executeRawUnsafe(
          `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${role}"`,
        );
        for (const statement of [
          `DELETE FROM players WHERE id = '${p.id}'`,
          `TRUNCATE players CASCADE`,
        ]) {
          await expect(
            prisma().$transaction(async (tx) => {
              await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`);
              await tx.$executeRawUnsafe(statement);
            }),
          ).rejects.toThrow(/never deleted|permission denied/);
        }
      } finally {
        await prisma().$executeRawUnsafe(`DROP OWNED BY "${role}"`);
        await prisma().$executeRawUnsafe(`DROP ROLE "${role}"`);
      }
      expect(await prisma().player.findUniqueOrThrow({ where: { id: p.id } })).toMatchObject({
        importKey: "azhl-p0903",
      });
    });
  });

  // -------------------------------------------------------------------------------------------
  describe("AZHL-001-06 archive safety at the database boundary", () => {
    const archiveOnly = (playerId: string): ReconciliationFile => ({
      ...NO_RECON,
      archive: [{ playerId, reason: "verified demo record" }],
    });

    it("the audit interleaving: a historical membership committed while archival waits fails the archive", async () => {
      const legacy = await prisma().player.create({ data: { fullName: "Elvin Zamanov" } });
      const qar = await prisma().team.findUniqueOrThrow({ where: { abbreviation: "QAR" } });
      const recon = archiveOnly(legacy.id);
      const plan = await planRosterImport(prisma(), V1, recon, T);
      expect(plan.status).toBe("READY");

      const locked = gate();
      const release = gate();
      const writer = other.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM players WHERE id = ${legacy.id} FOR UPDATE`;
          locked.open();
          await release.wait;
          await tx.rosterMembership.create({
            data: { playerId: legacy.id, seasonId: season2Id, teamId: qar.id },
          });
        },
        { timeout: 60_000 },
      );
      await locked.wait;
      const applying = applyRosterImport(prisma(), V1, recon, {
        ...T,
        planChecksum: plan.planChecksum,
      }).then(
        () => null,
        (error: unknown) => error,
      );
      await waitForLockWait(other, '%UPDATE%"players"%');
      release.open();
      await writer; // the historical membership commits

      const error = await applying;
      expect(String(error)).toMatch(/has roster memberships and cannot be archived/);
      expect(await prisma().player.findUniqueOrThrow({ where: { id: legacy.id } })).toMatchObject({
        status: "ACTIVE",
      });
      expect(await prisma().rosterMembership.count({ where: { seasonId } })).toBe(0);
      expect(await prisma().rosterOperation.count()).toBe(0);
    });

    it("reverse order: a membership writer waiting on an uncommitted archive is rejected", async () => {
      const legacy = await prisma().player.create({ data: { fullName: "Elvin Zamanov" } });
      const qar = await prisma().team.findUniqueOrThrow({ where: { abbreviation: "QAR" } });
      const recon = archiveOnly(legacy.id);
      const plan = await planRosterImport(prisma(), V1, recon, T);
      const archived = gate();
      const proceed = gate();
      const applying = applyRosterImport(prisma(), V1, recon, {
        ...T,
        planChecksum: plan.planChecksum,
        testHooks: {
          afterArchive: async () => {
            archived.open();
            await proceed.wait;
          },
        },
      });
      await archived.wait;
      const inserting = other.rosterMembership
        .create({ data: { playerId: legacy.id, seasonId: season2Id, teamId: qar.id } })
        .then(
          () => null,
          (error: unknown) => error,
        );
      await waitForLockWait(prisma(), '%INSERT%"roster_memberships"%');
      proceed.open();
      expect((await applying).applied).toBe(true);
      expect(String(await inserting)).toMatch(/is archived and cannot hold a roster membership/);
      expect(await prisma().rosterMembership.count({ where: { playerId: legacy.id } })).toBe(0);
    });

    it("independent direct writes can't attach memberships to archived players or archive members", async () => {
      await importReviewed(prisma());
      const member = await membershipOf("azhl-p0001");
      const demo = await prisma().player.create({
        data: {
          fullName: "Demo",
          status: "ARCHIVED",
          archivedAt: new Date(),
          archiveReason: "demo",
        },
      });
      await expect(
        prisma().$executeRawUnsafe(
          `INSERT INTO roster_memberships (id, "playerId", "seasonId", "teamId", "updatedAt") VALUES ('m-x', '${demo.id}', '${season2Id}', '${member.teamId}', now())`,
        ),
      ).rejects.toThrow(/is archived and cannot hold/);
      await expect(
        prisma().$executeRawUnsafe(
          `UPDATE roster_memberships SET "playerId" = '${demo.id}' WHERE id = '${member.id}'`,
        ),
      ).rejects.toThrow(/is archived and cannot hold/);
      await expect(
        prisma().$executeRawUnsafe(
          `UPDATE players SET status = 'ARCHIVED', "archivedAt" = now() WHERE id = '${member.playerId}'`,
        ),
      ).rejects.toThrow(/cannot be archived/);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe("AZHL-001-07 reviewed apply bound to a deployment target", () => {
    it("refuses a database without a target identity, or with a different one", async () => {
      const bare = await createTestDatabase("no_target");
      try {
        await expect(planRosterImport(bare.prisma, V1, NO_RECON, T)).rejects.toThrow(
          /no deployment-target identity/,
        );
        await setDeploymentTarget(bare.prisma, "azhl-elsewhere", null);
        await expect(planRosterImport(bare.prisma, V1, NO_RECON, T)).rejects.toThrow(
          PrerequisiteError,
        );
        await expect(setDeploymentTarget(bare.prisma, "azhl-other", null)).rejects.toThrow(
          /current deployment target is "azhl-elsewhere"/,
        );
        expect(await bare.prisma.player.count()).toBe(0);
      } finally {
        await bare.drop();
      }
    });

    it("a plan reviewed for one deployment can't be applied to a clone configured as another", async () => {
      const source = await createTestDatabase("target_src");
      let clone: TestDatabase | undefined;
      try {
        await setDeploymentTarget(source.prisma, "azhl-production-it", null);
        const plan = await planRosterImport(source.prisma, V1, NO_RECON, {
          target: "azhl-production-it",
        });
        clone = await cloneTestDatabase(source, "clone");
        await setDeploymentTarget(clone.prisma, "azhl-staging-it", "azhl-production-it");
        const before = await rosterSnapshot(clone.prisma);
        await expect(
          applyRosterImport(clone.prisma, V1, NO_RECON, {
            target: "azhl-production-it",
            planChecksum: plan.planChecksum,
          }),
        ).rejects.toThrow(/identifies as deployment target "azhl-staging-it"/);
        await expect(
          applyRosterImport(clone.prisma, V1, NO_RECON, {
            target: "azhl-staging-it",
            planChecksum: plan.planChecksum,
          }),
        ).rejects.toThrow(StalePlanError);
        expect(await rosterSnapshot(clone.prisma)).toEqual(before);
        // The intended target still accepts its reviewed plan.
        const applied = await applyRosterImport(source.prisma, V1, NO_RECON, {
          target: "azhl-production-it",
          planChecksum: plan.planChecksum,
        });
        expect(applied.applied).toBe(true);
      } finally {
        await clone?.drop();
        await source.drop();
      }
    });
  });

  // -------------------------------------------------------------------------------------------
  describe("AZHL-001-08 approved corrections survive successor manifests", () => {
    it("a copied successor keeps a later confirmed number; verification follows approved state", async () => {
      await importReviewed(prisma());
      await confirmNumbers("2026-27-numbers-001", [{ importKey: "azhl-p0015", number: 17 }]);
      expect(await verifyApprovedState(prisma(), seasonId)).toMatchObject({
        violations: [],
        corrections: [expect.objectContaining({ kind: "JERSEY_UPDATE" })],
      });

      const v2 = successor(V1, "2026-27-draft-v2");
      const plan = await planRosterImport(prisma(), v2, EMPTY_RECONCILIATION(v2), T);
      expect(plan.status).toBe("READY");
      expect(plan.updateMemberships).toEqual([]);
      expect(plan.updatePlayers).toEqual([]);
      await applyRosterImport(prisma(), v2, EMPTY_RECONCILIATION(v2), {
        ...T,
        planChecksum: plan.planChecksum,
      });
      expect(await membershipOf("azhl-p0015")).toMatchObject({
        jerseyNumber: 17,
        jerseyNumberStatus: "CONFIRMED",
        position: "RW",
      });
      expect(await membershipOf("azhl-p0023")).toMatchObject({ jerseyNumber: 20, position: "G" });
      const orkhans = await prisma().player.findMany({ where: { fullName: "Orkhan Kazimov" } });
      expect(orkhans).toHaveLength(2);
      expect((await verifyApprovedState(prisma(), seasonId)).violations).toEqual([]);

      // An explicit change in a later version is applied…
      const v3 = successor(v2, "2026-27-draft-v3", (p) =>
        p.importKey === "azhl-p0015" ? { ...p, jersey: { number: 11, status: "CONFIRMED" } } : p,
      );
      await importWith(v3, EMPTY_RECONCILIATION(v3));
      expect(await membershipOf("azhl-p0015")).toMatchObject({ jerseyNumber: 11 });

      // …but not when it contradicts a correction made after its previous version.
      await confirmNumbers("2026-27-numbers-002", [{ importKey: "azhl-p0015", number: 18 }]);
      const v4 = successor(v3, "2026-27-draft-v4", (p) =>
        p.importKey === "azhl-p0015" ? { ...p, jersey: { number: 12, status: "CONFIRMED" } } : p,
      );
      const conflicting = await planRosterImport(prisma(), v4, EMPTY_RECONCILIATION(v4), T);
      expect(conflicting.status).toBe("BLOCKED");
      expect(conflicting.blockers.join()).toMatch(/correction conflict: azhl-p0015 jersey/);
      expect(await membershipOf("azhl-p0015")).toMatchObject({ jerseyNumber: 18 });
    });

    it.each([
      [
        "name",
        `UPDATE players SET "fullName" = 'Orkhan Kazimovv' WHERE "importKey" = 'azhl-p0015'`,
        /azhl-p0015: fullName/,
      ],
      [
        "handedness",
        `UPDATE players SET shoots = 'R' WHERE "importKey" = 'azhl-p0015'`,
        /azhl-p0015: shoots/,
      ],
      [
        "position",
        `UPDATE roster_memberships SET position = 'LW' WHERE "playerId" = (SELECT id FROM players WHERE "importKey" = 'azhl-p0025')`,
        /azhl-p0025: position/,
      ],
      [
        "team",
        `UPDATE roster_memberships SET "teamId" = (SELECT id FROM teams WHERE abbreviation = 'BUT'), "jerseyNumber" = NULL, "jerseyNumberStatus" = NULL WHERE "playerId" = (SELECT id FROM players WHERE "importKey" = 'azhl-p0024')`,
        /azhl-p0024: team is BUT, approved ULD/,
      ],
      [
        "membership removal",
        `DELETE FROM roster_memberships WHERE "playerId" = (SELECT id FROM players WHERE "importKey" = 'azhl-p0024')`,
        /azhl-p0024: approved membership is missing/,
      ],
    ])(
      "detects unapproved %s drift and blocks new operations on it",
      async (_label, sql, pattern) => {
        await importReviewed(prisma());
        await prisma().$executeRawUnsafe(sql);
        const result = await verifyApprovedState(prisma(), seasonId);
        expect(result.violations.join("\n")).toMatch(pattern);
        const v2 = successor(V1, "2026-27-draft-v2");
        const plan = await planRosterImport(prisma(), v2, EMPTY_RECONCILIATION(v2), T);
        expect(plan.blockers.join("\n")).toMatch(/unexplained drift/);
        await expect(
          setPublicationState(prisma(), { seasonId, ...T, state: "PUBLISHED", reason: "test" }),
        ).rejects.toThrow(RosterPlanBlockedError);
      },
    );
  });

  // -------------------------------------------------------------------------------------------
  describe("AZHL-001-09 metadata scope", () => {
    const metadata = (version: string, season: string, importKeys: string[]) =>
      parsePrivateMetadata({
        version,
        league: "azhl",
        season,
        players: importKeys.map((importKey) => ({ importKey, ageDisplayAuthorized: true })),
      });

    beforeEach(async () => importReviewed(prisma()));

    it("refuses a player who has no membership in the targeted season, writing nothing", async () => {
      const elsewhere = await prisma().player.create({
        data: { importKey: "azhl-p0950", fullName: "Other Season Only" },
      });
      const qar = await prisma().team.findUniqueOrThrow({ where: { abbreviation: "QAR" } });
      await prisma().rosterMembership.create({
        data: { playerId: elsewhere.id, seasonId: season2Id, teamId: qar.id },
      });
      const batch = metadata("2026-27-private-101", "2026-27", ["azhl-p0001", "azhl-p0950"]);
      const before = await rosterSnapshot(prisma());
      expect((await planPrivateMetadata(prisma(), batch, T)).blockers.join()).toMatch(
        /azhl-p0950: player has no membership in the season this batch targets/,
      );
      await expect(applyPrivateMetadata(prisma(), batch, T)).rejects.toThrow(
        RosterPlanBlockedError,
      );
      expect(await rosterSnapshot(prisma())).toEqual(before);
    });

    it("applies to the permanent identity of a player who plays in several seasons", async () => {
      const p1 = await membershipOf("azhl-p0001");
      await prisma().rosterMembership.create({
        data: { playerId: p1.playerId, seasonId: season2Id, teamId: p1.teamId },
      });
      await applyPrivateMetadata(
        prisma(),
        metadata("2025-26-private-001", "2025-26", ["azhl-p0001"]),
        T,
      );
      expect(await prisma().player.findUniqueOrThrow({ where: { id: p1.playerId } })).toMatchObject(
        {
          ageDisplayAuthorized: true,
        },
      );
    });

    it("re-checks scope under row locks: a membership removed concurrently blocks the batch", async () => {
      const target = await membershipOf("azhl-p0002");
      const deleted = gate();
      const finish = gate();
      const remover = other.$transaction(
        async (tx) => {
          await tx.rosterMembership.delete({ where: { id: target.id } });
          deleted.open();
          await finish.wait;
        },
        { timeout: 60_000 },
      );
      await deleted.wait;
      const batch = metadata("2026-27-private-102", "2026-27", ["azhl-p0002"]);
      const applying = applyPrivateMetadata(prisma(), batch, T).then(
        () => null,
        (error: unknown) => error,
      );
      await waitForLockWait(other, "%FOR SHARE%");
      finish.open();
      await remover;
      expect(await applying).toBeInstanceOf(RosterPlanBlockedError);
      expect(
        (await prisma().player.findUniqueOrThrow({ where: { id: target.playerId } }))
          .ageDisplayAuthorized,
      ).toBe(false);
    });

    it("serializes concurrent metadata batches for the same player", async () => {
      const results = await Promise.allSettled([
        applyPrivateMetadata(
          prisma(),
          metadata("2026-27-private-103", "2026-27", ["azhl-p0003"]),
          T,
        ),
        applyPrivateMetadata(other, metadata("2026-27-private-104", "2026-27", ["azhl-p0003"]), T),
      ]);
      expect(results.every((r) => r.status === "fulfilled")).toBe(true);
      expect(await prisma().rosterOperation.count({ where: { kind: "PRIVATE_METADATA" } })).toBe(2);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe("AZHL-001-10 every occupied jersey number is accounted for", () => {
    const bypassTriggers = async (sql: string) =>
      prisma().$transaction(async (tx) => {
        // Simulates a state only reachable around the database guards (pre-hardening data).
        await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
        await tx.$executeRawUnsafe(sql);
      });

    beforeEach(async () => importReviewed(prisma()));

    it("an archived holder keeps its number: confirming it is a conflict, not READY", async () => {
      await bypassTriggers(
        `UPDATE players SET status = 'ARCHIVED', "archivedAt" = now() WHERE "importKey" = 'azhl-p0024'`,
      );
      const plan = await planJerseyUpdate(
        prisma(),
        numbersBatch("2026-27-numbers-101", [{ importKey: "azhl-p0025", number: 13 }]),
        T,
      );
      expect(plan.status).toBe("BLOCKED");
      expect(plan.blockers.join()).toMatch(
        /ULD #13: confirmed for azhl-p0025 but still held by membership .*archived/,
      );
    });

    it("an unkeyed holder keeps its number", async () => {
      const uld = await prisma().team.findUniqueOrThrow({ where: { abbreviation: "ULD" } });
      const unkeyed = await prisma().player.create({ data: { fullName: "Unkeyed Holder" } });
      await prisma().rosterMembership.create({
        data: {
          playerId: unkeyed.id,
          seasonId,
          teamId: uld.id,
          jerseyNumber: 44,
          jerseyNumberStatus: "CONFIRMED",
        },
      });
      const plan = await planJerseyUpdate(
        prisma(),
        numbersBatch("2026-27-numbers-102", [{ importKey: "azhl-p0025", number: 44 }]),
        T,
      );
      expect(plan.blockers.join()).toMatch(
        /ULD #44: confirmed for azhl-p0025 but still held by membership .*unkeyed/,
      );
    });

    it("a holder appearing between review and apply is caught without a unique-index failure", async () => {
      const batch = numbersBatch("2026-27-numbers-103", [{ importKey: "azhl-p0025", number: 45 }]);
      const plan = await planJerseyUpdate(prisma(), batch, T);
      expect(plan.status).toBe("READY");
      const uld = await prisma().team.findUniqueOrThrow({ where: { abbreviation: "ULD" } });
      const late = await prisma().player.create({ data: { fullName: "Late Holder" } });
      await prisma().rosterMembership.create({
        data: {
          playerId: late.id,
          seasonId,
          teamId: uld.id,
          jerseyNumber: 45,
          jerseyNumberStatus: "PROVISIONAL",
        },
      });
      const before = await rosterSnapshot(prisma());
      await expect(
        applyJerseyUpdate(prisma(), batch, { ...T, planChecksum: plan.planChecksum }),
      ).rejects.toThrow(RosterPlanBlockedError);
      expect(await rosterSnapshot(prisma())).toEqual(before);
    });
  });

  // -------------------------------------------------------------------------------------------
  describe("AZHL-001-12 biography and portrait constraints (direct SQL)", () => {
    const insert = (columns: string, values: string) =>
      prisma().$executeRawUnsafe(
        `INSERT INTO players (id, "fullName", "updatedAt", ${columns}) VALUES ('p-${Math.random().toString(36).slice(2)}', 'X', now(), ${values})`,
      );

    it.each([
      [
        "a far-future date with no year",
        `"birthDate"`,
        `'2199-01-01'`,
        /cannot be in the future|players_birth_date_range_chk/,
      ],
      [
        "tomorrow with no year",
        `"birthDate"`,
        `((now() AT TIME ZONE 'Asia/Baku')::date + 1)`,
        /birthDate cannot be in the future/,
      ],
      ["an implausibly early date", `"birthDate"`, `'1899-12-31'`, /players_birth_date_range_chk/],
      [
        "next year as birth year",
        `"birthYear"`,
        `(EXTRACT(YEAR FROM now() AT TIME ZONE 'Asia/Baku')::int + 1)`,
        /birthYear cannot be in the future/,
      ],
    ])("rejects %s", async (_label, column, value, pattern) => {
      await expect(insert(column, value)).rejects.toThrow(pattern);
    });

    it("keeps the static date range as a CHECK even when triggers are bypassed", async () => {
      await expect(
        prisma().$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
          await tx.$executeRawUnsafe(
            `INSERT INTO players (id, "fullName", "updatedAt", "birthDate") VALUES ('p-range', 'X', now(), '2199-01-01')`,
          );
        }),
      ).rejects.toThrow(/players_birth_date_range_chk/);
    });

    it("accepts the boundary and today's league date", async () => {
      await expect(insert(`"birthDate"`, `'1900-01-01'`)).resolves.toBe(1);
      await expect(insert(`"birthDate"`, `((now() AT TIME ZONE 'Asia/Baku')::date)`)).resolves.toBe(
        1,
      );
    });

    it.each([
      "//evil.example/face.jpg",
      "https://evil.example/face.jpg",
      "/players/../secret",
      "/players/./a.webp",
      "/players\\\\a.webp",
      "/players//a.webp",
      "/.hidden",
      "players/a.webp",
      "/players/a.webp?x=1",
      "/",
    ])("rejects portrait path %s", async (portrait) => {
      await expect(insert(`"portraitUrl"`, `'${portrait}'`)).rejects.toThrow(
        /players_portrait_path_chk/,
      );
    });

    it("accepts a site-relative asset path", async () => {
      await expect(insert(`"portraitUrl"`, `'/players/azhl-p0001.webp'`)).resolves.toBe(1);
    });
  });
});

// ---------------------------------------------------------------------------------------------
describe.skipIf(!hasTestDatabase)("AZHL-001-14 integration database lifecycle", () => {
  it.each([
    ["migration", { schemaPath: "prisma/does-not-exist.prisma" }],
    ["seed", { seedScript: "prisma/does-not-exist.ts" }],
  ])("drops the generated database when %s fails", async (_label, options) => {
    const { listTestDatabases } = await import("./test-support");
    const before = await listTestDatabases();
    await expect(createTestDatabase(`fail_${_label}`, options)).rejects.toThrow();
    const after = await listTestDatabases();
    // (Other suites run in parallel, so only this label's databases are compared.)
    const mine = (names: string[]) => names.filter((n) => n.includes(`fail_${_label}`));
    expect(mine(after)).toEqual(mine(before));
    expect(mine(after)).toEqual([]);
  });

  it("refuses non-disposable servers and the application database", async () => {
    const { assertDisposableServer } = await import("./test-support");
    expect(() =>
      assertDisposableServer("postgresql://u@db.example.com:5432/postgres", undefined),
    ).toThrow(/loopback/);
    expect(() =>
      assertDisposableServer(
        "postgresql://u@localhost:5432/azhl",
        "postgresql://other@localhost:5432/azhl",
      ),
    ).toThrow(/must not be the application DATABASE_URL/);
    expect(() =>
      assertDisposableServer(
        "postgresql://u@localhost:5432/postgres",
        "postgresql://u@localhost:5432/azhl",
      ),
    ).not.toThrow();
  });
});
