import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  assertOutsideRepository,
  isInside,
  prepareOutsideRepositoryOutput,
  writeOutsideRepository,
} from "./file-boundary";

/** AZHL-001-17 — boundary decided on resolved filesystem paths, never on path spelling. */
describe("operator file boundary", () => {
  let base: string;
  let repo: string;
  let outside: string;
  const win = process.platform === "win32";
  // Junctions on Windows (no privilege needed), directory symlinks elsewhere.
  const linkDir = (target: string, link: string) =>
    symlinkSync(target, link, win ? "junction" : "dir");

  beforeAll(() => {
    base = mkdtempSync(path.join(tmpdir(), "azhl-fb-"));
    repo = path.join(base, "repo");
    outside = path.join(base, "outside");
    for (const d of ["..data", ".private", "vendor/nested/.git", "private"])
      mkdirSync(path.join(repo, d), { recursive: true });
    mkdirSync(outside);
    writeFileSync(path.join(repo, "..data", "dob.json"), "{}");
    writeFileSync(path.join(repo, ".private", "dob.json"), "{}");
    writeFileSync(path.join(repo, "vendor", "nested", "dob.json"), "{}");
    writeFileSync(path.join(repo, "private", "dob.json"), "{}");
    writeFileSync(path.join(outside, "dob.json"), "{}");
    linkDir(path.join(repo, "private"), path.join(outside, "alias"));
    linkDir(outside, path.join(repo, "to-outside"));
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const refused = (fn: () => unknown) => {
    let message = "";
    try {
      fn();
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/inside the repository worktree|overwrite/);
    expect(message).not.toContain(base); // diagnostics never include the path
  };

  it("treats a child directory named '..data' as inside (the audit's lexical bypass)", () => {
    refused(() => assertOutsideRepository(path.join(repo, "..data", "dob.json"), repo));
    const relative = path.relative(process.cwd(), path.join(repo, "..data", "dob.json"));
    refused(() => assertOutsideRepository(relative, repo));
  });

  it("refuses dot-prefixed and nested-repository descendants", () => {
    refused(() => assertOutsideRepository(path.join(repo, ".private", "dob.json"), repo));
    refused(() => assertOutsideRepository(path.join(repo, "vendor", "nested", "dob.json"), repo));
  });

  it("resolves links and junctions: an outside-looking alias into the worktree is refused", () => {
    refused(() => assertOutsideRepository(path.join(outside, "alias", "dob.json"), repo));
  });

  it("accepts a genuinely outside file, even when reached through a link inside the worktree", () => {
    expect(() => assertOutsideRepository(path.join(outside, "dob.json"), repo)).not.toThrow();
    expect(() =>
      assertOutsideRepository(path.join(repo, "to-outside", "dob.json"), repo),
    ).not.toThrow();
  });

  it.runIf(win)("compares case-insensitively on Windows", () => {
    refused(() =>
      assertOutsideRepository(
        path.join(repo, "private", "dob.json").toUpperCase(),
        repo.toLowerCase(),
      ),
    );
  });

  it("decides containment by path component", () => {
    expect(isInside(path.join(repo, "..data"), repo)).toBe(true);
    expect(isInside(path.join(base, "repo-sibling"), repo)).toBe(false);
    expect(isInside(base, repo)).toBe(false);
    expect(isInside(repo, repo)).toBe(true);
  });

  describe("outputs (reports, templates)", () => {
    it("refuses a destination whose real parent is inside the worktree", () => {
      refused(() => prepareOutsideRepositoryOutput(path.join(repo, "..data", "report.json"), repo));
      refused(() =>
        prepareOutsideRepositoryOutput(path.join(outside, "alias", "report.json"), repo),
      );
    });

    it("never overwrites an existing file or link", () => {
      refused(() => prepareOutsideRepositoryOutput(path.join(outside, "dob.json"), repo));
      refused(() => prepareOutsideRepositoryOutput(path.join(outside, "alias"), repo));
    });

    it("refuses a missing parent directory", () => {
      expect(() =>
        prepareOutsideRepositoryOutput(path.join(outside, "missing", "r.json"), repo),
      ).toThrow(/directory does not exist/);
    });

    it("creates a new file outside exactly once", () => {
      const target = path.join(outside, "report.json");
      writeOutsideRepository(target, repo, '{"ok":true}\n');
      expect(readFileSync(target, "utf8")).toBe('{"ok":true}\n');
      refused(() => writeOutsideRepository(target, repo, "{}"));
      expect(existsSync(path.join(repo, "private", "report.json"))).toBe(false);
    });
  });
});
