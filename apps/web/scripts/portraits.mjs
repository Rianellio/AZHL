/* global process */
/**
 * Official player portrait importer (AZHL-004). Copies ONLY the approved production variants
 * (`profile.webp` 800×1000, `avatar.webp` 256×256) produced by the AZHL-003 pipeline into the
 * portrait storage — a local directory or a private S3-compatible bucket, never this (public)
 * repository — and maintains its manifest (import key → random public id + content hashes).
 * RAW files, JPEG originals, master PNGs, cutouts, contact sheets and reports are never copied.
 *
 * Storage is chosen exactly as the web server chooses it (src/lib/server/portrait-storage.mjs):
 *   PORTRAIT_STORAGE=filesystem PORTRAIT_ASSET_DIR=<dir>     (or --store <dir>)
 *   PORTRAIT_STORAGE=s3 PORTRAIT_S3_ENDPOINT=… PORTRAIT_S3_REGION=… PORTRAIT_S3_BUCKET=…
 *     PORTRAIT_S3_ACCESS_KEY_ID=… PORTRAIT_S3_SECRET_ACCESS_KEY=…
 *
 *   node scripts/portraits.mjs [--store <dir>] --source <pipeline output> --mapping <players.csv>
 *   node scripts/portraits.mjs [--store <dir>] --remove <importKey>     (withdrawal)
 *   node scripts/portraits.mjs [--store <dir>] --check
 *   node scripts/portraits.mjs [--store <dir>] --prune     (6+ min after a replacement)
 *   node scripts/portraits.mjs --store <dir> --copy-to-env             (filesystem → configured)
 *
 * Objects are immutable (storage-architecture.md §6): a replacement uploads new keys and switches
 * the manifest; superseded objects stay until `--prune` (6+ min later). A withdrawal switches the
 * manifest, then deletes the objects at once, so the route stops serving the portrait immediately.
 * Re-adding a withdrawn player issues a new public id. See .claude/player-registry.md §Portraits.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  IMPORT_KEY,
  MANIFEST_KEY,
  VARIANTS,
  contentHash,
  createFilesystemStorage,
  objectKey,
  parseManifestStrict,
  serializeManifest,
  storageFromEnv,
  validateVariant,
} from "../src/lib/server/portrait-storage.mjs";

/**
 * @typedef {import("../src/lib/server/portrait-storage.mjs").PortraitStorage} PortraitStorage
 * @typedef {import("../src/lib/server/portrait-storage.mjs").PortraitManifest} PortraitManifest
 */

/** How long after a replacement superseded objects must stay: servers may still render the old
 * URLs for the manifest's max staleness (5 min) plus the route's HTTP cache (60 s). */
export const PRUNE_AFTER_MS = 6 * 60_000;

/**
 * The stored manifest. Unless `allowRejected`, refuses one with malformed or conflicting entries,
 * so a write can never silently drop them (repair the manifest by hand first).
 * @param {PortraitStorage} storage
 * @param {{ allowRejected?: boolean }} [options]
 * @returns {Promise<PortraitManifest>}
 */
export async function readManifest(storage, { allowRejected = false } = {}) {
  const raw = await storage.get(MANIFEST_KEY);
  if (!raw) return { version: 1, portraits: {} };
  const { manifest, rejected } = parseManifestStrict(raw);
  if (rejected.length && !allowRejected)
    throw new Error(`manifest has malformed or conflicting entries: ${rejected.join(", ")}`);
  return manifest;
}

/** @param {PortraitStorage} storage @param {PortraitManifest} manifest */
async function writeManifest(storage, manifest) {
  await storage.put(MANIFEST_KEY, serializeManifest(manifest), "application/json");
}

/**
 * Validates every source first (so a bad file never leaves a half-imported set), uploads new
 * immutable objects, then switches the manifest. An existing key keeps its public id; unchanged
 * bytes keep their hash (and URL). Superseded objects are kept — servers may still render their
 * URLs for a few minutes — and removed later with `--prune` (see PRUNE_AFTER_MS).
 * @param {{ storage: PortraitStorage, source: string, keys: string[] }} options
 * @returns {Promise<PortraitManifest>}
 */
