/**
 * The real operator CLIs, spawned as an operator runs them (AZHL-001-03 / -07 / -17).
 * Privacy: synthetic sentinel values are planted in every input path and the test asserts they
 * never reach stdout, stderr or any persisted roster row, while exit statuses stay correct.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  TEST_TARGET,
  createTestDatabase,
  hasTestDatabase,
  importReviewed,
  rosterSnapshot,
  runRosterCli,
  type TestDatabase,
} from "./test-support";

// Synthetic values only — no real person's data.
const SENTINEL_DATE = "1987-03-14";
const SENTINEL_TEXT = "ZZSENTINELQX";
const SENTINELS = [SENTINEL_DATE, SENTINEL_TEXT];

describe.skipIf(!hasTestDatabase)("operator CLIs (PostgreSQL)", () => {
  let db: TestDatabase;
  let dir: string;
  const write = (name: string, contents: string) => {
    const file = path.join(dir, name);
    writeFileSync(file, contents);
    return file;
  };
  const metadataJson = (players: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      version: "2026-27-private-001",
      league: "azhl",
      season: "2026-27",
      players,
      ...extra,
    });
  const expectNoSentinel = async (output: { stdout: string; stderr: string }) => {
    for (const s of SENTINELS) {
      expect(output.stdout).not.toContain(s);
      expect(output.stderr).not.toContain(s);
    }
    const persisted = JSON.stringify(
      await db.prisma.rosterOperation.findMany({
        select: { summary: true, input: true, changeSet: true, expectedState: true, version: true },
      }),
    );
    for (const s of SENTINELS) expect(persisted).not.toContain(s);
  };
  const metadataCli = (file: string, ...args: string[]) =>
    runRosterCli("roster-private-metadata", [file, "--target", TEST_TARGET, ...args], db.url);

  beforeAll(async () => {
    db = await createTestDatabase("cli");
    await importReviewed(db.prisma);
    dir = mkdtempSync(path.join(tmpdir(), "azhl-cli-"));
  });
  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    await db?.drop();
  });

  describe("AZHL-001-03 private metadata diagnostics never echo input", () => {
    it.each([
      [
        "malformed JSON (trailing comma)",
        `{"version":"2026-27-private-001","league":"azhl","season":"2026-27","players":[{"importKey":"azhl-p0001","birthDate":"${SENTINEL_DATE}",}]}`,
      ],
      [
        "malformed JSON (unquoted value)",
        `{"players":[{"importKey":"azhl-p0001","birthDate":${SENTINEL_DATE}}]}`,
      ],
      [
        "malformed JSON (sentinel token)",
        `{"players":[{"birthDate":"${SENTINEL_DATE}"} ${SENTINEL_TEXT}]}`,
      ],
      // V8 quotes the input around an unexpected token — the exact leak the audit observed.
      [
        "malformed JSON (quoted by the parser)",
        `{"players":[{"birthDate": ${SENTINEL_TEXT}${SENTINEL_DATE}}]}`,
      ],
      [
        "an invalid field value",
        metadataJson([{ importKey: "azhl-p0001", birthDate: `${SENTINEL_DATE}${SENTINEL_TEXT}` }]),
      ],
      [
        "a private value used as a field name",
        metadataJson([{ importKey: "azhl-p0001", [SENTINEL_DATE]: true, [SENTINEL_TEXT]: 1 }]),
      ],
      [
        "a private value as league and season",
        metadataJson([{ importKey: "azhl-p0001", birthDate: SENTINEL_DATE }], {
          league: SENTINEL_TEXT,
          season: SENTINEL_DATE,
        }),
      ],
      [
        "a private value as a top-level field",
        metadataJson([{ importKey: "azhl-p0001" }], { [SENTINEL_TEXT]: SENTINEL_DATE }),
      ],
    ])("%s → nonzero exit, no sentinel anywhere", async (_label, contents) => {
      for (const args of [[], ["--apply"]]) {
        const before = await rosterSnapshot(db.prisma);
        const result = metadataCli(
          write(`in-${Math.random().toString(36).slice(2)}.json`, contents),
          ...args,
        );
        expect(result.status).toBe(1);
        await expectNoSentinel(result);
        expect(await rosterSnapshot(db.prisma)).toEqual(before);
      }
    });

    it("a failed database write whose error quotes the value → exit 1, nothing echoed or written", async () => {
      // A database-side failure that embeds the private value and a secret-looking string in
      // its message, detail and hint — what a Prisma error could carry verbatim.
      await db.prisma.$executeRawUnsafe(`CREATE FUNCTION it_leak() RETURNS trigger AS $$ BEGIN
        RAISE EXCEPTION 'write failed for % ${SENTINEL_TEXT}', NEW."birthDate"
          USING DETAIL = 'value ' || NEW."birthDate"::text, HINT = 'postgresql://user:${SENTINEL_TEXT}@host/db';
        END; $$ LANGUAGE plpgsql`);
      await db.prisma.$executeRawUnsafe(
        `CREATE TRIGGER it_leak BEFORE UPDATE OF "birthDate" ON players FOR EACH ROW EXECUTE FUNCTION it_leak()`,
      );
      try {
        const before = await rosterSnapshot(db.prisma);
        const result = metadataCli(
          write(
            "write-fail.json",
            metadataJson([{ importKey: "azhl-p0001", birthDate: SENTINEL_DATE }]),
          ),
          "--apply",
        );
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/Failed: database request failed/);
        await expectNoSentinel(result);
        expect(await rosterSnapshot(db.prisma)).toEqual(before);
      } finally {
        await db.prisma.$executeRawUnsafe(`DROP TRIGGER it_leak ON players`);
        await db.prisma.$executeRawUnsafe(`DROP FUNCTION it_leak()`);
      }
    });

    it("an unexpected persistence exception while logging the operation → exit 1, nothing echoed", async () => {
      await db.prisma.$executeRawUnsafe(`CREATE FUNCTION it_leak_op() RETURNS trigger AS $$ BEGIN
        RAISE EXCEPTION USING ERRCODE = 'XX000', MESSAGE = 'internal ${SENTINEL_TEXT} ${SENTINEL_DATE}';
        END; $$ LANGUAGE plpgsql`);
      await db.prisma.$executeRawUnsafe(
        `CREATE TRIGGER it_leak_op BEFORE INSERT ON roster_operations FOR EACH ROW EXECUTE FUNCTION it_leak_op()`,
      );
      try {
        const before = await rosterSnapshot(db.prisma);
        const result = metadataCli(
          write(
            "op-fail.json",
            metadataJson([{ importKey: "azhl-p0002", birthDate: SENTINEL_DATE }]),
          ),
          "--apply",
        );
        expect(result.status).toBe(1);
        await expectNoSentinel(result);
        expect(await rosterSnapshot(db.prisma)).toEqual(before);
      } finally {
        await db.prisma.$executeRawUnsafe(`DROP TRIGGER it_leak_op ON roster_operations`);
        await db.prisma.$executeRawUnsafe(`DROP FUNCTION it_leak_op()`);
      }
    });

    it("an invalid batch (player outside the season) → exit 1 and zero writes", async () => {
      const before = await rosterSnapshot(db.prisma);
      const result = metadataCli(
        write("scope.json", metadataJson([{ importKey: "azhl-p0999", birthDate: SENTINEL_DATE }])),
        "--apply",
      );
      expect(result.status).toBe(1);
      await expectNoSentinel(result);
      expect(await rosterSnapshot(db.prisma)).toEqual(before);
    });

    it("a successful write reports field names only and persists no value", async () => {
      const result = metadataCli(
        write("ok.json", metadataJson([{ importKey: "azhl-p0003", birthDate: SENTINEL_DATE }])),
        "--apply",
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/azhl-p0003: birthDate/);
      await expectNoSentinel(result);
    });

    it("refuses an input file inside the worktree without printing its path", async () => {
      const inside = path.resolve("src/roster/manifests/2026-27-draft-v1.ts");
      const result = metadataCli(inside);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/inside the repository worktree/);
      expect(result.stderr).not.toContain("2026-27-draft-v1");
    });
  });

  describe("AZHL-001-07 importer argument handling", () => {
    const importCli = (...args: string[]) => runRosterCli("roster-import", args, db.url);

    it.each([
      ["no --target", []],
      ["--apply with --verify", ["--target", TEST_TARGET, "--apply", "--verify"]],
      ["--apply without --plan", ["--target", TEST_TARGET, "--apply"]],
      ["--plan without --apply", ["--target", TEST_TARGET, "--plan", "abc"]],
      [
        "--json with --apply",
        ["--target", TEST_TARGET, "--apply", "--plan", "abc", "--json", "x.json"],
      ],
      [
        "the removed --fresh-database flag",
        ["--target", TEST_TARGET, "--apply", "--fresh-database"],
      ],
    ])("rejects %s with zero writes", async (_label, args) => {
      const before = await rosterSnapshot(db.prisma);
      const result = importCli(...args);
      expect(result.status).not.toBe(0);
      expect(await rosterSnapshot(db.prisma)).toEqual(before);
    });

    it("refuses the wrong deployment target", async () => {
      const result = importCli("--target", "azhl-production");
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/identifies as deployment target "azhl-it"/);
    });

    it("reports go only outside the worktree and are never overwritten", async () => {
      const inside = importCli("--target", TEST_TARGET, "--json", "plan.json");
      expect(inside.status).toBe(1);
      expect(inside.stderr).toMatch(/inside the repository worktree/);
      const outside = path.join(dir, "plan.json");
      expect(importCli("--target", TEST_TARGET, "--json", outside).status).toBe(0);
      expect(JSON.parse(readFileSync(outside, "utf8")).status).toBe("ALREADY_APPLIED");
      const again = importCli("--target", TEST_TARGET, "--json", outside);
      expect(again.status).toBe(1);
      expect(again.stderr).toMatch(/Refusing to overwrite/);
    });
  });

  it("the CI/operator path end to end: target → plan → apply → verify → publish", async () => {
    const fresh = await createTestDatabase("cli_flow");
    try {
      const cli = (script: string, ...args: string[]) => runRosterCli(script, args, fresh.url);
      expect(cli("roster-target").status).toBe(1); // not set yet
      expect(cli("roster-target", "--set", "azhl-ci", "--current", "none").status).toBe(0);
      const report = path.join(dir, "ci-plan.json");
      expect(cli("roster-import", "--target", "azhl-ci", "--json", report).status).toBe(0);
      const { planChecksum } = JSON.parse(readFileSync(report, "utf8")) as { planChecksum: string };
      expect(
        cli("roster-publication", "--target", "azhl-ci", "publish", "--reason", "too early").status,
      ).toBe(1);
      const applied = cli(
        "roster-import",
        "--target",
        "azhl-ci",
        "--apply",
        "--plan",
        planChecksum,
      );
      expect(applied.status).toBe(0);
      expect(applied.stdout).toMatch(/Applied 2026-27-draft-v1 attempt 1/);
      const verified = cli("roster-import", "--target", "azhl-ci", "--verify");
      expect(verified.status).toBe(0);
      expect(verified.stdout).toMatch(/OK — 50 memberships match the approved roster/);
      expect(
        cli("roster-publication", "--target", "azhl-ci", "publish", "--reason", "verified").status,
      ).toBe(0);
      expect(cli("roster-publication", "--target", "azhl-ci").stdout).toMatch(/PUBLISHED/);
      // Re-running the same plan is a no-op; a new import needs maintenance first.
      expect(
        cli("roster-import", "--target", "azhl-ci", "--apply", "--plan", planChecksum).stdout,
      ).toMatch(/already applied/);
    } finally {
      await fresh.drop();
    }
  });
});
