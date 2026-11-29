import {
  HANDEDNESS,
  IMPORT_KEY_PATTERN,
  JERSEY_MAX,
  JERSEY_MIN,
  JERSEY_STATUSES,
  LINE_MAX,
  LINE_MIN,
  LINE_SLOT_POSITIONS,
  ROSTER_POSITIONS,
  ROSTER_STATUSES,
  RosterValidationError,
  isGoaltender,
  type ManifestPlayer,
  type ReconciliationFile,
  type RosterManifest,
} from "./types";

/**
 * Manifest validation, in two layers: `parseManifest` is the trust boundary (unknown input →
 * typed manifest, rejecting any field outside the allowlist), `validateManifest` checks the
 * domain rules and dataset acceptance criteria. Both run before any database write.
 */

type Problems = string[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  where: string,
  problems: Problems,
) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) problems.push(`${where}: unsupported field "${key}"`);
  }
  for (const key of allowed) {
    if (!(key in value)) problems.push(`${where}: missing field "${key}"`);
  }
}

function oneOf<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === "string" && (options as readonly string[]).includes(value);
}

function isNonEmptyTrimmed(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value === value.trim() && !/\s{2,}/.test(value)
  );
}

const MANIFEST_KEYS = [
  "version",
  "previousVersion",
  "league",
  "season",
  "teams",
  "allowedDuplicateNames",
  "expectations",
  "players",
] as const;
const PLAYER_KEYS = [
  "importKey",
  "fullName",
  "team",
  "jersey",
  "position",
  "shoots",
  "line",
  "rosterStatus",
] as const;
const EXPECTATION_KEYS = [
  "totalPlayers",
  "distinctFullNames",
  "goaltenders",
  "nonGoaltenders",
  "reserves",
  "confirmedNumbers",
  "completeLinesPerTeam",
  "teams",
] as const;
const VERSION_PATTERN = /^[0-9]{4}-[0-9]{2}-[a-z0-9-]+$/;

function parsePlayer(raw: unknown, index: number, problems: Problems): ManifestPlayer | null {
  const where = `players[${index}]`;
  if (!isRecord(raw)) {
    problems.push(`${where}: not an object`);
    return null;
  }
  checkKeys(raw, PLAYER_KEYS, where, problems);
  const before = problems.length;
  const { importKey, fullName, team, jersey, position, shoots, line, rosterStatus } = raw;

  if (typeof importKey !== "string" || !IMPORT_KEY_PATTERN.test(importKey))
    problems.push(`${where}: importKey must match ${IMPORT_KEY_PATTERN}`);
  if (!isNonEmptyTrimmed(fullName))
    problems.push(`${where}: fullName must be a non-empty, trimmed, single-spaced string`);
  if (typeof team !== "string") problems.push(`${where}: team must be a team abbreviation`);
  if (position !== null && !oneOf(position, ROSTER_POSITIONS))
    problems.push(`${where}: position must be one of ${ROSTER_POSITIONS.join("/")} or null`);
  if (shoots !== null && !oneOf(shoots, HANDEDNESS))
    problems.push(`${where}: shoots must be L, R or null`);
  if (
    line !== null &&
    !(Number.isInteger(line) && (line as number) >= LINE_MIN && (line as number) <= LINE_MAX)
  ) {
    problems.push(`${where}: line must be an integer ${LINE_MIN}-${LINE_MAX} or null`);
  }
  if (!oneOf(rosterStatus, ROSTER_STATUSES))
    problems.push(`${where}: rosterStatus must be ACTIVE or RESERVE`);

  let parsedJersey: ManifestPlayer["jersey"] = null;
  if (jersey !== null) {
    if (!isRecord(jersey)) {
      problems.push(`${where}: jersey must be null or { number, status }`);
    } else {
      checkKeys(jersey, ["number", "status"], `${where}.jersey`, problems);
      if (!(
        Number.isInteger(jersey.number) &&
        (jersey.number as number) >= JERSEY_MIN &&
        (jersey.number as number) <= JERSEY_MAX
      )) {
        problems.push(`${where}: jersey number must be an integer ${JERSEY_MIN}-${JERSEY_MAX}`);
      }
      if (!oneOf(jersey.status, JERSEY_STATUSES))
        problems.push(`${where}: jersey status must be CONFIRMED or PROVISIONAL`);
      parsedJersey = {
        number: jersey.number as number,
        status: jersey.status as "CONFIRMED" | "PROVISIONAL",
      };
    }
  }

  if (problems.length > before) return null;
  // Rebuild from the allowlist so nothing outside it can travel further toward a Prisma write.
  return {
    importKey: importKey as string,
    fullName: fullName as string,
    team: team as string,
    jersey: parsedJersey,
    position: position as ManifestPlayer["position"],
    shoots: shoots as ManifestPlayer["shoots"],
    line: line as number | null,
    rosterStatus: rosterStatus as ManifestPlayer["rosterStatus"],
  };
}

