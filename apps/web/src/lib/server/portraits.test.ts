import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  checkStorage,
  copyStorage,
  importPortraits,
  prunePortraits,
  readManifest,
  removePortrait,
} from "../../../scripts/portraits.mjs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fakeChunk, fakeSource, fakeStore, fakeWebp, tempStorage } from "./portrait-fixtures";
import {
  MANIFEST_KEY,
  createS3Storage,
  createFilesystemStorage,
  objectKey,
  readWebpSize,
  validateVariant,
  signV4,
  storageFromEnv,
  type PortraitStorage,
} from "./portrait-storage.mjs";
import {
  MANIFEST_MAX_STALE_MS,
  MANIFEST_TTL_MS,
  findPortraitAsset,
  loadPortraitIndex,
  readPortraitBytes,
  resetPortraitCache,
  resolvePortrait,
} from "./portraits";

const PORTRAIT_ENV = [
  "PORTRAIT_STORAGE",
  "PORTRAIT_ASSET_DIR",
  "PORTRAIT_S3_ENDPOINT",
  "PORTRAIT_S3_REGION",
  "PORTRAIT_S3_BUCKET",
  "PORTRAIT_S3_ACCESS_KEY_ID",
  "PORTRAIT_S3_SECRET_ACCESS_KEY",
] as const;
const savedEnv = Object.fromEntries(PORTRAIT_ENV.map((k) => [k, process.env[k]]));
function useEnv(values: Partial<Record<(typeof PORTRAIT_ENV)[number], string>>) {
  for (const k of PORTRAIT_ENV) delete process.env[k];
  Object.assign(process.env, values);
  resetPortraitCache();
}
afterEach(() => {
  for (const k of PORTRAIT_ENV)
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  resetPortraitCache();
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------------------------
// AWS Signature V4 — the published S3 examples (docs: "Signature Calculations for the
// Authorization Header: Transferring Payload in a Single Chunk").
// ---------------------------------------------------------------------------------------------

describe("signV4", () => {
  const base = {
    region: "us-east-1",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    amzDate: "20130524T000000Z",
  };
  const EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

  it("GET object with a Range header", () => {
    const auth = signV4({
      ...base,
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
      headers: { range: "bytes=0-9", "x-amz-content-sha256": EMPTY, "x-amz-date": base.amzDate },
      payloadHash: EMPTY,
    });
    expect(auth).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, " +
        "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, " +
        "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
  });

  it("GET bucket listing with query parameters", () => {
    const auth = signV4({
      ...base,
      method: "GET",
      url: new URL("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J"),
      headers: { "x-amz-content-sha256": EMPTY, "x-amz-date": base.amzDate },
      payloadHash: EMPTY,
    });
    expect(auth).toMatch(
      /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/,
    );
  });

  it("PUT object with a reserved character in the key", () => {
    const payloadHash = "44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072";
    const auth = signV4({
      ...base,
      method: "PUT",
      url: new URL("https://examplebucket.s3.amazonaws.com/test%24file.text"),
      headers: {
        date: "Fri, 24 May 2013 00:00:00 GMT",
        "x-amz-date": base.amzDate,
        "x-amz-storage-class": "REDUCED_REDUNDANCY",
        "x-amz-content-sha256": payloadHash,
      },
      payloadHash,
    });
    expect(auth).toMatch(
      /Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/,
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Storage contract — the same behaviour from both adapters. The S3 run needs a dedicated,
// disposable test bucket (its portraits/ prefix is wiped before every test):
//   PORTRAIT_TEST_S3_ENDPOINT, PORTRAIT_TEST_S3_REGION, PORTRAIT_TEST_S3_BUCKET,
//   PORTRAIT_TEST_S3_ACCESS_KEY_ID, PORTRAIT_TEST_S3_SECRET_ACCESS_KEY
// ---------------------------------------------------------------------------------------------

const s3TestConfig = process.env.PORTRAIT_TEST_S3_BUCKET
  ? {
      endpoint: process.env.PORTRAIT_TEST_S3_ENDPOINT!,
      region: process.env.PORTRAIT_TEST_S3_REGION!,
      bucket: process.env.PORTRAIT_TEST_S3_BUCKET,
      accessKeyId: process.env.PORTRAIT_TEST_S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.PORTRAIT_TEST_S3_SECRET_ACCESS_KEY!,
    }
  : null;

async function wipe(storage: PortraitStorage) {
  for (const key of await storage.list("portraits/")) await storage.delete(key);
}

const adapters: [string, () => Promise<PortraitStorage>, boolean][] = [
  ["filesystem", async () => tempStorage().storage, true],
  [
    "s3",
    async () => {
      const storage = createS3Storage(s3TestConfig!);
      await wipe(storage);
      return storage;
    },
    s3TestConfig !== null,
  ],
];

for (const [name, make, enabled] of adapters) {
  describe.skipIf(!enabled)(`portrait storage contract: ${name}`, () => {
    let storage: PortraitStorage;
    beforeEach(async () => {
      storage = await make();
    });

    it("stores content-addressed objects under a random public id, never the import key", async () => {
      const { manifest } = await fakeStore(["azhl-p0005", "azhl-p0007"], { storage });
      const a = manifest.portraits["azhl-p0005"]!;
      const b = manifest.portraits["azhl-p0007"]!;
      expect(a.id).toMatch(/^[0-9a-f]{24}$/);
      expect(a.id).not.toBe(b.id);
      const keys = await storage.list("portraits/");
      expect(keys).toEqual(
        [
          MANIFEST_KEY,
          objectKey(a.id, "profile", a.profile),
          objectKey(a.id, "avatar", a.avatar),
          objectKey(b.id, "profile", b.profile),
          objectKey(b.id, "avatar", b.avatar),
        ].sort(),
      );
      expect(keys.filter((k) => k !== MANIFEST_KEY).join()).not.toMatch(/azhl-p/);
      expect((await checkStorage(storage)).problems).toEqual([]);
    });

    it("replacement keeps the id and new immutable objects; superseded ones wait for --prune", async () => {
      const { manifest } = await fakeStore(["azhl-p0005"], { storage });
      const before = manifest.portraits["azhl-p0005"]!;
      const after = (
        await importPortraits({
          storage,
          source: fakeSource(["azhl-p0005"], 7),
          keys: ["azhl-p0005"],
        })
      ).portraits["azhl-p0005"]!;
      expect(after.id).toBe(before.id);
      expect(after.profile).not.toBe(before.profile);
      // Old URLs keep working for servers that still hold the previous manifest…
      expect(await storage.get(objectKey(before.id, "profile", before.profile))).not.toBeNull();
      const check = await checkStorage(storage);
      expect(check.problems).toEqual([]);
      expect(check.unreferenced.sort()).toEqual(
        [
          objectKey(before.id, "profile", before.profile),
          objectKey(before.id, "avatar", before.avatar),
        ].sort(),
      );
      // …until the operator prunes them.
      expect((await prunePortraits(storage)).length).toBe(2);
      expect(await storage.get(objectKey(before.id, "profile", before.profile))).toBeNull();
      expect(await storage.get(objectKey(after.id, "profile", after.profile))).not.toBeNull();
      expect(await checkStorage(storage)).toMatchObject({ problems: [], unreferenced: [] });
    });

    it("refuses to write over a manifest with malformed or conflicting entries", async () => {
      const { manifest } = await fakeStore(["azhl-p0005"], { storage });
      const good = manifest.portraits["azhl-p0005"]!;
      const damaged = JSON.stringify({
        version: 1,
        portraits: { "azhl-p0005": good, "azhl-p0006": { id: "nope", profile: "x", avatar: "y" } },
      });
      await storage.put(MANIFEST_KEY, damaged, "application/json");
      await expect(
        importPortraits({ storage, source: fakeSource(["azhl-p0007"]), keys: ["azhl-p0007"] }),
      ).rejects.toThrow(/malformed or conflicting entries: azhl-p0006/);
      await expect(removePortrait({ storage, key: "azhl-p0005" })).rejects.toThrow(/azhl-p0006/);
      expect((await storage.get(MANIFEST_KEY))!.toString()).toBe(damaged);
      expect((await checkStorage(storage)).problems.join()).toMatch(/azhl-p0006/);
    });

    it("rejects wrong sizes, non-registry keys and partial sources without writing", async () => {
      await fakeStore(["azhl-p0005"], { storage });
      const snapshot = (await storage.get(MANIFEST_KEY))!.toString();
      const wrong = fakeSource(["azhl-p0006"]);
      writeFileSync(path.join(wrong, "azhl-p0006", "avatar.webp"), fakeWebp(300, 300));
      await expect(
        importPortraits({ storage, source: wrong, keys: ["azhl-p0006"] }),
      ).rejects.toThrow(/300x300, expected 256x256/);
      await expect(
        importPortraits({
          storage,
          source: fakeSource(["Ismail_Yusifli"]),
          keys: ["Ismail_Yusifli"],
        }),
      ).rejects.toThrow(/not registry import keys/);
      await expect(
        importPortraits({ storage, source: fakeSource([]), keys: ["azhl-p0008"] }),
      ).rejects.toThrow(/missing/);
      expect((await storage.get(MANIFEST_KEY))!.toString()).toBe(snapshot);
      expect((await storage.list("portraits/")).length).toBe(3);
    });

    it("withdrawal removes the manifest entry and every object, superseded versions included", async () => {
      await fakeStore(["azhl-p0005"], { storage });
      await importPortraits({
        storage,
        source: fakeSource(["azhl-p0005"], 3),
        keys: ["azhl-p0005"],
      });
      await removePortrait({ storage, key: "azhl-p0005" });
      expect((await readManifest(storage)).portraits).toEqual({});
      expect(await storage.list("portraits/")).toEqual([MANIFEST_KEY]);
    });

    it("check reports missing, corrupted and unreferenced objects", async () => {
      const { manifest } = await fakeStore(["azhl-p0005", "azhl-p0007"], { storage });
      const a = manifest.portraits["azhl-p0005"]!;
      const b = manifest.portraits["azhl-p0007"]!;
      await storage.delete(objectKey(a.id, "avatar", a.avatar));
      await storage.put(
        objectKey(b.id, "profile", b.profile),
        fakeWebp(800, 1000, 99),
        "image/webp",
      );
      await storage.put(
        objectKey(b.id, "profile", "0123456789abcdef"),
        fakeWebp(800, 1000),
        "image/webp",
      );
      const { problems, unreferenced } = await checkStorage(storage);
      expect(problems.join("\n")).toMatch(/azhl-p0005: avatar object missing/);
      expect(problems.join("\n")).toMatch(/azhl-p0007: profile does not match its hash/);
      expect(unreferenced).toEqual([objectKey(b.id, "profile", "0123456789abcdef")]);
    });

    it("refuses any key outside the portrait layout", async () => {
      for (const key of [
        "../secrets.txt",
        "portraits/../../x",
        "other/file.webp",
        "portraits/azhl-p0005/profile.webp",
      ])
        await expect(storage.get(key)).rejects.toThrow(/unexpected storage key/);
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Server-side resolution (lib/server/portraits.ts)
// ---------------------------------------------------------------------------------------------

describe("portrait resolution on the server", () => {
  it("resolves opaque, content-versioned URLs for the player's own key only", async () => {
    const { dir, manifest } = await fakeStore(["azhl-p0005", "azhl-p0007"]);
    useEnv({ PORTRAIT_STORAGE: "filesystem", PORTRAIT_ASSET_DIR: dir! });
    const index = await loadPortraitIndex();
    const own = manifest.portraits["azhl-p0005"]!;
    const urls = resolvePortrait(index, "azhl-p0005", null);
    expect(urls).toEqual({
      portraitUrl: `/portraits/${own.id}/profile.${own.profile}.webp`,
      avatarUrl: `/portraits/${own.id}/avatar.${own.avatar}.webp`,
    });
    expect(JSON.stringify(urls)).not.toMatch(/azhl-p/);
    expect(resolvePortrait(index, "azhl-p0009", null)).toEqual({
      portraitUrl: null,
      avatarUrl: null,
    });
  });

  it("falls back to a safe stored path, then nothing", async () => {
    useEnv({});
    const index = await loadPortraitIndex();
    expect(resolvePortrait(index, "azhl-p0005", null)).toEqual({
      portraitUrl: null,
      avatarUrl: null,
    });
    expect(resolvePortrait(index, "azhl-p0005", "/media/stored.webp")).toEqual({
      portraitUrl: "/media/stored.webp",
      avatarUrl: "/media/stored.webp",
    });
    for (const unsafe of ["https://evil.example/x.webp", "//host/x.webp", "/a/../b.webp", ""])
      expect(resolvePortrait(index, null, unsafe)).toEqual({ portraitUrl: null, avatarUrl: null });
  });

  it("finds an asset only for the current id + variant + hash", async () => {
    const { dir, manifest } = await fakeStore(["azhl-p0005"]);
    useEnv({ PORTRAIT_ASSET_DIR: dir! });
    const { id, profile, avatar } = manifest.portraits["azhl-p0005"]!;
    expect(await findPortraitAsset(id, `avatar.${avatar}.webp`)).toEqual({
      importKey: "azhl-p0005",
      variant: "avatar",
      hash: avatar,
      publicId: id,
    });
    for (const [publicId, file] of [
      [id, `avatar.${profile}.webp`],
      [id, "avatar.0000000000000000.webp"],
      [id, "avatar.webp"],
      [id, "../manifest.json"],
      ["azhl-p0005", `avatar.${avatar}.webp`],
      ["..", `avatar.${avatar}.webp`],
    ])
      expect(await findPortraitAsset(publicId!, file!)).toBeNull();
  });

  it("never serves a missing or corrupted object", async () => {
    const { dir, storage, manifest } = await fakeStore(["azhl-p0005", "azhl-p0007"]);
    useEnv({ PORTRAIT_ASSET_DIR: dir! });
    const a = manifest.portraits["azhl-p0005"]!;
    const b = manifest.portraits["azhl-p0007"]!;
    const asset = (id: string, variant: "profile" | "avatar", hash: string) => ({
      publicId: id,
      variant,
      hash,
    });
    expect(await readPortraitBytes(asset(a.id, "avatar", a.avatar))).not.toBeNull();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await storage.delete(objectKey(a.id, "avatar", a.avatar));
    expect(await readPortraitBytes(asset(a.id, "avatar", a.avatar))).toBeNull();
    // Same file name, different bytes (bit rot / tampering): refused.
    writeFileSync(
      path.join(dir!, "portraits", b.id, `profile.${b.profile}.webp`),
      fakeWebp(800, 1000, 42),
    );
    expect(await readPortraitBytes(asset(b.id, "profile", b.profile))).toBeNull();
    // A truncated object is refused as well.
    const avatarFile = path.join(dir!, "portraits", b.id, `avatar.${b.avatar}.webp`);
    writeFileSync(avatarFile, readFileSync(avatarFile).subarray(0, 20));
    expect(await readPortraitBytes(asset(b.id, "avatar", b.avatar))).toBeNull();
  });

  it("refreshes a stale manifest in the background and then drops a withdrawn portrait", async () => {
    const { dir, storage } = await fakeStore(["azhl-p0005"]);
    useEnv({ PORTRAIT_ASSET_DIR: dir! });
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const url = resolvePortrait(await loadPortraitIndex(), "azhl-p0005", null).avatarUrl;
    expect(url).not.toBeNull();
    await removePortrait({ storage, key: "azhl-p0005" });
    // Within the TTL the cached manifest is used — but the objects are gone, so nothing is served.
    const [, , id, file] = url!.split("/");
    const asset = await findPortraitAsset(id!, file!);
    expect(asset).not.toBeNull();
    expect(await readPortraitBytes(asset!)).toBeNull();
    // After the TTL: the stale manifest answers once while one refresh runs, then it's gone.
    now += MANIFEST_TTL_MS + 1;
    await loadPortraitIndex();
    await vi.waitFor(async () =>
      expect(resolvePortrait(await loadPortraitIndex(), "azhl-p0005", null).avatarUrl).toBeNull(),
    );
  });

  it("keeps the last good manifest through an outage, but never beyond its max staleness", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { dir } = await fakeStore(["azhl-p0005"]);
    useEnv({ PORTRAIT_ASSET_DIR: dir! });
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    expect((await loadPortraitIndex()).byKey.has("azhl-p0005")).toBe(true);
    rmSync(path.join(dir!, "portraits", "manifest.json")); // storage "loses" the manifest
    rmSync(path.join(dir!, "portraits"), { recursive: true, force: true });
    // Simulate an unreadable store: a directory where the manifest file should be.
    mkdirSync(path.join(dir!, "portraits", "manifest.json"), { recursive: true });
    now += MANIFEST_TTL_MS + 1;
    // Stale but within bounds: still answered immediately from the last good manifest.
    expect((await loadPortraitIndex()).byKey.has("azhl-p0005")).toBe(true);
    await vi.waitFor(() => expect(errors).toHaveBeenCalled());
    // Beyond the max staleness: no portraits at all (fail safe), and no waiting during back-off.
    now += MANIFEST_MAX_STALE_MS;
    expect((await loadPortraitIndex()).byKey.size).toBe(0);
  });

  it("fails safe — placeholders, no exception — when storage is unavailable or broken", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Unreachable private bucket.
    useEnv({
      PORTRAIT_STORAGE: "s3",
      PORTRAIT_S3_ENDPOINT: "http://127.0.0.1:9",
      PORTRAIT_S3_REGION: "us-east-1",
      PORTRAIT_S3_BUCKET: "azhl-portraits",
      PORTRAIT_S3_ACCESS_KEY_ID: "AKIDLOGCHECK",
      PORTRAIT_S3_SECRET_ACCESS_KEY: "s3cr3t-must-never-be-logged",
    });
    expect((await loadPortraitIndex()).byKey.size).toBe(0);
    expect(await findPortraitAsset("0".repeat(24), `avatar.${"0".repeat(16)}.webp`)).toBeNull();
    // Incomplete configuration.
    useEnv({ PORTRAIT_STORAGE: "s3", PORTRAIT_S3_BUCKET: "azhl-portraits" });
    expect((await loadPortraitIndex()).byKey.size).toBe(0);
    // Unknown storage kind.
    useEnv({ PORTRAIT_STORAGE: "ftp" });
    expect((await loadPortraitIndex()).byKey.size).toBe(0);
    // Unparseable manifest.
    const { dir, storage } = tempStorage();
    await storage.put(MANIFEST_KEY, "{ not json", "application/json");
    useEnv({ PORTRAIT_ASSET_DIR: dir });
    expect((await loadPortraitIndex()).byKey.size).toBe(0);
    expect(errors).toHaveBeenCalled();
    // No credentials or secrets in what was logged.
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(
      /s3cr3t-must-never-be-logged|AKIDLOGCHECK/,
    );
  });

  it("drops malformed entries and keeps the valid ones", async () => {
    const { dir, storage, manifest } = await fakeStore(["azhl-p0005", "azhl-p0007"]);
    const good = manifest.portraits["azhl-p0005"]!;
    await storage.put(
      MANIFEST_KEY,
      JSON.stringify({
        version: 1,
        portraits: {
          ...manifest.portraits,
          "azhl-p0008": { id: "../../etc", profile: good.profile, avatar: good.avatar },
          "azhl-p0009": { id: "a".repeat(24), profile: "short", avatar: good.avatar },
          "Ismail Yusifli": { id: "b".repeat(24), profile: good.profile, avatar: good.avatar },
        },
      }),
      "application/json",
    );
    useEnv({ PORTRAIT_ASSET_DIR: dir! });
    expect([...(await loadPortraitIndex()).byKey.keys()].sort()).toEqual([
      "azhl-p0005",
      "azhl-p0007",
    ]);
  });

  it("never shows one player another player's photo when a public id is duplicated", async () => {
    for (const order of [
      ["azhl-p0004", "azhl-p0005"], // the impostor sorts first
      ["azhl-p0005", "azhl-p0006"], // the owner sorts first
    ]) {
      const { dir, storage, manifest } = await fakeStore(["azhl-p0005"]);
      const owner = manifest.portraits["azhl-p0005"]!;
      const other = order.find((k) => k !== "azhl-p0005")!;
      await storage.put(
        MANIFEST_KEY,
        JSON.stringify({ version: 1, portraits: { ...manifest.portraits, [other]: owner } }),
        "application/json",
      );
      useEnv({ PORTRAIT_ASSET_DIR: dir! });
      const index = await loadPortraitIndex();
      for (const key of order)
        expect(resolvePortrait(index, key, null)).toEqual({ portraitUrl: null, avatarUrl: null });
      expect(await findPortraitAsset(owner.id, `avatar.${owner.avatar}.webp`)).toBeNull();
    }
  });
});

describe("filesystem adapter housekeeping", () => {
  it("removes emptied portrait folders and ignores crash leftovers when listing", async () => {
    const { dir, storage, manifest } = await fakeStore(["azhl-p0005"]);
    const { id } = manifest.portraits["azhl-p0005"]!;
    writeFileSync(path.join(dir!, "portraits", id, "avatar.webp.123.tmp"), "partial");
    expect((await storage.list("portraits/")).some((k) => k.endsWith(".tmp"))).toBe(false);
    rmSync(path.join(dir!, "portraits", id, "avatar.webp.123.tmp"));
    await removePortrait({ storage, key: "azhl-p0005" });
    expect(readdirSync(path.join(dir!, "portraits"))).toEqual(["manifest.json"]);
  });
});

describe("storageFromEnv", () => {
  it("selects the adapter and refuses insecure or incomplete configurations", () => {
    expect(storageFromEnv({})).toBeNull();
    expect(storageFromEnv({ PORTRAIT_STORAGE: "none", PORTRAIT_ASSET_DIR: "/x" })).toBeNull();
    expect(storageFromEnv({ PORTRAIT_ASSET_DIR: "/x" })!.kind).toBe("filesystem");
    const s3 = {
      PORTRAIT_STORAGE: "s3",
      PORTRAIT_S3_ENDPOINT: "https://acct.r2.cloudflarestorage.com",
      PORTRAIT_S3_REGION: "auto",
      PORTRAIT_S3_BUCKET: "azhl-portraits",
      PORTRAIT_S3_ACCESS_KEY_ID: "id",
      PORTRAIT_S3_SECRET_ACCESS_KEY: "secret",
    };
    const storage = storageFromEnv(s3)!;
    expect(storage.kind).toBe("s3");
    expect(storage.description).not.toMatch(/secret|id@/);
    expect(() =>
      storageFromEnv({ ...s3, PORTRAIT_S3_ENDPOINT: "http://storage.example.com" }),
    ).toThrow(/https/);
    expect(() => storageFromEnv({ ...s3, PORTRAIT_S3_SECRET_ACCESS_KEY: "" })).toThrow(
      /PORTRAIT_S3_SECRET_ACCESS_KEY/,
    );
  });
});

describe("copyStorage", () => {
  it("copies a store keeping every public id and hash", async () => {
    const { storage: from, manifest } = await fakeStore(["azhl-p0005", "azhl-p0007"]);
    const { storage: to } = tempStorage();
    await copyStorage({ from, to });
    expect(await readManifest(to)).toEqual(manifest);
    expect((await checkStorage(to)).problems).toEqual([]);
  });
});

describe("validateVariant — still images only, no metadata", () => {
  it("accepts a plain still image", () => {
    expect(validateVariant(fakeWebp(256, 256), "avatar")).toEqual([]);
  });

  it("refuses EXIF/XMP metadata, animation, unknown chunks and missing image data", () => {
    const exif = fakeChunk("EXIF", Buffer.from("GPSLatitude=40.4093;GPSLongitude=49.8671"));
    const cases: [Buffer, RegExp][] = [
      [fakeWebp(256, 256, 0, { vp8xFlags: 0x08, extraChunks: [exif] }), /EXIF metadata/],
      [fakeWebp(256, 256, 0, { extraChunks: [exif] }), /forbidden chunk "EXIF"/],
      [fakeWebp(256, 256, 0, { vp8xFlags: 0x04 }), /XMP metadata/],
      [fakeWebp(256, 256, 0, { extraChunks: [fakeChunk("XMP ", Buffer.from("<x/>"))] }), /"XMP"/],
      [fakeWebp(256, 256, 0, { vp8xFlags: 0x02 }), /animation/],
      [fakeWebp(256, 256, 0, { extraChunks: [fakeChunk("ANMF", Buffer.alloc(16))] }), /"ANMF"/],
      [
        fakeWebp(256, 256, 0, {
          extraChunks: [fakeChunk("VP8L", Buffer.from([0x2f, 0, 0, 0, 0]))],
        }),
        /exactly one image bitstream, found 2/,
      ],
    ];
    for (const [bytes, problem] of cases)
      expect(validateVariant(bytes, "avatar").join("; ")).toMatch(problem);
  });

  it("refuses to import a portrait that carries metadata", async () => {
    const { storage } = tempStorage();
    const source = fakeSource(["azhl-p0005"]);
    writeFileSync(
      path.join(source, "azhl-p0005", "profile.webp"),
      fakeWebp(800, 1000, 0, {
        vp8xFlags: 0x08,
        extraChunks: [fakeChunk("EXIF", Buffer.alloc(8))],
      }),
    );
    await expect(importPortraits({ storage, source, keys: ["azhl-p0005"] })).rejects.toThrow(
      /EXIF/,
    );
    expect(await storage.list("portraits/")).toEqual([]);
  });
});

describe("storage safety rails", () => {
  it("refuses a filesystem store inside a git work tree (e.g. apps/web/public)", () => {
    const repo = mkdtempSync(path.join(tmpdir(), "azhl-fake-repo-"));
    mkdirSync(path.join(repo, ".git"));
    const inside = path.join(repo, "apps", "web", "public", "portraits-store");
    expect(() => createFilesystemStorage(inside)).toThrow(/inside the git work tree/);
    expect(() => storageFromEnv({ PORTRAIT_ASSET_DIR: inside })).toThrow(/git work tree/);
    expect(() => createFilesystemStorage(repo)).toThrow(/git work tree/);
    // Outside any repository (the normal case) is fine.
    expect(createFilesystemStorage(mkdtempSync(path.join(tmpdir(), "azhl-store-"))).kind).toBe(
      "filesystem",
    );
  });

  async function stub(
    handler: (url: string) => { status: number; headers?: Record<string, string>; body?: string },
  ) {
    const server: Server = createServer((req, res) => {
      const r = handler(req.url ?? "");
      res.writeHead(r.status, r.headers ?? {});
      res.end(r.body ?? "");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const storage = createS3Storage({
      endpoint: `http://127.0.0.1:${port}`,
      region: "us-east-1",
      bucket: "azhl-portraits",
      accessKeyId: "id",
      secretAccessKey: "secret",
    });
    return { storage, close: () => new Promise<void>((r) => server.close(() => r())) };
  }

  it("never follows a storage redirect", async () => {
    const { storage, close } = await stub(() => ({
      status: 302,
      headers: { location: "http://127.0.0.1:9/evil/manifest.json" },
    }));
    try {
      await expect(storage.get(MANIFEST_KEY)).rejects.toThrow();
    } finally {
      await close();
    }
  });

  it("refuses oversized storage responses", async () => {
    const { storage, close } = await stub(() => ({
      status: 200,
      headers: { "content-length": String(400 * 1024) },
      body: "x".repeat(400 * 1024),
    }));
    try {
      await expect(
        storage.get(objectKey("0".repeat(24), "avatar", "0".repeat(16))),
      ).rejects.toThrow(/larger than/);
    } finally {
      await close();
    }
  });

  it("withdrawal keeps deleting past a failed deletion, and --prune finishes the job", async () => {
    const { storage, manifest } = await fakeStore(["azhl-p0005"]);
    const { id, profile, avatar } = manifest.portraits["azhl-p0005"]!;
    let failOnce = true;
    const flaky: PortraitStorage = {
      ...storage,
      delete: async (key) => {
        if (failOnce && key.includes("profile")) {
          failOnce = false;
          throw new Error("network down");
        }
        return storage.delete(key);
      },
    };
    await expect(removePortrait({ storage: flaky, key: "azhl-p0005" })).rejects.toThrow(
      /re-run with --prune[\s\S]*network down/,
    );
    // Out of the manifest already; the avatar was still deleted.
    expect((await readManifest(storage)).portraits).toEqual({});
    expect(await storage.get(objectKey(id, "avatar", avatar))).toBeNull();
    expect(await storage.get(objectKey(id, "profile", profile))).not.toBeNull();
    expect(await prunePortraits(storage)).toEqual([objectKey(id, "profile", profile)]);
    expect(await storage.list("portraits/")).toEqual([MANIFEST_KEY]);
  });
});

describe("readWebpSize", () => {
  it("reads the size and rejects truncated, padded and non-WebP files", () => {
    const sample = fakeWebp(256, 256);
    expect(readWebpSize(sample)).toEqual({ width: 256, height: 256 });
    expect(() => readWebpSize(sample.subarray(0, sample.length - 1))).toThrow();
    expect(() => readWebpSize(Buffer.concat([sample, Buffer.alloc(4)]))).toThrow(/RIFF size/);
    expect(() => readWebpSize(Buffer.from("not an image at all, just some text"))).toThrow();
  });
});
