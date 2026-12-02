import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  applyPrivateMetadata,
  isAdultOn,
  parsePrivateMetadata,
  planPrivateMetadata,
  type PrivateMetadataFile,
} from "./private-metadata";
import { RosterValidationError } from "./types";
import {
  TEST_TARGET,
  createTestDatabase,
  hasTestDatabase,
  importReviewed,
  type TestDatabase,
} from "./test-support";

// Synthetic values only — this suite never uses anyone's real measurements or birth date.
const TODAY = "2026-12-03";
const file = (players: unknown[], version = "2026-27-private-901", measurementSource?: string) =>
  parsePrivateMetadata(
    {
      version,
      league: "azhl",
      season: "2026-27",
      ...(measurementSource ? { measurementSource } : {}),
      players,
    },
    TODAY,
  );

describe("measurement metadata parsing (AZHL-003)", () => {
  const problems = (input: unknown[], source?: string) => {
    try {
      file(input, "2026-27-private-900", source);
      return "";
    } catch (error) {
      return error instanceof RosterValidationError ? error.problems.join() : String(error);
    }
  };

  it("validates ranges and requires a source", () => {
    expect(problems([{ importKey: "azhl-p0026", heightCm: 99 }], "s")).toMatch(
      /heightCm must be an integer 100-230/,
    );
    expect(problems([{ importKey: "azhl-p0026", weightKg: 201 }], "s")).toMatch(
      /weightKg must be an integer 30-200/,
    );
    expect(problems([{ importKey: "azhl-p0026", heightCm: 180.5 }], "s")).toMatch(/heightCm/);
    expect(problems([{ importKey: "azhl-p0026", heightCm: 180 }])).toMatch(/measurementSource/);
    expect(problems([{ importKey: "azhl-p0026", heightCm: 180, weightKg: 80 }], "s")).toBe("");
  });

  it("validates consent entries and never accepts a future date", () => {
    const consent = (c: unknown) => problems([{ importKey: "azhl-p0026", measurementConsent: c }]);
    expect(
      consent({ action: "GRANTED", consentDate: "2026-12-01", evidenceReference: "x" }),
    ).toMatch(/names its grantor/);
    expect(
      consent({
        action: "REVOKED",
        grantor: "PLAYER",
        consentDate: "2026-12-01",
        evidenceReference: "x",
      }),
    ).toMatch(/no grantor/);
    expect(
      consent({
        action: "GRANTED",
        grantor: "PLAYER",
        consentDate: "2026-12-04",
        evidenceReference: "x",
      }),
    ).toMatch(/future/);
    expect(
      consent({
        action: "GRANTED",
        grantor: "PLAYER",
        consentDate: "2026-12-01",
        evidenceReference: "",
      }),
    ).toMatch(/evidenceReference/);
  });

  it("decides adulthood exactly like the database (including 29 February)", () => {
    expect(isAdultOn("2008-12-03", "2026-12-03")).toBe(true);
    expect(isAdultOn("2008-12-04", "2026-12-03")).toBe(false);
    expect(isAdultOn("2008-02-29", "2026-02-28")).toBe(true);
    expect(isAdultOn("2008-02-29", "2026-02-27")).toBe(false);
  });
});