/** Trust boundary: unknown → RosterManifest, or a RosterValidationError listing every problem. */
export function parseManifest(input: unknown): RosterManifest {
  const problems: Problems = [];
  if (!isRecord(input))
    throw new RosterValidationError("Manifest is not an object", ["expected an object"]);
  checkKeys(input, MANIFEST_KEYS, "manifest", problems);

  const {
    version,
    previousVersion,
    league,
    season,
    teams,
    allowedDuplicateNames,
    expectations,
    players,
  } = input;
  if (typeof version !== "string" || !VERSION_PATTERN.test(version))
    problems.push(`manifest: version must match ${VERSION_PATTERN}`);
  if (
    previousVersion !== null &&
    (typeof previousVersion !== "string" || !VERSION_PATTERN.test(previousVersion))
  ) {
    problems.push("manifest: previousVersion must be null or a version string");
  }
  if (typeof league !== "string" || league.length === 0)
    problems.push("manifest: league must be a league slug");
  if (typeof season !== "string" || !/^\d{4}-\d{2}$/.test(season))
    problems.push('manifest: season must be a label like "2026-27"');
  if (
    !Array.isArray(teams) ||
    teams.length === 0 ||
    !teams.every((t) => typeof t === "string" && /^[A-Z]{2,4}$/.test(t))
  ) {
    problems.push("manifest: teams must be a non-empty list of team abbreviations");
  }

  const duplicates: RosterManifest["allowedDuplicateNames"][number][] = [];
  if (!Array.isArray(allowedDuplicateNames)) {
    problems.push("manifest: allowedDuplicateNames must be a list");
  } else {
    allowedDuplicateNames.forEach((entry, i) => {
      const where = `allowedDuplicateNames[${i}]`;
      if (!isRecord(entry)) return problems.push(`${where}: not an object`);
      checkKeys(entry, ["fullName", "importKeys", "evidence"], where, problems);
      if (!isNonEmptyTrimmed(entry.fullName)) problems.push(`${where}: fullName required`);
      if (
        !Array.isArray(entry.importKeys) ||
        entry.importKeys.length < 2 ||
        !entry.importKeys.every((k) => typeof k === "string")
      ) {
        problems.push(`${where}: importKeys must list at least two keys`);
      }
      if (!isNonEmptyTrimmed(entry.evidence)) problems.push(`${where}: evidence required`);
      duplicates.push({
        fullName: entry.fullName as string,
        importKeys: entry.importKeys as string[],
        evidence: entry.evidence as string,
      });
    });
  }

  let parsedExpectations: RosterManifest["expectations"] | null = null;
  if (!isRecord(expectations)) {
    problems.push("manifest: expectations must be an object");
  } else {
    checkKeys(expectations, EXPECTATION_KEYS, "expectations", problems);
    for (const key of EXPECTATION_KEYS) {
      if (
        key !== "teams" &&
        !(Number.isInteger(expectations[key]) && (expectations[key] as number) >= 0)
      ) {
        problems.push(`expectations.${key} must be a non-negative integer`);
      }
    }
    const teamExpectations: Record<string, { players: number; goaltenders: number }> = {};
    if (!isRecord(expectations.teams)) {
      problems.push("expectations.teams must be an object");
    } else {
      for (const [abbr, value] of Object.entries(expectations.teams)) {
        if (!isRecord(value)) {
          problems.push(`expectations.teams.${abbr} must be an object`);
          continue;
        }
        checkKeys(value, ["players", "goaltenders"], `expectations.teams.${abbr}`, problems);
        if (!Number.isInteger(value.players) || !Number.isInteger(value.goaltenders))
          problems.push(`expectations.teams.${abbr}: counts must be integers`);
        teamExpectations[abbr] = {
          players: value.players as number,
          goaltenders: value.goaltenders as number,
        };
      }
    }
    parsedExpectations = {
      totalPlayers: expectations.totalPlayers as number,
      distinctFullNames: expectations.distinctFullNames as number,
      goaltenders: expectations.goaltenders as number,
      nonGoaltenders: expectations.nonGoaltenders as number,
      reserves: expectations.reserves as number,
      confirmedNumbers: expectations.confirmedNumbers as number,
      completeLinesPerTeam: expectations.completeLinesPerTeam as number,
      teams: teamExpectations,
    };
  }

  const parsedPlayers: ManifestPlayer[] = [];
  if (!Array.isArray(players)) {
    problems.push("manifest: players must be a list");
  } else {
    players.forEach((raw, i) => {
      const player = parsePlayer(raw, i, problems);
      if (player) parsedPlayers.push(player);
    });
  }

  if (problems.length > 0 || !parsedExpectations)
    throw new RosterValidationError("Malformed roster manifest", problems);

  return {
    version: version as string,
    previousVersion: previousVersion as string | null,
    league: league as string,
    season: season as string,
    teams: teams as string[],
    allowedDuplicateNames: duplicates,
    expectations: parsedExpectations,
    players: parsedPlayers,
  };
}

