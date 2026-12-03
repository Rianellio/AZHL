import type { PrismaClient } from "@prisma/client";
import { sha256, shortChecksum } from "../roster/canonical";
import { PrerequisiteError } from "../roster/plan";
import { assertDeploymentTarget } from "../roster/target";
import { StalePlanError } from "../roster/types";
import { clockToSeconds, protocolChecksum } from "./protocol";
import {
  MATCH_TRANSACTION_OPTIONS,
  MatchPlanBlockedError,
  acquireMatchLock,
  type Db,
  type PlayerRef,
  type ProtocolFile,
} from "./types";

/**
 * Imports a validated protocol as a new DRAFT revision of its game. Dry-run → reviewed plan
 * checksum → apply, like the roster tooling. Idempotent: the same content is ALREADY_IMPORTED.
 * Nothing becomes public until `match:publish` (src/matches/publish.ts).
 */

export type ResolvedGame = {
  id: string;
  seasonId: string;
  homeTeamId: string;
  awayTeamId: string;
};

export async function resolveSeason(db: Db, league: string, season: string): Promise<string> {
  const row = await db.league.findUnique({ where: { slug: league }, select: { id: true } });
  if (!row) throw new PrerequisiteError(`league "${league}" does not exist`);
  const seasons = await db.season.findMany({
    where: { leagueId: row.id, label: season },
    select: { id: true },
  });
  if (seasons.length !== 1)
    throw new PrerequisiteError(`expected exactly one season "${season}", found ${seasons.length}`);
  return seasons[0]!.id;
}

/** The single CONFIRMED fixture with this stage, home/away teams and exact start time. */
export async function resolveGame(
  db: Db,
  seasonId: string,
  game: ProtocolFile["game"],
): Promise<{ game: ResolvedGame | null; blockers: string[] }> {
  const teams = await db.team.findMany({
    where: { abbreviation: { in: [game.home, game.away] } },
    select: { id: true, abbreviation: true },
  });
  const home = teams.find((t) => t.abbreviation === game.home);
  const away = teams.find((t) => t.abbreviation === game.away);
  if (!home || !away)
    return { game: null, blockers: [`unknown team ${!home ? game.home : game.away}`] };
  const start = new Date(game.start);
  const candidates = await db.game.findMany({
    where: {
      seasonId,
      stage: game.stage,
      homeTeamId: home.id,
      awayTeamId: away.id,
      startTime: start,
    },
    select: { id: true, calendarStatus: true },
  });
  if (candidates.length !== 1)
    return {
      game: null,
      blockers: [
        `expected exactly one ${game.stage} fixture ${game.home}–${game.away} at ${start.toISOString()}, found ${candidates.length} (fixtures come from the seed calendar / calendar:reconcile)`,
      ],
    };
  if (candidates[0]!.calendarStatus !== "CONFIRMED")
    return {
      game: null,
      blockers: [`fixture ${candidates[0]!.id} is ${candidates[0]!.calendarStatus}, not CONFIRMED`],
    };
  return {
    game: { id: candidates[0]!.id, seasonId, homeTeamId: home.id, awayTeamId: away.id },
    blockers: [],
  };
}

export type ImportPlan = {
  status: "READY" | "ALREADY_IMPORTED" | "BLOCKED";
  blockers: string[];
  /** Correction references accepted exactly as an earlier revision of this game recorded them. */
  historicalReferences: string[];
  /** Correction references not in any earlier revision (resolved against today's roster) — review. */
  newReferences: string[];
  gameId: string | null;
  revision: number | null;
  inputChecksum: string;
  planChecksum: string;
  summary: {
    goals: number;
    assists: number;
    penalties: number;
    penaltyMinutes: number;
    participants: number;
  };
};

type ResolvedPlayer = { id: string; teamId: string };

/** Resolves every referenced player: ACTIVE, on that team this season, wearing that CONFIRMED number. */
/**
 * Resolves every referenced player.
 * - A reference that an earlier revision of THIS game already recorded — same identity, same
 *   team, same number worn — is historical: it is accepted as recorded, whatever the roster says
 *   today (a correction must never depend on later transfers or number changes).
 * - Any other reference must be ACTIVE, on that team this season, wearing that CONFIRMED number.
 *   In a correction (revision > 1) such references are listed separately for review.
 */