describe.skipIf(!hasTestDatabase)("measurements and publication consent (PostgreSQL)", () => {
  let db: TestDatabase;
  let n = 0;
  const prisma = () => db.prisma;
  const version = () => `2026-27-private-${String(++n).padStart(3, "0")}`;
  const apply = (f: PrivateMetadataFile) =>
    applyPrivateMetadata(prisma(), f, { target: TEST_TARGET });
  const visible = () =>
    prisma().$queryRaw<{ playerId: string; heightCm: number | null; weightKg: number | null }[]>`
      SELECT "playerId", "heightCm", "weightKg" FROM "public_player_measurements" ORDER BY "playerId"`;
  const playerId = async (importKey: string) =>
    (await prisma().player.findUniqueOrThrow({ where: { importKey } })).id;

  beforeAll(async () => {
    db = await createTestDatabase("measurements");
    await importReviewed(prisma());
  });
  afterAll(async () => db?.drop());

  it("stores measurements privately with their source and update time; the audit log holds no values", async () => {
    await apply(
      file(
        [{ importKey: "azhl-p0026", heightCm: 181, weightKg: 81 }],
        version(),
        "synthetic test list",
      ),
    );
    const row = await prisma().player.findUniqueOrThrow({ where: { importKey: "azhl-p0026" } });
    expect(row).toMatchObject({
      heightCm: 181,
      weightKg: 81,
      measurementSource: "synthetic test list",
    });
    expect(row.measurementsUpdatedAt).toBeInstanceOf(Date);
    const op = await prisma().rosterOperation.findFirstOrThrow({
      where: { kind: "PRIVATE_METADATA" },
      orderBy: { sequence: "desc" },
    });
    expect(JSON.stringify(op)).not.toMatch(/181|81\b|synthetic test list/);
    expect(await visible()).toEqual([]); // no consent → private
  });

  it("refuses consent without a recorded date of birth (plan and database)", async () => {
    const plan = await prisma().$transaction((tx) =>
      planPrivateMetadata(
        tx,
        file(
          [
            {
              importKey: "azhl-p0026",
              measurementConsent: {
                action: "GRANTED",
                grantor: "PLAYER",
                consentDate: "2026-12-01",
                evidenceReference: "form-1",
              },
            },
          ],
          version(),
        ),
        { target: TEST_TARGET },
      ),
    );
    expect(plan.blockers.join()).toMatch(/needs a recorded date of birth/);
    await expect(
      prisma().playerMeasurementConsent.create({
        data: {
          playerId: await playerId("azhl-p0026"),
          action: "GRANTED",
          grantor: "PLAYER",
          consentDate: new Date("2026-12-01"),
          evidenceReference: "form-1",
        },
      }),
    ).rejects.toThrow(/needs a recorded date of birth/);
  });

  it("an adult's own consent publishes; a revocation hides again; the log is append-only", async () => {
    await apply(
      file(
        [
          {
            importKey: "azhl-p0026",
            birthDate: "1990-01-01",
            measurementConsent: {
              action: "GRANTED",
              grantor: "PLAYER",
              consentDate: "2026-12-01",
              evidenceReference: "form-1",
            },
          },
        ],
        version(),
      ),
    );
    expect(await visible()).toEqual([
      { playerId: await playerId("azhl-p0026"), heightCm: 181, weightKg: 81 },
    ]);
    await apply(
      file(
        [
          {
            importKey: "azhl-p0026",
            measurementConsent: {
              action: "REVOKED",
              consentDate: "2026-12-02",
              evidenceReference: "email-2",
            },
          },
        ],
        version(),
      ),
    );
    expect(await visible()).toEqual([]);
    await expect(prisma().playerMeasurementConsent.deleteMany({})).rejects.toThrow(/append-only/);
    await expect(
      prisma().playerMeasurementConsent.updateMany({ data: { action: "GRANTED" } }),
    ).rejects.toThrow(/append-only/);
  });

  it("a minor needs a parent or guardian; an adult can't be consented for by a guardian", async () => {
    await apply(
      file(
        [{ importKey: "azhl-p0027", birthDate: "2012-05-01", heightCm: 150, weightKg: 45 }],
        version(),
        "synthetic",
      ),
    );
    const grant = (grantor: string, importKey = "azhl-p0027") =>
      file(
        [
          {
            importKey,
            measurementConsent: {
              action: "GRANTED",
              grantor,
              consentDate: "2026-12-01",
              evidenceReference: "guardian-form",
            },
          },
        ],
        version(),
      );
    const minorSelf = await prisma().$transaction((tx) =>
      planPrivateMetadata(tx, grant("PLAYER"), { target: TEST_TARGET }),
    );
    expect(minorSelf.blockers.join()).toMatch(/not permitted for this player's recorded age/);
    await expect(
      prisma().playerMeasurementConsent.create({
        data: {
          playerId: await playerId("azhl-p0027"),
          action: "GRANTED",
          grantor: "PLAYER",
          consentDate: new Date("2026-12-01"),
          evidenceReference: "x",
        },
      }),
    ).rejects.toThrow(/parent or guardian/);
    await apply(grant("PARENT_OR_GUARDIAN"));
    expect((await visible()).map((r) => r.playerId)).toEqual([await playerId("azhl-p0027")]);
    const adultByGuardian = await prisma().$transaction((tx) =>
      planPrivateMetadata(tx, grant("PARENT_OR_GUARDIAN", "azhl-p0026"), { target: TEST_TARGET }),
    );
    expect(adultByGuardian.blockers.join()).toMatch(/not permitted/);
  });

  it("the database refuses out-of-range values and values without a source", async () => {
    const id = await playerId("azhl-p0028");
    await expect(
      prisma().player.update({
        where: { id },
        data: { heightCm: 260, measurementSource: "x", measurementsUpdatedAt: new Date() },
      }),
    ).rejects.toThrow(/players_height_cm_chk/);
    await expect(prisma().player.update({ where: { id }, data: { weightKg: 80 } })).rejects.toThrow(
      /players_measurement_source_chk/,
    );
    await expect(
      prisma().playerMeasurementConsent.create({
        data: {
          playerId: id,
          action: "REVOKED",
          consentDate: new Date("2099-01-01"),
          evidenceReference: "x",
        },
      }),
    ).rejects.toThrow(/future/);
  });

  it("archived players never appear in the public view", async () => {
    // azhl-p0027 is visible now; the view also requires ACTIVE (archival needs no memberships, so
    // this is checked against the view definition rather than by archiving a rostered player).
    const definition = await prisma().$queryRaw<
      { def: string }[]
    >`SELECT pg_get_viewdef('public_player_measurements') AS def`;
    expect(definition[0]!.def).toMatch(/status = 'ACTIVE'/);
  });
});
