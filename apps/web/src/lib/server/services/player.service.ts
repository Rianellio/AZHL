import { prisma } from "@/lib/server/db";
import type { PlayerProfileDTO, PlayerSummaryDTO, TeamSummaryDTO } from "@azhl/types";
import type { Team } from "@azhl/database";
import { compareRosterOrder } from "@/lib/roster";
import { getCurrentSeason } from "@/lib/server/services/season.service";
import { loadPortraitIndex, resolvePortrait, type PortraitIndex } from "@/lib/server/portraits";
import type { SkaterStatLine } from "@/lib/player-stats";
import {
  loadRegularSeasonPlayerStats,
  type PlayerStatsIndex,
} from "@/lib/server/services/statistics.service";

/**
 * Public roster reads. The season `RosterMembership` is the single source of truth for team,
 * number, position and line (the deprecated `players.teamId/jerseyNumber/position` columns are
 * never read). Archived players are invisible everywhere: lists, team pages and direct profile
 * URLs (→ not found). Provisional jersey numbers are stripped here, on the server, and private
 * biography columns are never even selected — so they can't reach RSC payloads or bundles.
 *
 * Publication gate: before any roster query, the season's publication state is read. Unless it
 * is PUBLISHED, every roster read returns `{ available: false }` and pages render the
 * intentional maintenance state — never an empty roster presented as the official one. A
 * missing table/row (application deployed ahead of the migration) or any read error counts as
 * maintenance, so the gate works before incompatible queries can run.
 *
 * Deliberately uncached (no Data Cache, and the routes are dynamic): a published roster change,
 * an archival or a maintenance switch is visible on the next request. See
 * .claude/player-registry.md §Publication.
 *
 * AZHL-003: every DTO carries the player's regular-season line derived from PUBLISHED match
 * protocols (`seasonStats`, null = not available), and the profile carries height/weight only
 * through the consent-gated `public_player_measurements` view — the players columns themselves
 * are never selected here.
 */

export type RosterRead<T> = { available: true; data: T } | { available: false };

function toTeamSummary(team: Team): TeamSummaryDTO {
  return {
    id: team.id,
    name: team.name,
    slug: team.slug,
    abbreviation: team.abbreviation,
    colors: {
      primary: team.colorPrimary,
      secondary: team.colorSecondary,
      accent: team.colorAccent,
    },
    logoUrl: team.logoUrl,
  };
}

export interface PlayerWithTeamDTO extends PlayerSummaryDTO {
  team: TeamSummaryDTO;
  /** Regular-season line from published protocols; null = not available. */
  seasonStats: SkaterStatLine | null;
}

/** Published measurements (consent recorded); each value null when not stored. */
export interface PublicMeasurements {
  heightCm: number | null;
  weightKg: number | null;
}

export interface PlayerProfileWithTeamDTO extends PlayerProfileDTO {
  team: TeamSummaryDTO;
  seasonStats: SkaterStatLine | null;
  /** null unless the player's latest measurement consent is GRANTED. */
  measurements: PublicMeasurements | null;
}

/** Public columns only. Biography (birthDate, birthYear, ageDisplayAuthorized) and archive
 * metadata are never loaded into the web process. The import key is read only to resolve the
 * player's official portrait (lib/server/portraits.ts) and is never copied into a DTO. */
const ROSTER_SELECT = {
  teamId: true,
  jerseyNumber: true,
  jerseyNumberStatus: true,
  position: true,
  line: true,
  rosterStatus: true,
  player: {
    select: { id: true, importKey: true, fullName: true, shoots: true, portraitUrl: true },
  },
  team: true,
} as const;

type MembershipRow = {
  teamId: string;
  jerseyNumber: number | null;
  jerseyNumberStatus: "PROVISIONAL" | "CONFIRMED" | null;
  position: PlayerSummaryDTO["position"];
  line: number | null;
  rosterStatus: PlayerSummaryDTO["rosterStatus"];
  player: {
    id: string;
    importKey: string | null;
    fullName: string;
    shoots: PlayerSummaryDTO["shoots"];
    portraitUrl: string | null;
  };
  team: Team;
};

