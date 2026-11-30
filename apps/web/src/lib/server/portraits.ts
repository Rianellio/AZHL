import { isSafePortraitPath } from "@azhl/utils";
import {
  MANIFEST_KEY,
  contentHash,
  objectKey,
  parseManifest,
  storageFromEnv,
  validateVariant,
  type PortraitEntry,
  type PortraitStorage,
} from "./portrait-storage.mjs";

/**
 * Official portraits (AZHL-004). The files live in portrait storage — a local directory in
 * development, a private S3-compatible bucket in production (`portrait-storage.mjs`), never the
 * public repository — and are served only through the publication-gated route
 * `app/portraits/[id]/[file]`. Public URLs carry a random public id and a content hash —
 * `/portraits/{publicId}/{profile|avatar}.{hash}.webp` — never the import key, a name or a jersey
 * number. The import key → public id manifest is read on the server only.
 *
 * Fail-safe: no storage configured, storage unreachable, or a corrupted manifest → every player
 * gets the team-themed placeholder; pages never fail because of portraits.
 * See .claude/player-registry.md §Portraits.
 */

export type PortraitVariant = "profile" | "avatar";

/** A fetched manifest is fresh for this long; after that the next request refreshes it. */
export const MANIFEST_TTL_MS = 30_000;
/** A stale manifest keeps being used while a refresh runs (or storage is down) for at most this
 * long, so a healthy refresh or an outage never adds storage latency to page renders. It can't
 * expose a withdrawn portrait: withdrawal deletes the objects, which the route reads every time. */
export const MANIFEST_MAX_STALE_MS = 300_000;
/** After a failed refresh, the next attempt waits this long. */
const FAILURE_RETRY_MS = 5_000;

export interface PortraitIndex {
  byKey: ReadonlyMap<string, PortraitEntry>;
  byId: ReadonlyMap<string, { importKey: string; entry: PortraitEntry }>;
}

const EMPTY: PortraitIndex = { byKey: new Map(), byId: new Map() };

let storageCache: { signature: string; storage: PortraitStorage | null } | null = null;
/** Last successfully fetched manifest. */
let good: { signature: string; index: PortraitIndex; fetchedAt: number } | null = null;
let retryAfter: { signature: string; at: number } | null = null;
let inflight: { signature: string; promise: Promise<PortraitIndex> } | null = null;
/** Bumped by resetPortraitCache so a fetch started before a reset can't write after it. */
let generation = 0;