export type ManifestSummary = {
  totalPlayers: number;
  distinctFullNames: number;
  goaltenders: number;
  nonGoaltenders: number;
  reserves: number;
  confirmedNumbers: number;
  provisionalHints: number;
  unknownPositions: number;
  teams: Record<
    string,
    { players: number; goaltenders: number; reserves: number; lines: number[] }
  >;
};

export function summarizeManifest(manifest: RosterManifest): ManifestSummary {
  const teams: ManifestSummary["teams"] = {};
  for (const abbr of manifest.teams)
    teams[abbr] = { players: 0, goaltenders: 0, reserves: 0, lines: [] };
  for (const p of manifest.players) {
    const team = teams[p.team];
    if (!team) continue;
    team.players++;
    if (isGoaltender(p.position)) team.goaltenders++;
    if (p.rosterStatus === "RESERVE") team.reserves++;
    if (p.line !== null && !team.lines.includes(p.line)) team.lines.push(p.line);
  }
  for (const team of Object.values(teams)) team.lines.sort((a, b) => a - b);
  const players = manifest.players;
  return {
    totalPlayers: players.length,
    distinctFullNames: new Set(players.map((p) => p.fullName)).size,
    goaltenders: players.filter((p) => isGoaltender(p.position)).length,
    nonGoaltenders: players.filter((p) => !isGoaltender(p.position)).length,
    reserves: players.filter((p) => p.rosterStatus === "RESERVE").length,
    confirmedNumbers: players.filter((p) => p.jersey?.status === "CONFIRMED").length,
    provisionalHints: players.filter((p) => p.jersey?.status === "PROVISIONAL").length,
    unknownPositions: players.filter((p) => p.position === null).length,
    teams,
  };
}

/** Domain rules + acceptance criteria. Returns every problem found (empty = valid). */
export function validateManifest(manifest: RosterManifest): string[] {
  const problems: Problems = [];
  const players = manifest.players;
  const teamSet = new Set(manifest.teams);

  if (new Set(manifest.teams).size !== manifest.teams.length)
    problems.push("teams: duplicate team abbreviation");

  const keyCounts = new Map<string, number>();
  for (const p of players) keyCounts.set(p.importKey, (keyCounts.get(p.importKey) ?? 0) + 1);
  for (const [key, count] of keyCounts)
    if (count > 1) problems.push(`importKey ${key} appears ${count} times`);

  for (const p of players) {
    const who = `${p.importKey} (${p.fullName})`;
    if (!teamSet.has(p.team))
      problems.push(`${who}: team ${p.team} is not one of the manifest teams`);
    if (isGoaltender(p.position) && p.line !== null)
      problems.push(`${who}: goaltenders cannot be on a skater line`);
    if (p.line !== null && !(LINE_SLOT_POSITIONS as readonly string[]).includes(p.position ?? "")) {
      problems.push(
        `${who}: a line assignment needs an exact skater position (LW/C/RW/LD/RD), got ${p.position ?? "unknown"}`,
      );
    }
    if (p.rosterStatus === "RESERVE" && p.line !== null)
      problems.push(`${who}: a reserve cannot hold an official line slot`);
  }

  // One player per (team, line, slot).
  const slots = new Map<string, string>();
  for (const p of players) {
    if (p.line === null || p.position === null) continue;
    const slot = `${p.team} line ${p.line} ${p.position}`;
    const holder = slots.get(slot);
    if (holder) problems.push(`${slot} is occupied by both ${holder} and ${p.importKey}`);
    else slots.set(slot, p.importKey);
  }

  // Numbers: a confirmed number is unique per team; a provisional hint may not collide with any number.
  const numbers = new Map<string, ManifestPlayer>();
  for (const p of players) {
    if (!p.jersey) continue;
    const slot = `${p.team} #${p.jersey.number}`;
    const other = numbers.get(slot);
    if (other)
      problems.push(
        `number conflict: ${slot} claimed by ${other.importKey} (${other.jersey?.status}) and ${p.importKey} (${p.jersey.status})`,
      );
    else numbers.set(slot, p);
  }

  // Identical names must be explicitly allowed, with evidence, for exactly those keys.
  const byName = new Map<string, string[]>();
  for (const p of players) byName.set(p.fullName, [...(byName.get(p.fullName) ?? []), p.importKey]);
  for (const [name, keys] of byName) {
    if (keys.length < 2) continue;
    const allowed = manifest.allowedDuplicateNames.find((d) => d.fullName === name);
    const sameKeys = allowed && [...allowed.importKeys].sort().join() === [...keys].sort().join();
    if (!sameKeys)
      problems.push(
        `duplicate full name "${name}" (${keys.join(", ")}) is not explicitly allowed with evidence`,
      );
  }
  for (const allowed of manifest.allowedDuplicateNames) {
    if ((byName.get(allowed.fullName)?.length ?? 0) < 2)
      problems.push(`allowedDuplicateNames: "${allowed.fullName}" is not actually duplicated`);
  }

  // Acceptance criteria.
  const summary = summarizeManifest(manifest);
  const e = manifest.expectations;
  const expect = (label: string, actual: number, expected: number) => {
    if (actual !== expected) problems.push(`expected ${expected} ${label}, manifest has ${actual}`);
  };
  expect("players", summary.totalPlayers, e.totalPlayers);
  expect("distinct full names", summary.distinctFullNames, e.distinctFullNames);
  expect("goaltenders", summary.goaltenders, e.goaltenders);
  expect("non-goaltenders", summary.nonGoaltenders, e.nonGoaltenders);
  expect("reserves", summary.reserves, e.reserves);
  expect("confirmed numbers", summary.confirmedNumbers, e.confirmedNumbers);

  const expectedTeams = Object.keys(e.teams).sort().join();
  if (expectedTeams !== [...manifest.teams].sort().join())
    problems.push(`expectations.teams (${expectedTeams}) must cover exactly the manifest teams`);
  for (const abbr of manifest.teams) {
    const actual = summary.teams[abbr];
    const expected = e.teams[abbr];
    if (!actual || !expected) continue;
    expect(`${abbr} players`, actual.players, expected.players);
    expect(`${abbr} goaltenders`, actual.goaltenders, expected.goaltenders);
    for (let line = 1; line <= e.completeLinesPerTeam; line++) {
      for (const position of LINE_SLOT_POSITIONS) {
        if (!slots.has(`${abbr} line ${line} ${position}`))
          problems.push(`${abbr} line ${line} has no ${position}`);
      }
    }
  }

  return problems;
}

