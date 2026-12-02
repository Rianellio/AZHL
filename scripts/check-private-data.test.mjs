import assert from "node:assert/strict";
import { test } from "node:test";
import { scanFile } from "./check-private-data.mjs";

const rules = (file, contents = "") => scanFile(file, contents).map((f) => f.rule);

test("refuses private operator files by name, wherever they are", () => {
  for (const file of [
    "consent.json",
    "ops/measurements.csv",
    "2026-27-private-001.private.json",
    "data/private-metadata-batch.json",
    "roster-reconciliation-prod.json",
    "apps/web/public/portraits/manifest.json",
    "r2-operator.clixml",
    "apps/web/.env.local",
    ".env",
  ])
    assert.ok(rules(file).length > 0, file);
  for (const file of [
    ".env.example",
    "packages/database/src/roster/measurements.integration.test.ts",
    "README.md",
  ])
    assert.deepEqual(rules(file), [], file);
});

test("refuses private data schemas inside JSON", () => {
  assert.deepEqual(
    rules("data/anything.json", JSON.stringify({ players: [{ importKey: "x", heightCm: 180 }] })),
    ["private-data-key:heightCm"],
  );
  assert.ok(
    rules("x.json", '{"measurementConsent":{}}').includes("private-data-key:measurementConsent"),
  );
  assert.deepEqual(rules("protocol.json", '{"events":[{"type":"GOAL"}]}'), []);
});

test("refuses credential signatures and allows documented examples", () => {
  // Fixtures are assembled at runtime so this file never contains a credential-shaped literal.
  const join = (...parts) => parts.join("");
  assert.deepEqual(rules("a.ts", join('const k = "AKIA', "ABCDEFGHIJKLMNOP", '";')), [
    "aws-access-key",
  ]);
  assert.deepEqual(rules("a.ts", 'const k = "AKIAIOSFODNN7EXAMPLE";'), []);
  assert.deepEqual(rules("a.md", join("-----BEGIN RSA ", "PRIVATE KEY-----")), [
    "private-key-block",
  ]);
  assert.deepEqual(
    rules("a.md", join("postgresql://app:", "s3cretValue", "@ep-cool-name.example.tech/db")),
    ["database-url-with-credentials"],
  );
  assert.deepEqual(rules("a.md", "postgresql://azhl:azhl_dev@localhost:5432/azhl"), []);
  assert.deepEqual(rules("a.md", "postgresql://azhl:***@localhost:5433/azhl"), []);
  assert.deepEqual(rules("a.ts", join("pass", 'word: "', "0123456789abcdef".repeat(2), '01"')), [
    "secret-assignment",
  ]);
  assert.deepEqual(rules("a.ts", join("gh", "p_", "a".repeat(36))), ["github-token"]);
});

test("findings never contain the matched value", () => {
  const findings = scanFile(
    "a.md",
    ["postgresql://app:", "s3cretValue", "@db.example.com/x"].join(""),
  );
  assert.ok(!JSON.stringify(findings).includes("s3cretValue"));
});