function configuredStorage(): { signature: string; storage: PortraitStorage | null } {
  const env = process.env;
  const signature = [
    env.PORTRAIT_STORAGE,
    env.PORTRAIT_ASSET_DIR,
    env.PORTRAIT_S3_ENDPOINT,
    env.PORTRAIT_S3_BUCKET,
    env.PORTRAIT_S3_REGION,
    env.PORTRAIT_S3_ACCESS_KEY_ID,
  ].join("|");
  if (storageCache?.signature !== signature) {
    let storage: PortraitStorage | null = null;
    try {
      storage = storageFromEnv(env);
    } catch (error) {
      console.error(`[portraits] storage misconfigured, portraits disabled: ${message(error)}`);
    }
    storageCache = { signature, storage };
  }
  return storageCache;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function fetchIndex(storage: PortraitStorage): Promise<PortraitIndex> {
  const raw = await storage.get(MANIFEST_KEY);
  if (!raw) return EMPTY;
  const { portraits } = parseManifest(raw);
  const byKey = new Map<string, PortraitEntry>();
  const byId = new Map<string, { importKey: string; entry: PortraitEntry }>();
  for (const [importKey, entry] of Object.entries(portraits)) {
    byKey.set(importKey, entry);
    byId.set(entry.id, { importKey, entry });
  }
  return { byKey, byId };
}

/** One shared refresh per storage configuration. */
function refresh(signature: string, storage: PortraitStorage): Promise<PortraitIndex> {
  if (inflight?.signature === signature) return inflight.promise;
  const startedIn = generation;
  const promise = fetchIndex(storage)
    .then((index) => {
      if (generation === startedIn) good = { signature, index, fetchedAt: Date.now() };
      return index;
    })
    .catch((error: unknown) => {
      console.error(`[portraits] ${storage.description} unavailable: ${message(error)}`);
      if (generation === startedIn) retryAfter = { signature, at: Date.now() + FAILURE_RETRY_MS };
      return EMPTY;
    })
    .finally(() => {
      if (inflight?.promise === promise) inflight = null;
    });
  inflight = { signature, promise };
  return promise;
}

/**
 * The portrait index (manifest). Fresh for MANIFEST_TTL_MS; then served stale (up to
 * MANIFEST_MAX_STALE_MS) while one background refresh runs. Only a cold or too-old cache waits for
 * storage, and never during the retry back-off after a failure. Never throws: any storage or
 * manifest failure yields no portraits (placeholders) and is logged without credentials.
 */
export async function loadPortraitIndex(): Promise<PortraitIndex> {
  const { signature, storage } = configuredStorage();
  if (!storage) return EMPTY;
  const now = Date.now();
  const cached = good?.signature === signature ? good : null;
  const age = cached ? now - cached.fetchedAt : Infinity;
  if (cached && age < MANIFEST_TTL_MS) return cached.index;
  const backingOff = retryAfter?.signature === signature && now < retryAfter.at;
  const pending = backingOff ? null : refresh(signature, storage);
  if (cached && age < MANIFEST_MAX_STALE_MS) return cached.index;
  return pending ?? EMPTY;
}

/** Test-only: forget cached storage and manifest. */
export function resetPortraitCache(): void {
  generation++;
  storageCache = null;
  good = null;
  retryAfter = null;
  inflight = null;
}

export interface PortraitUrls {
  /** Large portrait (profile pages, roster cards), or null for the team-themed placeholder. */
  portraitUrl: string | null;
  /** Compact head-and-shoulders crop (lineup discs, lists), or null for the placeholder. */
  avatarUrl: string | null;
}

const assetUrl = (entry: PortraitEntry, variant: PortraitVariant) =>
  `/portraits/${entry.id}/${variant}.${entry[variant]}.webp`;

/**
 * The official asset when the index has one for this import key; otherwise an operator-set
 * `players.portraitUrl` (already constrained to a safe site-relative path) serves both sizes;
 * otherwise none. Never another player's photograph: the lookup is by the player's own key only.
 */
export function resolvePortrait(
  index: PortraitIndex,
  importKey: string | null,
  storedPortraitUrl: string | null,
): PortraitUrls {
  const entry = importKey === null ? undefined : index.byKey.get(importKey);
  if (entry)
    return { portraitUrl: assetUrl(entry, "profile"), avatarUrl: assetUrl(entry, "avatar") };
  if (isSafePortraitPath(storedPortraitUrl)) {
    return { portraitUrl: storedPortraitUrl, avatarUrl: storedPortraitUrl };
  }
  return { portraitUrl: null, avatarUrl: null };
}

const ASSET_FILE = /^(profile|avatar)\.([0-9a-f]{16})\.webp$/;

/**
 * Which player a public portrait URL belongs to, or null unless the public id, variant and
 * CURRENT content hash all match the manifest (stale, superseded or guessed URLs never resolve).
 * The caller must apply the publication gate to `importKey` before reading the bytes.
 */
export async function findPortraitAsset(
  publicId: string,
  fileName: string,
): Promise<{ importKey: string; variant: PortraitVariant; hash: string; publicId: string } | null> {
  const match = ASSET_FILE.exec(fileName);
  if (!match) return null;
  const found = (await loadPortraitIndex()).byId.get(publicId);
  const variant = match[1] as PortraitVariant;
  if (!found || found.entry[variant] !== match[2]) return null;
  return { importKey: found.importKey, variant, hash: match[2]!, publicId };
}

/**
 * The verified bytes of a portrait object, or null when it is missing, unreadable or corrupted
 * (bytes that don't hash to the URL's version or aren't a valid variant are never served).
 */
export async function readPortraitBytes(asset: {
  publicId: string;
  variant: PortraitVariant;
  hash: string;
}): Promise<Buffer | null> {
  const { storage } = configuredStorage();
  if (!storage) return null;
  try {
    const bytes = await storage.get(objectKey(asset.publicId, asset.variant, asset.hash));
    if (!bytes) return null;
    if (contentHash(bytes) !== asset.hash || validateVariant(bytes, asset.variant).length) {
      console.error(`[portraits] corrupted object for ${asset.publicId}/${asset.variant}`);
      return null;
    }
    return bytes;
  } catch (error) {
    console.error(`[portraits] ${storage.description} read failed: ${message(error)}`);
    return null;
  }
}