async function resolvePlayers(
  db: Db,
  seasonId: string,
  gameId: string,
  teamIds: Record<string, string>,
  protocol: ProtocolFile,
): Promise<{
  players: Map<string, ResolvedPlayer>;
  blockers: string[];
  historical: string[];
  newReferences: string[];
}> {
  const refs: { team: string; ref: PlayerRef }[] = [
    ...protocol.events.flatMap((e) =>
      e.type === "GOAL"
        ? [e.player, ...e.assists].map((ref) => ({ team: e.team, ref }))
        : e.player
          ? [{ team: e.team, ref: e.player }]
          : [],
    ),
    ...(protocol.participants ?? []).map((p) => ({ team: p.team, ref: p })),
  ];
  const keys = [...new Set(refs.map((r) => r.ref.importKey))];
  const rows = await db.player.findMany({
    where: { importKey: { in: keys } },
    select: {
      id: true,
      importKey: true,
      status: true,
      memberships: {
        where: { seasonId },
        select: { teamId: true, jerseyNumber: true, jerseyNumberStatus: true },
      },
    },
  });
  // Identities as earlier revisions of this game recorded them: "playerId|teamId|number".
  const [events, participants] = await Promise.all([
    db.gameEvent.findMany({
      where: { protocol: { gameId } },
      select: {
        teamId: true,
        playerId: true,
        jerseyNumber: true,
        assist1PlayerId: true,
        assist1JerseyNumber: true,
        assist2PlayerId: true,
        assist2JerseyNumber: true,
      },
    }),
    db.gameParticipant.findMany({
      where: { protocol: { gameId } },
      select: { teamId: true, playerId: true, jerseyNumber: true },
    }),
  ]);
  const recorded = new Set<string>();
  for (const e of events)
    for (const [id, n] of [
      [e.playerId, e.jerseyNumber],
      [e.assist1PlayerId, e.assist1JerseyNumber],
      [e.assist2PlayerId, e.assist2JerseyNumber],
    ] as const)
      if (id) recorded.add(`${id}|${e.teamId}|${n}`);
  for (const x of participants) recorded.add(`${x.playerId}|${x.teamId}|${x.jerseyNumber}`);
  const correction = events.length > 0 || participants.length > 0;

  const blockers: string[] = [];
  const historical: string[] = [];
  const newReferences: string[] = [];
  const players = new Map<string, ResolvedPlayer>();
  for (const { team, ref } of refs) {
    if (players.has(ref.importKey)) continue;
    const row = rows.find((r) => r.importKey === ref.importKey);
    if (!row) {
      blockers.push(`${ref.importKey}: no such player`);
      continue;
    }
    const teamId = teamIds[team]!;
    if (recorded.has(`${row.id}|${teamId}|${ref.number}`)) {
      historical.push(`${ref.importKey} ${team} #${ref.number}`);
      players.set(ref.importKey, { id: row.id, teamId });
      continue;
    }
    if (row.status !== "ACTIVE") blockers.push(`${ref.importKey}: player is archived`);
    const membership = row.memberships[0];
    if (!membership || membership.teamId !== teamId) {
      blockers.push(`${ref.importKey}: not on ${team} in this season`);
      continue;
    }
    if (membership.jerseyNumberStatus !== "CONFIRMED" || membership.jerseyNumber !== ref.number)
      blockers.push(
        `${ref.importKey}: protocol says ${team} #${ref.number}, the roster's confirmed number is ${membership.jerseyNumberStatus === "CONFIRMED" ? `#${membership.jerseyNumber}` : "not confirmed"}`,
      );
    if (correction) newReferences.push(`${ref.importKey} ${team} #${ref.number}`);
    players.set(ref.importKey, { id: row.id, teamId: membership.teamId });
  }
  return { players, blockers, historical, newReferences };
}

function summarize(protocol: ProtocolFile): ImportPlan["summary"] {
  const goals = protocol.events.filter((e) => e.type === "GOAL");
  const penalties = protocol.events.filter((e) => e.type === "PENALTY");
  return {
    goals: goals.length,
    assists: goals.reduce((n, g) => n + (g.type === "GOAL" ? g.assists.length : 0), 0),
    penalties: penalties.length,
    penaltyMinutes: penalties.reduce((n, p) => n + (p.type === "PENALTY" ? p.minutes : 0), 0),
    participants: protocol.participants?.length ?? 0,
  };
}

export async function planProtocolImport(
  db: Db,
  protocol: ProtocolFile,
  options: { target: string },
): Promise<ImportPlan & { players: Map<string, ResolvedPlayer>; teamIds: Record<string, string> }> {
  await assertDeploymentTarget(db, options.target);
  const inputChecksum = protocolChecksum(protocol);
  const seasonId = await resolveSeason(db, protocol.league, protocol.season);
  const resolved = await resolveGame(db, seasonId, protocol.game);
  const blockers = [...resolved.blockers];
  const game = resolved.game;
  const teamIds: Record<string, string> = game
    ? { [protocol.game.home]: game.homeTeamId, [protocol.game.away]: game.awayTeamId }
    : {};

  let revision: number | null = null;
  let status: ImportPlan["status"] = "READY";
  let existing: { revision: number; state: string; inputChecksum: string }[] = [];
  let players = new Map<string, ResolvedPlayer>();
  let historicalReferences: string[] = [];
  let newReferences: string[] = [];
  if (game) {
    existing = await db.gameProtocol.findMany({
      where: { gameId: game.id },
      orderBy: { revision: "asc" },
      select: { revision: true, state: true, inputChecksum: true },
    });
    if (existing.some((p) => p.inputChecksum === inputChecksum)) status = "ALREADY_IMPORTED";
    else {
      revision = (existing.at(-1)?.revision ?? 0) + 1;
      if (revision === 1 && protocol.correctionReason !== null)
        blockers.push("the first protocol of a game has no correctionReason");
      if (revision > 1 && protocol.correctionReason === null)
        blockers.push(
          `revision ${revision} corrects an earlier protocol — correctionReason is required`,
        );
      const resolution = await resolvePlayers(db, seasonId, game.id, teamIds, protocol);
      players = resolution.players;
      blockers.push(...resolution.blockers);
      historicalReferences = resolution.historical;
      newReferences = resolution.newReferences;
    }
  }
  if (blockers.length > 0) status = "BLOCKED";
  const planChecksum = shortChecksum(
    sha256({
      inputChecksum,
      target: options.target,
      gameId: game?.id ?? null,
      existing,
      players: [...players.entries()].sort(([a], [b]) => a.localeCompare(b)),
    }),
  );
  return {
    status,
    blockers,
    historicalReferences,
    newReferences,
    gameId: game?.id ?? null,
    revision,
    inputChecksum,
    planChecksum,
    summary: summarize(protocol),
    players,
    teamIds,
  };
}

