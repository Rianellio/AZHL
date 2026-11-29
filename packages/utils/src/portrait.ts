/**
 * Site-relative portrait asset path: one leading slash, then segments that never start with "."
 * (no "//host", no "..", no hidden files) and contain no backslash, scheme or query. Mirrors the
 * players_portrait_path_chk constraint (migration 20261126210000_player_registry_hardening), so
 * the database and the renderer agree on what a safe portrait reference is.
 */
export const SAFE_PORTRAIT_PATH = /^(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$/;

export function isSafePortraitPath(value: string | null | undefined): value is string {
  return typeof value === "string" && SAFE_PORTRAIT_PATH.test(value);
}