export async function importPortraits({ storage, source, keys }) {
  const duplicates = keys.filter((key, index) => keys.indexOf(key) !== index);
  if (duplicates.length) throw new Error(`duplicate keys: ${duplicates.join(", ")}`);
  const invalid = keys.filter((key) => !IMPORT_KEY.test(key));
  if (invalid.length) throw new Error(`not registry import keys: ${invalid.join(", ")}`);

  /** @type {Map<string, Record<"profile" | "avatar", Buffer>>} */
  const staged = new Map();
  for (const key of keys) {
    const read = (/** @type {"profile" | "avatar"} */ variant) => {
      const file = path.join(source, key, `${variant}.webp`);
      if (!existsSync(file) || !statSync(file).isFile())
        throw new Error(`${key}: ${variant}.webp missing`);
      const bytes = readFileSync(file);
      const problems = validateVariant(bytes, variant);
      if (problems.length) throw new Error(`${key}: ${problems.join("; ")}`);
      return bytes;
    };
    staged.set(key, { profile: read("profile"), avatar: read("avatar") });
  }

  const manifest = await readManifest(storage);
  for (const [key, bytes] of staged) {
    const previous = manifest.portraits[key];
    const id = previous?.id ?? randomBytes(12).toString("hex");
    const entry = { id, profile: contentHash(bytes.profile), avatar: contentHash(bytes.avatar) };
    for (const variant of VARIANTS)
      await storage.put(objectKey(id, variant, entry[variant]), bytes[variant], "image/webp");
    manifest.portraits[key] = entry;
  }
  await writeManifest(storage, manifest);
  return manifest;
}

/**
 * Withdrawal: removes the key from the manifest first, then deletes its objects at once (also
 * any superseded versions of it), so the route stops serving it immediately. The entry's own
 * objects go first; every deletion is attempted even if one fails, and any failure is reported —
 * `--prune` retries them (they are unreferenced from then on).
 * @param {{ storage: PortraitStorage, key: string }} options
 * @returns {Promise<string>} the withdrawn public id
 */
