/* global process, fetch, AbortSignal, URL, Buffer */
/**
 * Portrait storage (AZHL-004) — the one storage seam shared by the web server (read) and the
 * operator CLI `scripts/portraits.mjs` (write). Plain ESM + JSDoc so both can load it without a
 * build step. Two adapters behind one small interface:
 *
 *   - filesystem: a local directory OUTSIDE the repository (development);
 *   - s3: a PRIVATE S3-compatible bucket (production; AWS S3, Cloudflare R2, MinIO, …), signed
 *     with AWS Signature V4 implemented here on node:crypto — no SDK dependency.
 *
 * Object layout (storage-architecture.md §2/§3/§6): content-addressed, immutable keys
 *   portraits/manifest.json                         import key → { id, profile, avatar }
 *   portraits/{publicId}/{variant}.{hash}.webp      never overwritten; a replacement is a new key
 * The bucket is never public: the web app reads it with credentials and serves portraits only
 * through its publication-gated route (security-architecture.md §17, network isolation).
 */
import { createHash, createHmac } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

// ---------------------------------------------------------------------------------------------
// Asset rules
// ---------------------------------------------------------------------------------------------

export const IMPORT_KEY = /^azhl-p\d{4}$/;
export const PUBLIC_ID = /^[0-9a-f]{24}$/;
export const CONTENT_HASH = /^[0-9a-f]{16}$/;
export const MANIFEST_KEY = "portraits/manifest.json";

/** The only variants a portrait may have, with their exact pixel dimensions. */
export const PORTRAIT_VARIANTS = {
  profile: { width: 800, height: 1000 },
  avatar: { width: 256, height: 256 },
};
/** @type {("profile" | "avatar")[]} */
export const VARIANTS = ["profile", "avatar"];

/** Per-file ceiling — the pipeline's outputs are ~70–120 KB (profile) and ~9–14 KB (avatar). */
export const MAX_VARIANT_BYTES = 300 * 1024;

/**
 * @param {string} publicId
 * @param {"profile" | "avatar"} variant
 * @param {string} hash
 */
export const objectKey = (publicId, variant, hash) =>
  `portraits/${publicId}/${variant}.${hash}.webp`;

/** First 16 hex characters of the SHA-256 — the URL/object version of a variant. @param {Uint8Array} bytes */
export const contentHash = (bytes) => createHash("sha256").update(bytes).digest("hex").slice(0, 16);

/**
 * Pixel size of a WebP file from its RIFF header, or throws if the bytes aren't a complete WebP
 * (wrong magic, truncated file, unknown bitstream).
 * @param {Buffer} bytes
 * @returns {{ width: number, height: number }}
 */
export function readWebpSize(bytes) {
  if (bytes.length < 30) throw new Error("too short to be a WebP file");
  if (bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP")
    throw new Error("not a RIFF/WEBP container");
  if (bytes.readUInt32LE(4) + 8 !== bytes.length)
    throw new Error("RIFF size does not match the file length (truncated or padded file)");
  const chunk = bytes.toString("ascii", 12, 16);
  if (chunk === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a)
      throw new Error("bad VP8 start code");
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f) throw new Error("bad VP8L signature");
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  }
  throw new Error(`unknown WebP bitstream chunk "${chunk}"`);
}

/** Still-image chunks a served portrait may contain. Metadata (EXIF: camera, GPS, capture time;
 * XMP), animation and anything unknown are refused — these are photographs of real people. */
const ALLOWED_WEBP_CHUNKS = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ICCP"]);
/** VP8X feature flags that announce metadata or animation. */
const VP8X_FORBIDDEN_FLAGS = { 0x08: "EXIF metadata", 0x04: "XMP metadata", 0x02: "animation" };

/**
 * Problems with the RIFF chunk structure (empty = a plain still image): every chunk complete,
 * only allowed chunk types, exactly one image bitstream, no metadata/animation flags.
 * @param {Buffer} bytes  already known to be a size-consistent RIFF/WEBP container
 * @returns {string[]}
 */
