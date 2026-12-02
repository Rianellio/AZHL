#!/usr/bin/env node
/**
 * Repository guard against committing credentials or private player data (AZHL-003-R2, P2.4).
 * The repository is PUBLIC: private operator inputs (birth dates, measurements, consent records,
 * reconciliation files, portrait manifests) live outside every work tree, and credentials live in
 * the platform's secret stores. This check scans every file Git would accept — tracked plus
 * untracked-but-not-ignored — so it fails before `git add`, in a pre-push hook and in CI.
 *
 *   node scripts/check-private-data.mjs          # exit 1 with the offending paths (never values)
 *
 * Findings name the file, line and rule — never the matched text, which could itself be a secret.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** File names that only ever hold private operator data or key material. */
export const FILENAME_RULES = [
  { rule: "env-file", pattern: /(^|\/)\.env(\.(?!example$)[^/]*)?$/ },
  { rule: "key-material", pattern: /\.(pem|key|p12|pfx|jks|clixml|keystore)$/i },
  { rule: "private-marker", pattern: /(^|[./_-])private\.(json|csv|tsv|xlsx?)$/i },
  {
    rule: "private-operator-data",
    pattern:
      /(^|\/)[^/]*(consent|measurement|private-metadata|biograph|birth-?date|reconciliation)[^/]*\.(json|csv|tsv|xlsx?)$/i,
  },
  { rule: "portrait-manifest", pattern: /(^|\/)portraits\/manifest\.json$/i },
];

/** Credential signatures in file contents. */
export const CONTENT_RULES = [
  {
    rule: "aws-access-key",
    pattern: /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
    allow: ["AKIAIOSFODNN7EXAMPLE"],
  },
  { rule: "private-key-block", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  {
    rule: "database-url-with-credentials",
    // user:password@host for any host that isn't loopback (docs use placeholders or loopback).
    pattern:
      /postgres(?:ql)?:\/\/[^:@\s/'"`]+:(?!\*+@|<)[^@\s'"`]+@(?!localhost|127\.0\.0\.1|\[::1\]|<)[^\s'"`]+/g,
  },
  {
    rule: "secret-assignment",
    pattern:
      /\b(secret|token|password|api[_-]?key|access[_-]?key)["']?\s*[:=]\s*["'][A-Za-z0-9/+_=-]{32,}["']/gi,
  },
  { rule: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
];

/** JSON keys that only private operator inputs carry (protocols, manifests and calendars don't). */
export const PRIVATE_JSON_KEYS = [
  "birthDate",
  "birthYear",
  "heightCm",
  "weightKg",
  "measurementConsent",
  "evidenceReference",
  "ageDisplayAuthorized",
];

const TEXT_LIMIT = 2 * 1024 * 1024;
const SKIP_CONTENT = [
  /^pnpm-lock\.yaml$/,
  /\.(png|jpe?g|webp|gif|ico|pdf|mov|mp4|woff2?|ttf|otf|zip)$/i,
];

/** Findings for one file (path relative to the repository root, forward slashes). */
export function scanFile(relativePath, contents) {
  const findings = [];
  for (const { rule, pattern } of FILENAME_RULES)
    if (pattern.test(relativePath)) findings.push({ path: relativePath, rule });
  if (contents === null || SKIP_CONTENT.some((p) => p.test(relativePath))) return findings;
  const lines = contents.split("\n");
  for (const { rule, pattern, allow = [] } of CONTENT_RULES)
    lines.forEach((line, i) => {
      for (const match of line.matchAll(pattern))
        if (!allow.includes(match[0])) findings.push({ path: relativePath, line: i + 1, rule });
    });
  if (relativePath.endsWith(".json")) {
    let parsed;
    try {
      parsed = JSON.parse(contents);
    } catch {
      parsed = null;
    }
    const keys = new Set();
    const walk = (value) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object")
        for (const [k, v] of Object.entries(value)) {
          keys.add(k);
          walk(v);
        }
    };
    walk(parsed);
    for (const key of PRIVATE_JSON_KEYS)
      if (keys.has(key)) findings.push({ path: relativePath, rule: `private-data-key:${key}` });
  }
  return findings;
}

function candidateFiles(root) {
  const out = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return [...new Set(out.split("\0").filter(Boolean))];
}

/**
 * Reviewed exceptions: exact path + rule pairs with a reason (scripts/check-private-data.allow.json).
 * Keep this list tiny — every entry is a deliberate, synthetic test fixture.
 */
function loadAllowlist(root) {
  try {
    const entries = JSON.parse(
      readFileSync(path.join(root, "scripts", "check-private-data.allow.json"), "utf8"),
    );
    return entries.filter((e) => e.path && e.rule && e.reason);
  } catch {
    return [];
  }
}

export function scanRepository(root) {
  const allow = loadAllowlist(root);
  const findings = [];
  for (const file of candidateFiles(root)) {
    const absolute = path.join(root, file);
    let contents = null;
    try {
      const stat = statSync(absolute);
      if (stat.isFile() && stat.size <= TEXT_LIMIT) {
        const buffer = readFileSync(absolute);
        contents = buffer.includes(0) ? null : buffer.toString("utf8");
      }
    } catch {
      continue; // deleted in the work tree
    }
    findings.push(
      ...scanFile(file, contents).filter(
        (f) => !allow.some((a) => a.path === f.path && a.rule === f.rule),
      ),
    );
  }
  return findings;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  const findings = scanRepository(root);
  if (findings.length === 0) {
    console.warn(
      "check-private-data: OK — no credentials or private operator data in the candidate file set.",
    );
  } else {
    for (const f of findings) console.error(`✗ ${f.path}${f.line ? `:${f.line}` : ""} — ${f.rule}`);
    console.error(
      `\ncheck-private-data: ${findings.length} finding(s). Keep private files outside the repository and secrets in the platform's secret store.`,
    );
    process.exitCode = 1;
  }
}
