import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { importPortraits } from "../../../scripts/portraits.mjs";
import {
  createFilesystemStorage,
  type PortraitManifest,
  type PortraitStorage,
} from "./portrait-storage.mjs";

const chunk = (fourcc: string, payload: Buffer): Buffer => {
  const header = Buffer.alloc(8);
  header.write(fourcc, 0, "ascii");
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload, Buffer.alloc(payload.length % 2)]);
};

/**
 * Test-only: a minimal, structurally complete WebP of the given size — a VP8X canvas chunk plus a
 * VP8L bitstream header (no real pixels; nothing decodes it). `salt` changes the bytes (and so the
 * content hash) without changing the dimensions. `vp8xFlags` / `extraChunks` build the metadata
 * and animation cases the validator must refuse.
 */
export function fakeWebp(
  width: number,
  height: number,
  salt = 0,
  { vp8xFlags = 0, extraChunks = [] }: { vp8xFlags?: number; extraChunks?: Buffer[] } = {},
): Buffer {
  const vp8x = Buffer.alloc(10);
  vp8x[0] = vp8xFlags;
  vp8x.writeUIntLE(salt & 0xffffff, 1, 3); // reserved bits: ignored by decoders
  vp8x.writeUIntLE(width - 1, 4, 3);
  vp8x.writeUIntLE(height - 1, 7, 3);
  const vp8l = Buffer.alloc(5);
  vp8l[0] = 0x2f;
  vp8l.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  const body = Buffer.concat([chunk("VP8X", vp8x), chunk("VP8L", vp8l), ...extraChunks]);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, "ascii");
  return Buffer.concat([header, body]);
}

/** Test-only: a RIFF chunk, e.g. an EXIF block to embed with fakeWebp's `extraChunks`. */
export const fakeChunk = chunk;

/** Test-only: writes pipeline-style source folders for `keys` (fictional images). */
export function fakeSource(keys: string[], salt = 0): string {
  const source = mkdtempSync(path.join(tmpdir(), "azhl-portrait-src-"));
  for (const key of keys) {
    mkdirSync(path.join(source, key));
    writeFileSync(path.join(source, key, "profile.webp"), fakeWebp(800, 1000, salt));
    writeFileSync(path.join(source, key, "avatar.webp"), fakeWebp(256, 256, salt + 1));
  }
  return source;
}

/** Test-only: a fresh filesystem portrait storage (outside the repository). */
export function tempStorage(): { dir: string; storage: PortraitStorage } {
  const dir = mkdtempSync(path.join(tmpdir(), "azhl-portrait-store-"));
  return { dir, storage: createFilesystemStorage(dir) };
}

/** Test-only: fictional portraits for `keys` imported into `storage` (default: a fresh one). */
export async function fakeStore(
  keys: string[],
  target: { dir?: string; storage: PortraitStorage } = tempStorage(),
): Promise<{ dir: string | undefined; storage: PortraitStorage; manifest: PortraitManifest }> {
  const manifest = await importPortraits({
    storage: target.storage,
    source: fakeSource(keys),
    keys,
  });
  return { dir: target.dir, storage: target.storage, manifest };
}
