import { prisma } from "@/lib/server/db";
import type { PlayerProfileDTO, PlayerSummaryDTO, TeamSummaryDTO } from "@azhl/types";
import type { Team } from "@azhl/database";
import { compareRosterOrder } from "@/lib/roster";
import { getCurrentSeason } from "@/lib/server/services/season.service";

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
}

export interface PlayerProfileWithTeamDTO extends PlayerProfileDTO {
  team: TeamSummaryDTO;
}

/** Public columns only. Biography (birthDate, birthYear, ageDisplayAuthorized), import keys and
 * archive metadata are never loaded into the web process. */
const ROSTER_SELECT = {
  teamId: true,
  jerseyNumber: true,
  jerseyNumberStatus: true,
  position: true,
  line: true,
  rosterStatus: true,
  player: { select: { id: true, fullName: true, shoots: true, portraitUrl: true } },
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
    fullName: string;
    shoots: PlayerSummaryDTO["shoots"];
    portraitUrl: string | null;
  };
  team: Team;
};

function toPlayerWithTeamDTO(m: MembershipRow): PlayerWithTeamDTO {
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
    portraitUrl: m.player.portraitUrl,
    team: toTeamSummary(m.team),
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
  const memberships = await prisma.rosterMembership.findMany({
    where: { seasonId, player: VISIBLE_PLAYER },
    select: ROSTER_SELECT,
  });
  return { available: true, data: sortRoster(memberships.map(toPlayerWithTeamDTO)) };
}

/** A player's public profile by immutable id; `data: null` (→ not found) if archived or not on
 * a current roster. */
export async function getPlayerById(
  id: string,
): Promise<RosterRead<PlayerProfileWithTeamDTO | null>> {
  const seasonId = await getPublishedSeasonId();
  if (!seasonId) return { available: false };
  const membership = await prisma.rosterMembership.findFirst({
    where: { playerId: id, seasonId, player: VISIBLE_PLAYER },
    select: ROSTER_SELECT,
  });
  return { available: true, data: membership ? toPlayerWithTeamDTO(membership) : null };
}

export async function getPlayersByTeamId(teamId: string): Promise<RosterRead<PlayerWithTeamDTO[]>> {
  const seasonId = await getPublishedSeasonId();
  if (!seasonId) return { available: false };
  const memberships = await prisma.rosterMembership.findMany({
    where: { seasonId, teamId, player: VISIBLE_PLAYER },
    select: ROSTER_SELECT,
  });
  return { available: true, data: sortRoster(memberships.map(toPlayerWithTeamDTO)) };
}