function webpChunkProblems(bytes) {
  const problems = [];
  let images = 0;
  let offset = 12;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) return ["truncated chunk header"];
    const fourcc = bytes.toString("ascii", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (end > bytes.length) return [`chunk "${fourcc}" runs past the end of the file`];
    if (!ALLOWED_WEBP_CHUNKS.has(fourcc)) problems.push(`forbidden chunk "${fourcc.trim()}"`);
    if (fourcc === "VP8 " || fourcc === "VP8L") images++;
    if (fourcc === "VP8X")
      for (const [bit, what] of Object.entries(VP8X_FORBIDDEN_FLAGS))
        if (bytes[offset + 8] & Number(bit)) problems.push(`declares ${what}`);
    offset = end;
  }
  if (images !== 1) problems.push(`expected exactly one image bitstream, found ${images}`);
  return problems;
}

/**
 * Problems with one variant's bytes (empty = valid): complete still WebP with no metadata, exact
 * size, under the ceiling.
 * @param {Buffer} bytes
 * @param {"profile" | "avatar"} variant
 * @returns {string[]}
 */
export function validateVariant(bytes, variant) {
  const spec = PORTRAIT_VARIANTS[variant];
  const problems = [];
  if (bytes.length > MAX_VARIANT_BYTES)
    problems.push(`${variant}: ${bytes.length} bytes exceeds ${MAX_VARIANT_BYTES}`);
  try {
    const { width, height } = readWebpSize(bytes);
    if (width !== spec.width || height !== spec.height)
      problems.push(`${variant}: ${width}x${height}, expected ${spec.width}x${spec.height}`);
    problems.push(...webpChunkProblems(bytes).map((p) => `${variant}: ${p}`));
  } catch (error) {
    problems.push(`${variant}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return problems;
}

/**
 * @typedef {{ id: string, profile: string, avatar: string }} PortraitEntry
 * @typedef {{ version: 1, portraits: Record<string, PortraitEntry> }} PortraitManifest
 */

/**
 * Parses a stored manifest, keeping only well-formed entries. A public id claimed by more than
 * one import key is dropped for EVERY claimant — with a damaged manifest it is impossible to tell
 * whose photograph the files are, and showing one player another player's face is the one
 * outcome that must never happen. Throws on unparseable JSON.
 * @param {Buffer | string} raw
 * @returns {{ manifest: PortraitManifest, rejected: string[] }}
 */
export function parseManifestStrict(raw) {
  const parsed = JSON.parse(raw.toString());
  const entries = Object.entries(parsed?.portraits ?? {});
  /** @type {Map<string, number>} */
  const idUses = new Map();
  for (const [, entry] of entries) {
    const id = /** @type {{ id?: unknown }} */ (entry ?? {}).id;
    if (typeof id === "string") idUses.set(id, (idUses.get(id) ?? 0) + 1);
  }
  /** @type {Record<string, PortraitEntry>} */
  const portraits = {};
  /** @type {string[]} */
  const rejected = [];
  for (const [key, entry] of entries) {
    const e = /** @type {Partial<PortraitEntry>} */ (entry ?? {});
    if (
      IMPORT_KEY.test(key) &&
      typeof e.id === "string" &&
      PUBLIC_ID.test(e.id) &&
      idUses.get(e.id) === 1 &&
      typeof e.profile === "string" &&
      CONTENT_HASH.test(e.profile) &&
      typeof e.avatar === "string" &&
      CONTENT_HASH.test(e.avatar)
    ) {
      portraits[key] = { id: e.id, profile: e.profile, avatar: e.avatar };
    } else {
      rejected.push(key);
    }
  }
  return { manifest: { version: 1, portraits }, rejected };
}

/**
 * The well-formed part of a stored manifest (see parseManifestStrict).
 * @param {Buffer | string} raw
 * @returns {PortraitManifest}
 */
export function parseManifest(raw) {
  return parseManifestStrict(raw).manifest;
}

/** @param {PortraitManifest} manifest */
export function serializeManifest(manifest) {
  const sorted = Object.fromEntries(
    Object.keys(manifest.portraits)
      .sort()
      .map((key) => [key, manifest.portraits[key]]),
  );
  return `${JSON.stringify({ version: 1, portraits: sorted }, null, 2)}\n`;
}

// ---------------------------------------------------------------------------------------------
// Storage interface
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {object} PortraitStorage
 * @property {"filesystem" | "s3"} kind
 * @property {string} description  where it points (no credentials)
 * @property {(key: string) => Promise<Buffer | null>} get  null when the object doesn't exist
 * @property {(key: string, bytes: Buffer | string, contentType: string) => Promise<void>} put
 * @property {(key: string) => Promise<void>} delete  succeeds when already absent
 * @property {(prefix: string) => Promise<string[]>} list  every key under the prefix
 */

const SAFE_KEY =
  /^portraits\/(?:manifest\.json|[0-9a-f]{24}\/(?:profile|avatar)\.[0-9a-f]{16}\.webp)$/;

/** Every key this module reads or writes; anything else is refused before touching storage. */
function assertKey(/** @type {string} */ key) {
  if (!SAFE_KEY.test(key)) throw new Error(`refusing unexpected storage key "${key}"`);
}

/** The nearest ancestor (or `dir` itself) that contains a `.git` entry, or null. */
function enclosingGitWorkTree(/** @type {string} */ dir) {
  for (let at = dir; ; at = path.dirname(at)) {
    if (existsSync(path.join(at, ".git"))) return at;
    if (path.dirname(at) === at) return null;
  }
}

/**
 * Local directory adapter (development). The directory must be outside the repository.
 * @param {string} root
 * @returns {PortraitStorage}
 */
export function createFilesystemStorage(root) {
  const dir = path.resolve(root);
  const repository = enclosingGitWorkTree(dir);
  if (repository)
    throw new Error(
      `portrait storage directory ${dir} is inside the git work tree ${repository}; ` +
        "it must be outside every repository (a store under apps/web/public would also bypass " +
        "the publication gate)",
    );
  const file = (/** @type {string} */ key) => path.join(dir, ...key.split("/"));
  return {
    kind: "filesystem",
    description: `filesystem:${dir}`,
    async get(key) {
      assertKey(key);
      try {
        return await readFile(file(key));
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
        throw error;
      }
    },
    async put(key, bytes) {
      assertKey(key);
      await mkdir(path.dirname(file(key)), { recursive: true });
      const tmp = `${file(key)}.${process.pid}.tmp`;
      await writeFile(tmp, bytes);
      await rename(tmp, file(key)); // atomic replace (the manifest)
    },
    async delete(key) {
      assertKey(key);
      await rm(file(key), { force: true });
      const parent = path.dirname(file(key));
      if (parent !== path.join(dir, "portraits")) await rmdir(parent).catch(() => undefined); // removes the folder only once it is empty
    },
    async list(prefix) {
      const base = path.join(dir, ...prefix.split("/").filter(Boolean));
      /** @type {string[]} */
      const keys = [];
      const walk = async (/** @type {string} */ at) => {
        let entries;
        try {
          entries = await readdir(at, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const full = path.join(at, entry.name);
          if (entry.isDirectory()) await walk(full);
          // A crashed put can leave "<key>.<pid>.tmp"; never part of the store's contents.
          else if (!entry.name.endsWith(".tmp"))
            keys.push(path.relative(dir, full).split(path.sep).join("/"));
        }
      };
      await walk(base);
      return keys.sort();
    },
  };
}

// --- AWS Signature Version 4 (S3) -------------------------------------------------------------

const sha256Hex = (/** @type {Buffer | string} */ data) =>
  createHash("sha256").update(data).digest("hex");
const hmac = (/** @type {Buffer | string} */ key, /** @type {string} */ data) =>
  createHmac("sha256", key).update(data).digest();

/** RFC 3986 encoding as SigV4 requires (S3: '/' kept in paths). @param {string} value */
function encodeRfc3986(value, keepSlash = false) {
  return encodeURIComponent(value)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(keepSlash ? /%2F/g : /$^/, "/");
}

/**
 * AWS SigV4 `Authorization` header for one request (all `headers` are signed, plus host).
 * Exported for the published AWS test vectors.
 * @param {{ method: string, url: URL, headers: Record<string, string>, payloadHash: string,
 *   region: string, accessKeyId: string, secretAccessKey: string, amzDate: string }} r
 */
export function signV4(r) {
  const date = r.amzDate.slice(0, 8);
  const scope = `${date}/${r.region}/s3/aws4_request`;
  /** @type {Record<string, string>} */
  const all = { host: r.url.host };
  for (const [name, value] of Object.entries(r.headers)) all[name.toLowerCase()] = value.trim();
  const names = Object.keys(all).sort();
  const canonicalQuery = [...r.url.searchParams.entries()]
    .map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)])
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const canonicalRequest = [
    r.method,
    encodeRfc3986(decodeURIComponent(r.url.pathname), true),
    canonicalQuery,
    names.map((n) => `${n}:${all[n]}\n`).join(""),
    names.join(";"),
    r.payloadHash,
  ].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", r.amzDate, scope, sha256Hex(canonicalRequest)].join(
    "\n",
  );
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${r.secretAccessKey}`, date), r.region), "s3"),
    "aws4_request",
  );
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${r.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`;
}

/**
 * Private S3-compatible bucket adapter (production). Path-style addressing
 * (`{endpoint}/{bucket}/{key}`), which AWS S3, Cloudflare R2 and MinIO all accept.
 * @param {{ endpoint: string, region: string, bucket: string, accessKeyId: string,
 *   secretAccessKey: string, timeoutMs?: number }} config
 * @returns {PortraitStorage}
 */
export function createS3Storage(config) {
  const endpoint = new URL(config.endpoint);
  if (endpoint.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(endpoint.hostname))
    throw new Error("portrait storage endpoint must use https (plain http only for localhost)");
  const timeoutMs = config.timeoutMs ?? 5000;

  /**
   * @param {string} method
   * @param {string} key  object key, or "" for bucket-level requests
   * @param {{ body?: Buffer | string, contentType?: string, query?: Record<string, string> }} [options]
   */
  async function send(method, key, options = {}) {
    const url = new URL(endpoint.href);
    url.pathname = `${endpoint.pathname.replace(/\/$/, "")}/${config.bucket}/${key}`;
    for (const [k, v] of Object.entries(options.query ?? {})) url.searchParams.set(k, v);
    const body = options.body ?? "";
    const payloadHash = sha256Hex(body);
    const amzDate = new Date()
      .toISOString()
      .replace(/[-:]/g, "")
      .replace(/\.\d{3}/, "");
    /** @type {Record<string, string>} */
    const headers = { "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
    if (options.contentType) headers["content-type"] = options.contentType;
    const authorization = signV4({
      method,
      url,
      headers,
      payloadHash,
      region: config.region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      amzDate,
    });
    return fetch(url, {
      method,
      headers: { ...headers, authorization },
      body: method === "PUT" ? body : undefined,
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
      // Never follow a redirect: the manifest isn't signed, so a redirecting endpoint must not be
      // able to substitute content.
      redirect: "error",
    });
  }

  const fail = async (/** @type {string} */ what, /** @type {Response} */ res) => {
    const text = await res.text().catch(() => "");
    const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? "";
    throw new Error(`portrait storage ${what} failed: HTTP ${res.status} ${code}`.trim());
  };

  return {
    kind: "s3",
    description: `s3:${endpoint.host}/${config.bucket}`,
    async get(key) {
      assertKey(key);
      const res = await send("GET", key);
      if (res.status === 404) {
        await res.body?.cancel();
        return null;
      }
      if (!res.ok) return fail(`GET ${key}`, res);
      // Bounded reads: a portrait object is ≤ MAX_VARIANT_BYTES, the manifest well under 1 MB.
      const limit = key === MANIFEST_KEY ? 1024 * 1024 : MAX_VARIANT_BYTES;
      if (Number(res.headers.get("content-length") ?? 0) > limit) {
        await res.body?.cancel();
        throw new Error(`portrait storage GET ${key}: object larger than ${limit} bytes`);
      }
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length > limit)
        throw new Error(`portrait storage GET ${key}: object larger than ${limit} bytes`);
      return bytes;
    },
    async put(key, bytes, contentType) {
      assertKey(key);
      const res = await send("PUT", key, { body: bytes, contentType });
      if (!res.ok) return fail(`PUT ${key}`, res);
      await res.body?.cancel();
    },
    async delete(key) {
      assertKey(key);
      const res = await send("DELETE", key);
      if (!res.ok && res.status !== 404) return fail(`DELETE ${key}`, res);
      await res.body?.cancel();
    },
    async list(prefix) {
      /** @type {string[]} */
      const keys = [];
      let token = "";
      do {
        /** @type {Record<string, string>} */
        const query = { "list-type": "2", prefix };
        if (token) query["continuation-token"] = token;
        const res = await send("GET", "", { query });
        if (!res.ok) return fail(`LIST ${prefix}`, res);
        const xml = await res.text();
        for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g))
          keys.push(m[1].replace(/&amp;/g, "&"));
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml)
          ? (/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] ?? "")
          : "";
      } while (token);
      return keys.sort();
    },
  };
}

/**
 * The configured portrait storage, or null when none is configured (→ every player shows the
 * team-themed placeholder). Throws on an incomplete configuration so a misconfiguration is loud.
 *
 *   PORTRAIT_STORAGE=filesystem  PORTRAIT_ASSET_DIR=<dir outside the repo>
 *   PORTRAIT_STORAGE=s3          PORTRAIT_S3_ENDPOINT, PORTRAIT_S3_REGION, PORTRAIT_S3_BUCKET,
 *                                PORTRAIT_S3_ACCESS_KEY_ID, PORTRAIT_S3_SECRET_ACCESS_KEY
 * `PORTRAIT_ASSET_DIR` alone (no PORTRAIT_STORAGE) means filesystem.
 * @param {Record<string, string | undefined>} env
 * @returns {PortraitStorage | null}
 */
export function storageFromEnv(env) {
  const kind = env.PORTRAIT_STORAGE || (env.PORTRAIT_ASSET_DIR ? "filesystem" : "");
  if (!kind || kind === "none") return null;
  if (kind === "filesystem") {
    if (!env.PORTRAIT_ASSET_DIR) throw new Error("PORTRAIT_ASSET_DIR is required for filesystem");
    return createFilesystemStorage(env.PORTRAIT_ASSET_DIR);
  }
  if (kind === "s3") {
    const required = [
      "PORTRAIT_S3_ENDPOINT",
      "PORTRAIT_S3_REGION",
      "PORTRAIT_S3_BUCKET",
      "PORTRAIT_S3_ACCESS_KEY_ID",
      "PORTRAIT_S3_SECRET_ACCESS_KEY",
    ];
    const missing = required.filter((name) => !env[name]);
    if (missing.length) throw new Error(`portrait storage s3: missing ${missing.join(", ")}`);
    return createS3Storage({
      endpoint: /** @type {string} */ (env.PORTRAIT_S3_ENDPOINT),
      region: /** @type {string} */ (env.PORTRAIT_S3_REGION),
      bucket: /** @type {string} */ (env.PORTRAIT_S3_BUCKET),
      accessKeyId: /** @type {string} */ (env.PORTRAIT_S3_ACCESS_KEY_ID),
      secretAccessKey: /** @type {string} */ (env.PORTRAIT_S3_SECRET_ACCESS_KEY),
    });
  }
  throw new Error(`unknown PORTRAIT_STORAGE "${kind}" (expected filesystem, s3 or none)`);
}