export async function removePortrait({ storage, key }) {
  const manifest = await readManifest(storage);
  const entry = manifest.portraits[key];
  if (!entry) throw new Error(`${key}: no portrait in this storage`);
  delete manifest.portraits[key];
  await writeManifest(storage, manifest);
  const own = VARIANTS.map((variant) => objectKey(entry.id, variant, entry[variant]));
  const failures = [];
  const remove = async (/** @type {string} */ name) => {
    try {
      await storage.delete(name);
    } catch (error) {
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  for (const name of own) await remove(name);
  try {
    for (const name of await storage.list(`portraits/${entry.id}/`))
      if (!own.includes(name)) await remove(name);
  } catch (error) {
    failures.push(`listing: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (failures.length)
    throw new Error(
      `${key} (public id ${entry.id}) is out of the manifest, but some objects could not be ` +
        `deleted — re-run with --prune: ${failures.join("; ")}`,
    );
  return entry.id;
}

/**
 * Deletes every portrait object the manifest doesn't reference (superseded versions, leftovers of
 * an interrupted run). Run at least PRUNE_AFTER_MS after a replacement.
 * @param {PortraitStorage} storage
 * @returns {Promise<string[]>} the deleted keys
 */
export async function prunePortraits(storage) {
  const { unreferenced } = await checkStorage(storage);
  const failures = [];
  for (const name of unreferenced)
    await storage.delete(name).catch((/** @type {unknown} */ error) => {
      failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    });
  if (failures.length) throw new Error(`could not delete: ${failures.join("; ")}`);
  return unreferenced;
}

/**
 * Problems with the whole storage (empty = consistent): no malformed or conflicting manifest
 * entries; every entry's two objects exist, are valid and match their hashes. Objects the manifest
 * doesn't reference (superseded versions kept after a replacement, leftovers of an interrupted
 * run) are listed separately — not an error; `--prune` removes them.
 * @param {PortraitStorage} storage
 * @returns {Promise<{ problems: string[], unreferenced: string[], count: number, bytes: number }>}
 */
export async function checkStorage(storage) {
  const problems = [];
  const raw = await storage.get(MANIFEST_KEY);
  const { manifest, rejected } = raw
    ? parseManifestStrict(raw)
    : { manifest: { version: 1, portraits: {} }, rejected: [] };
  if (rejected.length)
    problems.push(`manifest: malformed or conflicting entries: ${rejected.join(", ")}`);
  const referenced = new Set([MANIFEST_KEY]);
  let bytes = 0;
  for (const [key, entry] of Object.entries(manifest.portraits)) {
    for (const variant of VARIANTS) {
      const name = objectKey(entry.id, variant, entry[variant]);
      referenced.add(name);
      const data = await storage.get(name);
      if (!data) {
        problems.push(`${key}: ${variant} object missing`);
        continue;
      }
      bytes += data.length;
      problems.push(...validateVariant(data, variant).map((p) => `${key}: ${p}`));
      if (contentHash(data) !== entry[variant])
        problems.push(`${key}: ${variant} does not match its hash (corrupted)`);
    }
  }
  const unreferenced = (await storage.list("portraits/")).filter((name) => !referenced.has(name));
  return { problems, unreferenced, count: Object.keys(manifest.portraits).length, bytes };
}

/**
 * Copies a filesystem store's portraits into another storage, keeping every public id and hash
 * (so published URLs don't change). Objects first, manifest last.
 * @param {{ from: PortraitStorage, to: PortraitStorage }} options
 */
export async function copyStorage({ from, to }) {
  const manifest = await readManifest(from);
  for (const entry of Object.values(manifest.portraits))
    for (const variant of VARIANTS) {
      const name = objectKey(entry.id, variant, entry[variant]);
      const data = await from.get(name);
      if (!data) throw new Error(`${name}: missing in source storage`);
      await to.put(name, data, "image/webp");
    }
  await writeManifest(to, manifest);
}

/** @param {string} csv @returns {string[]} the `player_key` column of the pipeline mapping */
function mappingKeys(csv) {
  const text = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv; // UTF-8 BOM
  const [header, ...rows] = text.split(/\r?\n/).filter(Boolean);
  const column = (header ?? "").split(",").indexOf("player_key");
  if (column === -1) throw new Error("mapping has no player_key column");
  return rows.map((row) => (row.split(",")[column] ?? "").trim());
}

/** @param {string[]} argv */
async function main(argv) {
  const arg = (/** @type {string} */ name) => {
    const index = argv.indexOf(name);
    return index === -1 ? undefined : argv[index + 1];
  };
  const store = arg("--store");
  const configured = storageFromEnv(process.env);
  /** @type {PortraitStorage | null} */
  let storage = store ? createFilesystemStorage(store) : configured;
  if (argv.includes("--copy-to-env")) {
    if (!store || !configured) throw new Error("--copy-to-env needs --store and PORTRAIT_STORAGE");
    await copyStorage({ from: createFilesystemStorage(store), to: configured });
    storage = configured;
  }
  if (!storage) throw new Error("no portrait storage: pass --store <dir> or set PORTRAIT_STORAGE");

  const removal = arg("--remove");
  const source = arg("--source");
  const mapping = arg("--mapping");
  if (removal) {
    const id = await removePortrait({ storage, key: removal });
    process.stdout.write(`portraits: withdrew ${removal} (public id ${id})\n`);
  } else if (source && mapping)
    await importPortraits({ storage, source, keys: mappingKeys(readFileSync(mapping, "utf8")) });
  else if (argv.includes("--prune")) {
    const pruned = await prunePortraits(storage);
    process.stdout.write(`portraits: pruned ${pruned.length} unreferenced objects\n`);
  } else if (!argv.includes("--check") && !argv.includes("--copy-to-env"))
    throw new Error("usage: --source <dir> --mapping <csv> | --remove <key> | --prune | --check");

  const { problems, unreferenced, count, bytes } = await checkStorage(storage);
  if (problems.length) throw new Error(problems.join("\n"));
  const pending = unreferenced.length
    ? ` (${unreferenced.length} superseded/unreferenced objects kept; run --prune ` +
      `${PRUNE_AFTER_MS / 60_000}+ min after the last replacement)`
    : "";
  process.stdout.write(
    `portraits: ${storage.description} — ${count} portraits, ${count * 2} objects, ${bytes} bytes — OK${pending}\n`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`portraits: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
