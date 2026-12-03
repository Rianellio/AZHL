import { sha256 } from "../roster/canonical";
import { IMPORT_KEY_PATTERN } from "../roster/types";
import {
  MatchValidationError,
  STAGES,
  type PlayerRef,
  type ProtocolEvent,
  type ProtocolFile,
  type ProtocolParticipant,
} from "./types";

/**
 * Parses and validates a match protocol file without touching the database. Everything that can
 * be checked from the file alone is checked here — the database plan then only resolves
 * identities (src/matches/import.ts) and the migration's constraints/triggers re-enforce the
 * structural rules for every writer.
 */

const PERIOD_SECONDS = 1200;
const TOP_KEYS = [
  "version",
  "league",
  "season",
  "game",
  "source",
  "correctionReason",
  "result",
  "participants",
  "events",
];

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isCount = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;
const isText = (v: unknown, max = 300): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max;

/** "MM:SS" cumulative clock → seconds, or null when malformed. */
export function clockToSeconds(clock: string): number | null {
  const match = /^(\d{2}):([0-5]\d)$/.exec(clock);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function secondsToClock(seconds: number): string {
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function parsePlayerRef(raw: unknown, where: string, problems: string[]): PlayerRef | null {
  if (!isRecord(raw)) {
    problems.push(`${where}: player reference must be an object`);
    return null;
  }
  const unknown = Object.keys(raw).filter((k) => !["importKey", "number", "ref"].includes(k));
  if (unknown.length > 0) problems.push(`${where}: unsupported field(s) ${unknown.join(", ")}`);
  if (typeof raw.importKey !== "string" || !IMPORT_KEY_PATTERN.test(raw.importKey)) {
    problems.push(`${where}: invalid importKey`);
    return null;
  }
  if (!Number.isInteger(raw.number) || (raw.number as number) < 1 || (raw.number as number) > 99)
    problems.push(`${where} (${raw.importKey}): number must be an integer 1–99`);
  if (raw.ref !== undefined && !isText(raw.ref, 80))
    problems.push(`${where} (${raw.importKey}): ref must be a short non-empty string`);
  return {
    importKey: raw.importKey,
    number: raw.number as number,
    ...(raw.ref !== undefined ? { ref: raw.ref as string } : {}),
  };
}

export function parseProtocol(input: unknown): ProtocolFile {
  const problems: string[] = [];
  if (!isRecord(input))
    throw new MatchValidationError("Protocol file is not an object", ["expected an object"]);
  const unknownTop = Object.keys(input).filter((k) => !TOP_KEYS.includes(k));
  if (unknownTop.length > 0)
    problems.push(`unsupported top-level field(s): ${unknownTop.join(", ")}`);
  if (typeof input.version !== "string" || !/^[0-9]{4}-[0-9]{2}-[a-z0-9-]+$/.test(input.version))
    problems.push("version must look like 2026-27-qar-uld-20261201-v1");
  if (typeof input.league !== "string") problems.push("league required");
  if (typeof input.season !== "string") problems.push("season required");
  if (!isText(input.source)) problems.push("source required (where the protocol comes from)");
  if (input.correctionReason !== null && !isText(input.correctionReason))
    problems.push("correctionReason must be null or a non-empty reason");

  // Game identity.
  const game = isRecord(input.game) ? input.game : null;
  if (!game) problems.push("game must be an object { stage, home, away, start }");
  const stage = game?.stage;
  if (!STAGES.includes(stage as (typeof STAGES)[number]))
    problems.push(`game.stage must be one of ${STAGES.join(", ")}`);
  const home = game?.home;
  const away = game?.away;
  for (const [side, value] of [
    ["home", home],
    ["away", away],
  ] as const)
    if (typeof value !== "string" || !/^[A-Z]{2,4}$/.test(value))
      problems.push(`game.${side} must be a team abbreviation`);
  if (home === away) problems.push("game.home and game.away must differ");
  if (
    typeof game?.start !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(game.start) ||
    Number.isNaN(Date.parse(game.start))
  )
    problems.push("game.start must be an ISO date-time with an explicit offset");

  // Result.
  const result = isRecord(input.result) ? input.result : null;
  if (!result) problems.push("result must be an object");
  const periods = isRecord(result?.periods) ? result.periods : null;
  const homePeriods = periods?.home;
  const awayPeriods = periods?.away;
  const periodsValid = [homePeriods, awayPeriods].every(
    (p) => Array.isArray(p) && p.length === 3 && p.every(isCount),
  );
  if (!periodsValid)
    problems.push("result.periods.home/away must each be three non-negative integers");
  if (!isCount(result?.home) || !isCount(result?.away))
    problems.push("result.home/away must be non-negative integers");
  const decidedBy = result?.decidedBy;
  if (decidedBy !== "REGULATION" && decidedBy !== "SHOOTOUT")
    problems.push("result.decidedBy must be REGULATION or SHOOTOUT");
  const sum = (p: unknown) => (p as number[]).reduce((a, b) => a + b, 0);
  const shootout = result?.shootout;
  if (periodsValid && isCount(result?.home) && isCount(result?.away)) {
    const h = result.home as number;
    const a = result.away as number;
    if (decidedBy === "REGULATION") {
      if (sum(homePeriods) !== h || sum(awayPeriods) !== a)
        problems.push("result: the final score must equal the sum of the period scores");
      if (h === a) problems.push("result: a regulation result cannot be a tie");
      if (shootout !== null) problems.push("result.shootout must be null for a regulation result");
    } else if (decidedBy === "SHOOTOUT") {
      if (
        sum(homePeriods) !== sum(awayPeriods) ||
        Math.abs(h - a) !== 1 ||
        Math.min(h, a) !== sum(homePeriods)
      )
        problems.push(
          "result: a shootout result is a tie after three periods plus one winner's goal",
        );
      if (!isRecord(shootout) || !isCount(shootout.home) || !isCount(shootout.away))
        problems.push("result.shootout must give the shootout goals { home, away }");
      else if (shootout.home > shootout.away !== h > a)
        problems.push("result.shootout must be won by the team credited with the shootout win");
    }
  }
  const shots = result?.shots;
  if (shots !== null && !(isRecord(shots) && isCount(shots.home) && isCount(shots.away)))
    problems.push("result.shots must be null or { home, away } non-negative integers");

  const teamOk = (t: unknown): t is string => t === home || t === away;

  // Events.
  const events: ProtocolEvent[] = [];
  if (!Array.isArray(input.events)) problems.push("events must be a list");
  else
    input.events.forEach((raw, i) => {
      const where = `events[${i}]`;
      if (!isRecord(raw)) return problems.push(`${where}: not an object`);
      const period = raw.period;
      if (period !== 1 && period !== 2 && period !== 3)
        return problems.push(`${where}: period must be 1, 2 or 3 (no overtime in AZHL)`);
      const seconds = typeof raw.clock === "string" ? clockToSeconds(raw.clock) : null;
      if (seconds === null) return problems.push(`${where}: clock must be "MM:SS"`);
      if (seconds < (period - 1) * PERIOD_SECONDS || seconds > period * PERIOD_SECONDS)
        problems.push(`${where}: clock ${raw.clock as string} is outside period ${period}`);
      if (!teamOk(raw.team)) problems.push(`${where}: team must be the home or away team`);
      if (raw.type === "GOAL") {
        const allowed = ["type", "period", "clock", "team", "player", "assists", "strength"];
        const extra = Object.keys(raw).filter((k) => !allowed.includes(k));
        if (extra.length > 0) problems.push(`${where}: unsupported field(s) ${extra.join(", ")}`);
        const player = parsePlayerRef(raw.player, `${where}.player`, problems);
        if (!Array.isArray(raw.assists) || raw.assists.length > 2)
          return problems.push(`${where}: assists must be a list of at most two players`);
        const assists = raw.assists
          .map((a, j) => parsePlayerRef(a, `${where}.assists[${j}]`, problems))
          .filter((a): a is PlayerRef => a !== null);
        const keys = assists.map((a) => a.importKey);
        if (new Set(keys).size !== keys.length) problems.push(`${where}: duplicate assist`);
        if (player && keys.includes(player.importKey))
          problems.push(`${where}: the scorer cannot assist their own goal`);
        const strength = raw.strength ?? null;
        if (
          strength !== null &&
          !["EVEN", "POWER_PLAY", "SHORT_HANDED"].includes(strength as string)
        )
          problems.push(`${where}: strength must be EVEN, POWER_PLAY, SHORT_HANDED or null`);
        if (player)
          events.push({
            type: "GOAL",
            period,
            clock: raw.clock as string,
            team: raw.team as string,
            player,
            assists,
            strength: strength as "EVEN" | "POWER_PLAY" | "SHORT_HANDED" | null,
          });
      } else if (raw.type === "PENALTY") {
        const allowed = ["type", "period", "clock", "team", "player", "minutes", "infraction"];
        const extra = Object.keys(raw).filter((k) => !allowed.includes(k));
        if (extra.length > 0) problems.push(`${where}: unsupported field(s) ${extra.join(", ")}`);
        const player =
          raw.player === null ? null : parsePlayerRef(raw.player, `${where}.player`, problems);
        if (
          !Number.isInteger(raw.minutes) ||
          (raw.minutes as number) < 1 ||
          (raw.minutes as number) > 25
        )
          problems.push(`${where}: minutes must be an integer 1–25`);
        if (!isText(raw.infraction, 80)) problems.push(`${where}: infraction required`);
        events.push({
          type: "PENALTY",
          period,
          clock: raw.clock as string,
          team: raw.team as string,
          player,
          minutes: raw.minutes as number,
          infraction: raw.infraction as string,
        });
      } else problems.push(`${where}: type must be GOAL or PENALTY`);
    });

  // Chronology, duplicates and per-period scoring against the result.
  let previous = -1;
  const seen = new Set<string>();
  events.forEach((event, i) => {
    const s = clockToSeconds(event.clock)!;
    if (s < previous) problems.push(`events[${i}]: events must be in chronological order`);
    previous = s;
    const key = `${event.type}|${event.clock}|${event.team}|${event.player?.importKey ?? "bench"}`;
    if (seen.has(key))
      problems.push(`events[${i}]: duplicate event (${event.type} ${event.clock} ${event.team})`);
    seen.add(key);
  });
  if (periodsValid && typeof home === "string" && typeof away === "string") {
    for (const [team, expected] of [
      [home, homePeriods],
      [away, awayPeriods],
    ] as const) {
      const actual = [1, 2, 3].map(
        (p) => events.filter((e) => e.type === "GOAL" && e.team === team && e.period === p).length,
      );
      if (actual.join() !== (expected as number[]).join())
        problems.push(
          `goal events for ${team} by period (${actual.join("-")}) disagree with result.periods (${(expected as number[]).join("-")})`,
        );
    }
  }

  // Strength claims must be supported by a penalty in force.
  const penalties = events.filter(
    (e): e is Extract<ProtocolEvent, { type: "PENALTY" }> => e.type === "PENALTY",
  );
  const inForce = (team: string, at: number) =>
    penalties.some((p) => {
      const start = clockToSeconds(p.clock)!;
      return p.team === team && start < at && at <= start + p.minutes * 60;
    });
  events.forEach((event, i) => {
    if (event.type !== "GOAL" || event.strength === null || event.strength === "EVEN") return;
    const at = clockToSeconds(event.clock)!;
    const opponent = event.team === home ? (away as string) : (home as string);
    if (event.strength === "POWER_PLAY" && !inForce(opponent, at))
      problems.push(`events[${i}]: power-play goal without an opposing penalty in force`);
    if (event.strength === "SHORT_HANDED" && !inForce(event.team, at))
      problems.push(`events[${i}]: short-handed goal without an own penalty in force`);
  });

  // One player = one team and one number throughout the protocol; one number = one player.
  const refs: { team: string; ref: PlayerRef }[] = events.flatMap((e) =>
    e.type === "GOAL"
      ? [e.player, ...e.assists].map((ref) => ({ team: e.team, ref }))
      : e.player
        ? [{ team: e.team, ref: e.player }]
        : [],
  );

  let participants: ProtocolParticipant[] | null = null;
  if (input.participants !== null) {
    if (!Array.isArray(input.participants) || input.participants.length === 0)
      problems.push("participants must be null (no official lineup) or a non-empty list");
    else {
      participants = [];
      input.participants.forEach((raw, i) => {
        const where = `participants[${i}]`;
        if (!isRecord(raw)) return problems.push(`${where}: not an object`);
        const { team, role, ...ref } = raw;
        const parsed = parsePlayerRef(ref, where, problems);
        if (!teamOk(team)) problems.push(`${where}: team must be the home or away team`);
        if (role !== "SKATER" && role !== "GOALTENDER")
          problems.push(`${where}: role must be SKATER or GOALTENDER`);
        if (parsed)
          participants!.push({
            ...parsed,
            team: team as string,
            role: role as "SKATER" | "GOALTENDER",
          });
      });
      for (const side of [home, away])
        if (!participants.some((p) => p.team === side))
          problems.push(`participants: no lineup for ${String(side)}`);
      for (const { team, ref } of refs)
        if (!participants.some((p) => p.importKey === ref.importKey && p.team === team))
          problems.push(`${ref.importKey}: appears in an event but not in the ${team} lineup`);
      refs.push(...participants.map((p) => ({ team: p.team, ref: p })));
    }
  }

  const byKey = new Map<string, string>();
  const byNumber = new Map<string, string>();
  for (const { team, ref } of refs) {
    const identity = `${team}#${ref.number}`;
    const prior = byKey.get(ref.importKey);
    if (prior && prior !== identity)
      problems.push(`${ref.importKey}: appears as both ${prior} and ${identity}`);
    byKey.set(ref.importKey, identity);
    const holder = byNumber.get(identity);
    if (holder && holder !== ref.importKey)
      problems.push(`${identity}: claimed by both ${holder} and ${ref.importKey}`);
    byNumber.set(identity, ref.importKey);
  }
  if (participants) {
    const keys = participants.map((p) => p.importKey);
    if (new Set(keys).size !== keys.length) problems.push("participants: a player is listed twice");
  }

  if (problems.length > 0) throw new MatchValidationError("Invalid match protocol", problems);
  return {
    version: input.version as string,
    league: input.league as string,
    season: input.season as string,
    game: {
      stage: stage as ProtocolFile["game"]["stage"],
      home: home as string,
      away: away as string,
      start: game!.start as string,
    },
    source: input.source as string,
    correctionReason: (input.correctionReason as string | null) ?? null,
    result: {
      home: result!.home as number,
      away: result!.away as number,
      decidedBy: decidedBy as "REGULATION" | "SHOOTOUT",
      periods: { home: homePeriods as number[], away: awayPeriods as number[] },
      shootout: (shootout as { home: number; away: number } | null) ?? null,
      shots: (shots as { home: number; away: number } | null) ?? null,
    },
    participants,
    events,
  };
}

/** Content checksum of a parsed protocol (key-order and formatting independent). */
export function protocolChecksum(protocol: ProtocolFile): string {
  return sha256(protocol);
}
