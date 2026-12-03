import { findPortraitAsset, readPortraitBytes } from "@/lib/server/portraits";
import { isPortraitPublic } from "@/lib/server/services/player.service";

// Every request re-checks the publication gate (never prerendered or cached by the framework).
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Official portrait delivery (AZHL-004). Serves a portrait only when the URL's opaque public id,
 * variant and current content hash match the portrait manifest AND the player is publicly
 * visible right now (published roster, active, on it) — checked before storage is even read —
 * and the stored bytes still hash to the URL's version. Maintenance, archival, withdrawal, a
 * superseded version, a missing or corrupted object and a storage outage all give the same 404.
 *
 * Caching: content-versioned URLs, but access is revocable, so responses are cacheable for only
 * 60 s and only by the browser (`private`). Portraits never pass through the image optimizer (its cache would
 * outlive a withdrawal; next.config.mjs `images.localPatterns` refuses /portraits). Removing the
 * objects stops this route at once; with the 30 s manifest TTL and the 60 s HTTP cache, an
 * unpublished or withdrawn portrait is gone from every cache within ~90 s. See
 * .claude/player-registry.md §Portraits.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; file: string }> },
): Promise<Response> {
  const { id, file } = await params;
  const asset = await findPortraitAsset(id, file);
  if (!asset || !(await isPortraitPublic(asset.importKey))) return notFound();
  // Always read (and re-verify) the object: no 304 shortcut, so deleting the objects stops
  // delivery at once even while a server still holds the previous manifest.
  const bytes = await readPortraitBytes(asset);
  if (!bytes) return notFound();
  return new Response(new Uint8Array(bytes), {
    headers: {
      "Content-Type": "image/webp",
      "Content-Length": String(bytes.length),
      // private: no shared cache (corporate proxy, a CDN in front of the host) may keep a copy
      // beyond the browser's 60 s; noindex: search engines must not keep withdrawn photos.
      "Cache-Control": "private, max-age=60, must-revalidate",
      "X-Robots-Tag": "noindex, noimageindex",
    },
  });
}

function notFound(): Response {
  return new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" },
  });
}