export async function applyProtocolImport(
  prisma: PrismaClient,
  protocol: ProtocolFile,
  options: {
    target: string;
    planChecksum: string;
    /** Test-only: runs after every write, before COMMIT. */
    testHooks?: { beforeCommit?: (tx: Db) => Promise<void> };
  },
): Promise<ImportPlan & { protocolId: string | null }> {
  return prisma.$transaction(async (tx) => {
    await acquireMatchLock(tx);
    const plan = await planProtocolImport(tx, protocol, { target: options.target });
    if (plan.planChecksum !== options.planChecksum)
      throw new StalePlanError(options.planChecksum, plan.planChecksum);
    if (plan.status === "BLOCKED") throw new MatchPlanBlockedError(plan.blockers);
    const { players: _players, teamIds: _teamIds, ...publicPlan } = plan;
    if (plan.status === "ALREADY_IMPORTED") return { ...publicPlan, protocolId: null };

    const id = (ref: PlayerRef | null) => (ref ? plan.players.get(ref.importKey)!.id : null);
    const created = await tx.gameProtocol.create({
      data: {
        gameId: plan.gameId!,
        revision: plan.revision!,
        version: protocol.version,
        inputChecksum: plan.inputChecksum,
        source: protocol.source,
        correctionReason: protocol.correctionReason,
        homeScore: protocol.result.home,
        awayScore: protocol.result.away,
        decidedBy: protocol.result.decidedBy,
        homePeriodScores: protocol.result.periods.home,
        awayPeriodScores: protocol.result.periods.away,
        homeShootoutGoals: protocol.result.shootout?.home ?? null,
        awayShootoutGoals: protocol.result.shootout?.away ?? null,
        homeShots: protocol.result.shots?.home ?? null,
        awayShots: protocol.result.shots?.away ?? null,
        participantsVerified: protocol.participants !== null,
        input: protocol as object,
      },
    });
    let sequence = 0;
    for (const event of protocol.events) {
      sequence++;
      const base = {
        protocolId: created.id,
        sequence,
        period: event.period,
        gameClockSeconds: clockToSeconds(event.clock)!,
        teamId: plan.teamIds[event.team]!,
        playerId: id(event.player),
        jerseyNumber: event.player?.number ?? null,
      };
      if (event.type === "GOAL") {
        const [a1, a2] = event.assists;
        await tx.gameEvent.create({
          data: {
            ...base,
            type: "GOAL",
            strength: event.strength,
            assist1PlayerId: id(a1 ?? null),
            assist1JerseyNumber: a1?.number ?? null,
            assist2PlayerId: id(a2 ?? null),
            assist2JerseyNumber: a2?.number ?? null,
          },
        });
      } else {
        await tx.gameEvent.create({
          data: {
            ...base,
            type: "PENALTY",
            penaltyMinutes: event.minutes,
            infraction: event.infraction,
          },
        });
      }
    }
    for (const participant of protocol.participants ?? []) {
      await tx.gameParticipant.create({
        data: {
          protocolId: created.id,
          playerId: id(participant)!,
          teamId: plan.teamIds[participant.team]!,
          jerseyNumber: participant.number,
          role: participant.role,
        },
      });
    }
    await tx.matchOperation.create({
      data: {
        kind: "PROTOCOL_IMPORT",
        gameId: plan.gameId,
        protocolId: created.id,
        targetName: options.target,
        planChecksum: plan.planChecksum,
        reason: protocol.correctionReason,
        summary: { version: protocol.version, revision: plan.revision, ...plan.summary },
      },
    });
    // Run the commit-time consistency triggers now: Prisma interactive transactions don't surface
    // errors raised at COMMIT (the database rolls back, the promise resolves) — see
    // .claude/match-operations.md §Integrity.
    await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
    await options.testHooks?.beforeCommit?.(tx);
    return { ...publicPlan, protocolId: created.id };
  }, MATCH_TRANSACTION_OPTIONS);
}
