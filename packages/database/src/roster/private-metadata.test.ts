import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROSTER_2026_27_DRAFT_V1 } from "./manifests/2026-27-draft-v1";
import {
  applyPrivateMetadata,
  assertOutsideRepository,
  isRealCalendarDate,
  leagueCalendarDate,
  parsePrivateMetadata,
  planPrivateMetadata,
} from "./private-metadata";
import {
  TEST_TARGET,
  createTestDatabase,
  hasTestDatabase,
  importReviewed,
  type TestDatabase,
} from "./test-support";
import { RosterPlanBlockedError, RosterValidationError } from "./types";
import { parseManifest } from "./validate-manifest";

// Every date in this file is fictional. Real players' birth details never enter the repository.
const FICTIONAL_DATE = "2003-07-14";
const T = { target: TEST_TARGET };
const file = (players: unknown[]) => ({
  version: "2026-27-private-001",
  league: "azhl",
  season: "2026-27",
  players,
});

describe("private metadata parsing", () => {
  const today = "2026-11-26";

  it("accepts dates, years and authorization with omission semantics", () => {
    const parsed = parsePrivateMetadata(
      file([
        { importKey: "azhl-p0001", birthDate: FICTIONAL_DATE },
        { importKey: "azhl-p0002", birthYear: 2001 },
        { importKey: "azhl-p0003", birthDate: null },
      ]),
      today,
    );
    expect(parsed.players).toEqual([
      { importKey: "azhl-p0001", birthDate: FICTIONAL_DATE },
      { importKey: "azhl-p0002", birthYear: 2001 },
      { importKey: "azhl-p0003", birthDate: null },
    ]);
  });

  it.each([
    ["an impossible date", { birthDate: "2003-02-30" }, /real YYYY-MM-DD/],
    ["a non-ISO date", { birthDate: "14.07.2003" }, /real YYYY-MM-DD/],
    ["a future date", { birthDate: "2026-11-27" }, /in the future/],
    ["an inconsistent year", { birthDate: FICTIONAL_DATE, birthYear: 2004 }, /disagrees/],
    ["an unsupported field", { nationality: "AZ" }, /1 unsupported field\(s\) \(allowed: /],
    ["a non-boolean authorization", { ageDisplayAuthorized: "yes" }, /true or false/],
  ])("rejects %s without echoing the value", (_label, fields, pattern) => {
    let message = "";
    try {
      parsePrivateMetadata(file([{ importKey: "azhl-p0001", ...fields }]), today);
    } catch (error) {
      expect(error).toBeInstanceOf(RosterValidationError);
      message = (error as Error).message;
    }
    expect(message).toMatch(pattern);
    for (const value of Object.values(fields))
      if (typeof value === "string" && value.includes("-")) expect(message).not.toContain(value);
    // Input-supplied names are never echoed either: a key could itself be a pasted private value.
    for (const key of Object.keys(fields))
      if (!["birthDate", "birthYear", "ageDisplayAuthorized"].includes(key))
        expect(message).not.toContain(key);
  });

  it("knows real calendar dates, including leap days", () => {
    expect(isRealCalendarDate("2004-02-29")).toBe(true);
    expect(isRealCalendarDate("2005-02-29")).toBe(false);
  });

  it("uses the Asia/Baku calendar date", () => {
    // 21:30 UTC on 31 Dec is already 1 Jan in Baku (UTC+4).
    expect(leagueCalendarDate(new Date("2026-12-31T21:30:00Z"))).toBe("2027-01-01");
    expect(leagueCalendarDate(new Date("2026-12-31T19:59:00Z"))).toBe("2026-12-31");
  });

  it("refuses files inside the repository", () => {
    // Real directories: the boundary is decided on resolved filesystem paths (file-boundary.test.ts
    // covers links, junctions, case and dot-prefixed names).
    const base = mkdtempSync(path.join(tmpdir(), "azhl-boundary-"));
    try {
      const repo = path.join(base, "azhl-repo");
      mkdirSync(path.join(repo, "private"), { recursive: true });
      mkdirSync(path.join(base, "elsewhere"));
      writeFileSync(path.join(repo, "private", "dob.json"), "{}");
      writeFileSync(path.join(base, "elsewhere", "dob.json"), "{}");
      expect(() => assertOutsideRepository(path.join(repo, "private", "dob.json"), repo)).toThrow(
        /inside the repository/,
      );
      expect(() =>
        assertOutsideRepository(path.join(base, "elsewhere", "dob.json"), repo),
      ).not.toThrow();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!hasTestDatabase)("private metadata import (PostgreSQL)", () => {
  let db: TestDatabase;
  const V1 = parseManifest(JSON.parse(JSON.stringify(ROSTER_2026_27_DRAFT_V1)));

  beforeAll(async () => {
    db = await createTestDatabase("private");
    await importReviewed(db.prisma, V1);
  });
  afterAll(async () => db?.drop());

  it("dry-run writes nothing and reports field names only", async () => {
    const metadata = parsePrivateMetadata(
      file([{ importKey: "azhl-p0001", birthDate: FICTIONAL_DATE, ageDisplayAuthorized: true }]),
    );
    const plan = await planPrivateMetadata(db.prisma, metadata, T);
    expect(plan.changes).toEqual([
      { importKey: "azhl-p0001", fields: ["birthDate", "ageDisplayAuthorized"] },
    ]);
    expect(JSON.stringify(plan)).not.toContain(FICTIONAL_DATE);
    expect(
      await db.prisma.player.findUniqueOrThrow({ where: { importKey: "azhl-p0001" } }),
    ).toMatchObject({ birthDate: null, ageDisplayAuthorized: false });
  });

  it("applies values, keeps omitted fields, and never logs the values", async () => {
    await applyPrivateMetadata(
      db.prisma,
      parsePrivateMetadata({
        ...file([{ importKey: "azhl-p0002", birthYear: 2001 }]),
        version: "2026-27-private-002",
      }),
      T,
    );
    await applyPrivateMetadata(
      db.prisma,
      parsePrivateMetadata({
        ...file([{ importKey: "azhl-p0002", ageDisplayAuthorized: true }]),
        version: "2026-27-private-003",
      }),
      T,
    );
    expect(
      await db.prisma.player.findUniqueOrThrow({ where: { importKey: "azhl-p0002" } }),
    ).toMatchObject({ birthYear: 2001, ageDisplayAuthorized: true });

    await applyPrivateMetadata(
      db.prisma,
      parsePrivateMetadata({
        ...file([{ importKey: "azhl-p0003", birthDate: FICTIONAL_DATE }]),
        version: "2026-27-private-004",
      }),
      T,
    );
    const ops = await db.prisma.rosterOperation.findMany({ where: { kind: "PRIVATE_METADATA" } });
    expect(JSON.stringify(ops)).not.toContain(FICTIONAL_DATE);
    expect(JSON.stringify(ops)).not.toContain("2001");
  });

  it("rejects a birth date contradicting a stored birth year", async () => {
    const metadata = parsePrivateMetadata({
      ...file([{ importKey: "azhl-p0002", birthDate: FICTIONAL_DATE }]),
      version: "2026-27-private-005",
    });
    await expect(applyPrivateMetadata(db.prisma, metadata, T)).rejects.toThrow(
      RosterPlanBlockedError,
    );
  });

  it("rejects re-using a version", async () => {
    const metadata = parsePrivateMetadata({
      ...file([{ importKey: "azhl-p0004", birthYear: 1999 }]),
      version: "2026-27-private-002",
    });
    await expect(applyPrivateMetadata(db.prisma, metadata, T)).rejects.toThrow(/already applied/);
  });
});