function toPlayerWithTeamDTO(
  m: MembershipRow,
  portraits: PortraitIndex,
  stats: PlayerStatsIndex,
): PlayerWithTeamDTO {
  return {
    id: m.player.id,
    fullName: m.player.fullName,
    teamId: m.teamId,
    // A provisional number is never presented as official.
    jerseyNumber: m.jerseyNumberStatus === "CONFIRMED" ? m.jerseyNumber : null,
    position: m.position,
    line: m.line,
    rosterStatus: m.rosterStatus,
    shoots: m.player.shoots,
    ...resolvePortrait(portraits, m.player.importKey, m.player.portraitUrl),
    team: toTeamSummary(m.team),
    seasonStats: stats.lineFor(m.player.id, m.teamId),
  };
}

const VISIBLE_PLAYER = { status: "ACTIVE" } as const;

function sortRoster(players: PlayerWithTeamDTO[]): PlayerWithTeamDTO[] {
  return players.sort((a, b) => a.team.name.localeCompare(b.team.name) || compareRosterOrder(a, b));
}

/**
 * Pre-publication verification only: a non-production deployment with
 * ROSTER_PUBLICATION_PREVIEW=1 renders the unpublished roster so operators can check HTML/RSC
 * before publishing. Ignored on Vercel production deployments (VERCEL_ENV=production) as a
 * second guard; it must never be set on the public deployment (runbook §Cutover).
 */
function previewOverride(): boolean {
  return process.env.ROSTER_PUBLICATION_PREVIEW === "1" && process.env.VERCEL_ENV !== "production";
}

/** The current season id when its roster is published (or previewed), else null. */
export async function getPublishedSeasonId(): Promise<string | null> {
  try {
    const season = await getCurrentSeason();
    if (!season) return null;
    if (previewOverride()) return season.id;
    const publication = await prisma.rosterPublication.findUnique({
      where: { seasonId: season.id },
      select: { state: true },
    });
    return publication?.state === "PUBLISHED" ? season.id : null;
  } catch {
    // Table missing (app ahead of the migration) or database unavailable: maintenance, never a
    // half-read roster.
    return null;
  }
}

/** Every active player on the current season's rosters. */
export async function getAllPlayers(): Promise<RosterRead<PlayerWithTeamDTO[]>> {
  const seasonId = await getPublishedSeasonId();
  if (!seasonId) return { available: false };
  const [memberships, portraits, stats] = await Promise.all([
    prisma.rosterMembership.findMany({
      where: { seasonId, player: VISIBLE_PLAYER },
      select: ROSTER_SELECT,
    }),
    loadPortraitIndex(),
    loadRegularSeasonPlayerStats(seasonId),
  ]);
  return {
    available: true,
    data: sortRoster(memberships.map((m) => toPlayerWithTeamDTO(m, portraits, stats))),
  };
}

/** A player's public profile by immutable id; `data: null` (→ not found) if archived or not on
 * a current roster. */
export async function getPlayerById(
  id: string,
): Promise<RosterRead<PlayerProfileWithTeamDTO | null>> {
  const seasonId = await getPublishedSeasonId();
  if (!seasonId) return { available: false };
  const [membership, portraits, stats, measurements] = await Promise.all([
    prisma.rosterMembership.findFirst({
      where: { playerId: id, seasonId, player: VISIBLE_PLAYER },
      select: ROSTER_SELECT,
    }),
    loadPortraitIndex(),
    loadRegularSeasonPlayerStats(seasonId),
    readPublicMeasurements(id),
  ]);
  return {
    available: true,
    data: membership
      ? { ...toPlayerWithTeamDTO(membership, portraits, stats), measurements }
      : null,
  };
}