export function assertValidManifest(manifest: RosterManifest): void {
  const problems = validateManifest(manifest);
  if (problems.length > 0)
    throw new RosterValidationError(`Roster manifest ${manifest.version} is invalid`, problems);
}

const RECONCILIATION_KEYS = ["datasetVersion", "season", "link", "archive"] as const;

/** Trust boundary for the operator-supplied reconciliation file. */
export function parseReconciliation(input: unknown): ReconciliationFile {
  const problems: Problems = [];
  if (!isRecord(input))
    throw new RosterValidationError("Reconciliation file is not an object", ["expected an object"]);
  checkKeys(input, RECONCILIATION_KEYS, "reconciliation", problems);
  const link: { playerId: string; importKey: string; evidence: string }[] = [];
  const archive: { playerId: string; reason: string }[] = [];

  if (typeof input.datasetVersion !== "string")
    problems.push("reconciliation: datasetVersion must be a string");
  if (typeof input.season !== "string") problems.push("reconciliation: season must be a string");
  if (!Array.isArray(input.link)) problems.push("reconciliation: link must be a list");
  else
    input.link.forEach((entry, i) => {
      const where = `link[${i}]`;
      if (!isRecord(entry)) return problems.push(`${where}: not an object`);
      checkKeys(entry, ["playerId", "importKey", "evidence"], where, problems);
      if (typeof entry.playerId !== "string" || entry.playerId.length === 0)
        problems.push(`${where}: playerId required`);
      if (typeof entry.importKey !== "string" || !IMPORT_KEY_PATTERN.test(entry.importKey))
        problems.push(`${where}: importKey invalid`);
      if (!isNonEmptyTrimmed(entry.evidence))
        problems.push(`${where}: evidence required — explain why this row is that player`);
      link.push({
        playerId: entry.playerId as string,
        importKey: entry.importKey as string,
        evidence: entry.evidence as string,
      });
    });
  if (!Array.isArray(input.archive)) problems.push("reconciliation: archive must be a list");
  else
    input.archive.forEach((entry, i) => {
      const where = `archive[${i}]`;
      if (!isRecord(entry)) return problems.push(`${where}: not an object`);
      checkKeys(entry, ["playerId", "reason"], where, problems);
      if (typeof entry.playerId !== "string" || entry.playerId.length === 0)
        problems.push(`${where}: playerId required`);
      if (!isNonEmptyTrimmed(entry.reason)) problems.push(`${where}: reason required`);
      archive.push({ playerId: entry.playerId as string, reason: entry.reason as string });
    });

  if (problems.length > 0)
    throw new RosterValidationError("Malformed reconciliation file", problems);
  return {
    datasetVersion: input.datasetVersion as string,
    season: input.season as string,
    link,
    archive,
  };
}
