#!/usr/bin/env node
/* global process, fetch, console, URL */
/**
 * Public-surface probe for roster cutover and publication checks (runbook §Cutover).
 *
 *   node apps/web/scripts/probe-public-surface.mjs <checks.json>
 *
 * Fetches every page twice — the HTML document and its React Server Component payload
 * (`RSC: 1`) — with no cookies and no cache, then checks:
 *   * `forbidden`: regular expressions that must not occur in ANY response (private dates,
 *     ages, import keys, provisional markers, archived ids …);
 *   * per page: `mustContain` (HTML — rendered text) and `rscMustContain` (RSC — e.g. translation
 *     keys, since localized text is rendered on the client), `mustNotContain` (both), and an
 *     optional `status`;
 *   * `noindex: true`: the HTML must carry a robots noindex meta tag.
 * Prints one line per response (status, bytes, noindex) and exits 1 on any violation. The
 * checks file is operator data; keep production ids in a file outside the repository.
 *
 * checks.json: { "base": "http://localhost:3000",
 *                "forbidden": ["\\bazhl-p\\d{4}\\b", "PROVISIONAL"],
 *                "pages": [{ "path": "/players/<id>", "mustContain": ["Ismail Yusifli"], "noindex": false }] }
 */
import { readFileSync } from "node:fs";

const file = process.argv[2];
if (!file) {
  console.error("Usage: probe-public-surface.mjs <checks.json>");
  process.exit(2);
}
const checks = JSON.parse(readFileSync(file, "utf8"));
const forbidden = (checks.forbidden ?? []).map((p) => new RegExp(p, "i"));
const failures = [];

async function get(path, rsc) {
  const url = new URL(path, checks.base);
  const response = await fetch(url, {
    headers: rsc ? { RSC: "1" } : { Accept: "text/html" },
    cache: "no-store",
    redirect: "manual",
  });
  return { status: response.status, body: await response.text() };
}

for (const page of checks.pages) {
  for (const rsc of [false, true]) {
    const label = `${page.path} [${rsc ? "RSC" : "HTML"}]`;
    let result;
    try {
      result = await get(page.path, rsc);
    } catch (error) {
      failures.push(`${label}: request failed (${error instanceof Error ? error.name : "error"})`);
      continue;
    }
    const noindex = /<meta[^>]+name="robots"[^>]+noindex/i.test(result.body);
    console.log(
      `${String(result.status).padEnd(4)}${label.padEnd(48)} ${String(result.body.length).padStart(8)} B${rsc ? "" : noindex ? "  noindex" : ""}`,
    );
    if (page.status !== undefined && result.status !== page.status)
      failures.push(`${label}: HTTP ${result.status}, expected ${page.status}`);
    for (const pattern of forbidden)
      if (pattern.test(result.body))
        failures.push(`${label}: forbidden pattern ${pattern} present`);
    for (const text of (rsc ? page.rscMustContain : page.mustContain) ?? [])
      if (!result.body.includes(text)) failures.push(`${label}: missing "${text}"`);
    for (const text of page.mustNotContain ?? [])
      if (result.body.includes(text)) failures.push(`${label}: unexpected "${text}"`);
    if (!rsc && page.noindex !== undefined && page.noindex !== noindex)
      failures.push(`${label}: noindex is ${noindex}, expected ${page.noindex}`);
  }
}

if (failures.length > 0) {
  console.error(`\n${failures.length} violation(s):`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exit(1);
}
console.log(`\nOK — ${checks.pages.length * 2} responses checked.`);