/**
 * Height/weight for a public profile — read ONLY from the `public_player_measurements` view,
 * which yields a row only for an ACTIVE player whose latest consent is GRANTED. Any failure
 * (e.g. the app deployed ahead of the migration) means "not published", never a fallback read.
 */
async function readPublicMeasurements(playerId: string): Promise<PublicMeasurements | null> {
  try {
    const rows = await prisma.$queryRaw<PublicMeasurements[]>`
      SELECT "heightCm", "weightKg" FROM "public_player_measurements" WHERE "playerId" = ${playerId}`;
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

export async function getPlayersByTeamId(teamId: string): Promise<RosterRead<PlayerWithTeamDTO[]>> {
  const seasonId = await getPublishedSeasonId();
  if (!seasonId) return { available: false };
  const [memberships, portraits, stats] = await Promise.all([
    prisma.rosterMembership.findMany({
      where: { seasonId, teamId, player: VISIBLE_PLAYER },
      select: ROSTER_SELECT,
    }),
    loadPortraitIndex(),
    loadRegularSeasonPlayerStats(seasonId),
  ]);
  return {
    available: true,
    data: sortRoster(memberships.map((m) => toPlayerWithTeamDTO(m, portraits, stats))),
  };
}

/**
 * Portrait publication gate (AZHL-004): a player's official portrait may be served only while
 * the player would be visible on a public roster page — the current season's roster is
 * published (or previewed), the player is ACTIVE and has a membership in it. Archived players,
 * players without a membership and every portrait during maintenance are refused.
 *
 * The visible set is read with ONE query and reused for PORTRAIT_GATE_TTL_MS, so image traffic
 * never fans out into per-request database queries. A maintenance switch or an archival therefore
 * reaches portraits within 30 s (plus the route's 60 s HTTP cache) — the same ~90 s bound as a
 * withdrawal. A failed read is cached only briefly and denies everything (fail closed).
 */
export const PORTRAIT_GATE_TTL_MS = 30_000;
const PORTRAIT_GATE_FAILURE_TTL_MS = 5_000;
let portraitGate: { keys: ReadonlySet<string>; until: number } | null = null;
let portraitGateInflight: Promise<ReadonlySet<string>> | null = null;

async function readPublicPortraitKeys(): Promise<{ keys: ReadonlySet<string>; ttl: number }> {
  try {
    const seasonId = await getPublishedSeasonId();
    if (!seasonId) return { keys: new Set(), ttl: PORTRAIT_GATE_TTL_MS };
    const rows = await prisma.rosterMembership.findMany({
      where: { seasonId, player: { ...VISIBLE_PLAYER, importKey: { not: null } } },
      select: { player: { select: { importKey: true } } },
    });
    const keys = new Set(rows.flatMap((r) => (r.player.importKey ? [r.player.importKey] : [])));
    return { keys, ttl: PORTRAIT_GATE_TTL_MS };
  } catch {
    return { keys: new Set(), ttl: PORTRAIT_GATE_FAILURE_TTL_MS };
  }
}

export async function isPortraitPublic(importKey: string): Promise<boolean> {
  if (portraitGate && portraitGate.until > Date.now()) return portraitGate.keys.has(importKey);
  if (!portraitGateInflight) {
    const pending: Promise<ReadonlySet<string>> = readPublicPortraitKeys()
      .then(({ keys, ttl }) => {
        if (portraitGateInflight === pending) portraitGate = { keys, until: Date.now() + ttl };
        return keys;
      })
      .finally(() => {
        if (portraitGateInflight === pending) portraitGateInflight = null;
      });
    portraitGateInflight = pending;
  }
  return (await portraitGateInflight).has(importKey);
}

/** Test-only: forget the cached portrait gate (as if PORTRAIT_GATE_TTL_MS had elapsed). */
export function resetPortraitGateCache(): void {
  portraitGate = null;
  portraitGateInflight = null;
}
