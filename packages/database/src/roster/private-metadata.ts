import type { PrismaClient } from "@prisma/client";
import { ROSTER_TRANSACTION_OPTIONS, acquireRosterLock } from "./lock";
import { PrerequisiteError, type Db } from "./plan";
import { assertDeploymentTarget } from "./target";
import { IMPORT_KEY_PATTERN, RosterPlanBlockedError, RosterValidationError } from "./types";

export { assertOutsideRepository } from "./file-boundary";

/**
 * Verified private biography data (dates of birth, age-display authorization). The input file
 * must live OUTSIDE the repository (the repo is public), and nothing here ever prints, logs or
 * records a value — reports and errors contain import keys, positions and field names only.
 * Input-supplied strings other than validated import keys are never echoed, not even field
 * names or the league/season labels (any of them could be a pasted private value).
 *
 * Semantics per field: omitted = unchanged, null = explicitly cleared, value = set.
 *
 * Scope: the command is season-scoped — every listed player must hold a membership in the named
 * season, checked under row locks inside the write transaction. Biography attributes belong to
 * the permanent identity, so a write legitimately applies to that person in every season.
 */

export type PrivateMetadataEntry = {
  importKey: string;
  birthDate?: string | null;
  birthYear?: number | null;
  ageDisplayAuthorized?: boolean;
};

export type PrivateMetadataFile = {
  version: string;
  league: string;
  season: string;
  players: PrivateMetadataEntry[];
};

const ENTRY_KEYS = ["importKey", "birthDate", "birthYear", "ageDisplayAuthorized"];

/** Today's calendar date in the league's time zone, as YYYY-MM-DD. */
export function leagueCalendarDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Baku",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function isRealCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function parsePrivateMetadata(
  input: unknown,
  today: string = leagueCalendarDate(),
): PrivateMetadataFile {
  // Problems never echo values — only where they are.
  const problems: string[] = [];
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isRecord(input))
    throw new RosterValidationError("Private metadata file is not an object", [
      "expected an object",
    ]);
  const unsupportedTop = Object.keys(input).filter(
    (key) => !["version", "league", "season", "players"].includes(key),
  ).length;
  if (unsupportedTop > 0)
    problems.push(
      `${unsupportedTop} unsupported top-level field(s) (allowed: version, league, season, players)`,
    );
  if (typeof input.version !== "string" || !/^[0-9]{4}-[0-9]{2}-[a-z0-9-]+$/.test(input.version))
    problems.push("version must look like 2026-27-private-001");
  if (typeof input.league !== "string") problems.push("league required");
  if (typeof input.season !== "string") problems.push("season required");
  const players: PrivateMetadataEntry[] = [];
  const currentYear = Number(today.slice(0, 4));

  if (!Array.isArray(input.players) || input.players.length === 0)
    problems.push("players must be a non-empty list");
  else
    input.players.forEach((raw, i) => {
      const where = `players[${i}]`;
      if (!isRecord(raw)) return problems.push(`${where}: not an object`);
      const unsupported = Object.keys(raw).filter((key) => !ENTRY_KEYS.includes(key)).length;
      if (unsupported > 0)
        problems.push(
          `${where}: ${unsupported} unsupported field(s) (allowed: ${ENTRY_KEYS.join(", ")})`,
        );
      if (typeof raw.importKey !== "string" || !IMPORT_KEY_PATTERN.test(raw.importKey))
        return problems.push(`${where}: invalid importKey`);
      const entry: PrivateMetadataEntry = { importKey: raw.importKey };
      if ("birthDate" in raw) {
        if (raw.birthDate === null) entry.birthDate = null;
        else if (typeof raw.birthDate !== "string" || !isRealCalendarDate(raw.birthDate))
          problems.push(
            `${where} (${raw.importKey}): birthDate must be a real YYYY-MM-DD date or null`,
          );
        else if (raw.birthDate > today)
          problems.push(`${where} (${raw.importKey}): birthDate is in the future`);
        else if (Number(raw.birthDate.slice(0, 4)) < 1900)
          problems.push(`${where} (${raw.importKey}): birthDate is implausibly early`);
        else entry.birthDate = raw.birthDate;
      }
      if ("birthYear" in raw) {
        if (raw.birthYear === null) entry.birthYear = null;
        else if (
          !Number.isInteger(raw.birthYear) ||
          (raw.birthYear as number) < 1900 ||
          (raw.birthYear as number) > currentYear
        ) {
          problems.push(
            `${where} (${raw.importKey}): birthYear must be an integer between 1900 and ${currentYear} or null`,
          );
        } else entry.birthYear = raw.birthYear as number;
      }
      if (
        typeof entry.birthDate === "string" &&
        typeof entry.birthYear === "number" &&
        Number(entry.birthDate.slice(0, 4)) !== entry.birthYear
      ) {
        problems.push(`${where} (${raw.importKey}): birthYear disagrees with birthDate`);
      }
      if ("ageDisplayAuthorized" in raw) {
        if (typeof raw.ageDisplayAuthorized !== "boolean")
          problems.push(`${where} (${raw.importKey}): ageDisplayAuthorized must be true or false`);
        else entry.ageDisplayAuthorized = raw.ageDisplayAuthorized;
      }
      if (players.some((p) => p.importKey === entry.importKey))
        problems.push(`${where}: ${entry.importKey} listed twice`);
      players.push(entry);
    });

  if (problems.length > 0)
    throw new RosterValidationError("Invalid private metadata file", problems);
  return {
    version: input.version as string,
    league: input.league as string,
    season: input.season as string,
    players,
  };
}

export type PrivateMetadataPlan = {
  status: "READY" | "BLOCKED";
  blockers: string[];
  seasonId: string;
  /** Field names only — never values. */
  changes: { importKey: string; fields: string[] }[];
};

export async function planPrivateMetadata(
  db: Db,
  file: PrivateMetadataFile,
  options: { target: string; lockRows?: boolean },
): Promise<PrivateMetadataPlan> {
  await assertDeploymentTarget(db, options.target);
  const league = await db.league.findUnique({ where: { slug: file.league }, select: { id: true } });
  if (!league) throw new PrerequisiteError("the league named in the metadata file does not exist");
  const seasons = await db.season.findMany({
    where: { leagueId: league.id, label: file.season },
    select: { id: true },
  });
  if (seasons.length !== 1)
    throw new PrerequisiteError(
      `expected exactly one season matching the metadata file, found ${seasons.length}`,
    );
  const seasonId = seasons[0]!.id;
  const keys = file.players.map((p) => p.importKey);

  const blockers: string[] = [];
  const previous = await db.rosterOperation.findFirst({
    where: { seasonId, kind: "PRIVATE_METADATA", version: file.version },
    select: { id: true },
  });
  if (previous)
    blockers.push(
      `private metadata version ${file.version} was already applied; use a new version`,
    );

  // Inside the write transaction the target players are locked FOR UPDATE (concurrent metadata
  // writers — cooperating or not — serialize on them) and their season memberships FOR SHARE (a
  // membership can't be removed or moved to another season between this check and COMMIT).
  if (options.lockRows) {
    await db.$queryRaw`SELECT "id" FROM "players" WHERE "importKey" = ANY(${keys}) ORDER BY "id" FOR UPDATE`;
  }
  const scoped = options.lockRows
    ? await db.$queryRaw<{ importKey: string }[]>`
        SELECT p."importKey" FROM "roster_memberships" m JOIN "players" p ON p."id" = m."playerId"
        WHERE m."seasonId" = ${seasonId} AND p."importKey" = ANY(${keys})
        ORDER BY m."id" FOR SHARE OF m`
    : await db.player.findMany({
        where: { importKey: { in: keys }, memberships: { some: { seasonId } } },
        select: { importKey: true },
      });
  const inSeason = new Set(scoped.map((r) => r.importKey));

  const rows = await db.player.findMany({
    where: { importKey: { in: keys } },
    select: {
      importKey: true,
      status: true,
      birthDate: true,
      birthYear: true,
      ageDisplayAuthorized: true,
    },
  });
  const changes: PrivateMetadataPlan["changes"] = [];
  for (const entry of file.players) {
    const row = rows.find((r) => r.importKey === entry.importKey);
    if (!row) {
      blockers.push(`${entry.importKey}: no such player`);
      continue;
    }
    if (row.status !== "ACTIVE") blockers.push(`${entry.importKey}: player is archived`);
    if (!inSeason.has(entry.importKey))
      blockers.push(
        `${entry.importKey}: player has no membership in the season this batch targets — refusing to change another season's identity`,
      );
    const finalDate =
      entry.birthDate !== undefined
        ? entry.birthDate
        : row.birthDate
          ? row.birthDate.toISOString().slice(0, 10)
          : null;
    const finalYear = entry.birthYear !== undefined ? entry.birthYear : row.birthYear;
    if (finalDate !== null && finalYear !== null && Number(finalDate.slice(0, 4)) !== finalYear) {
      blockers.push(`${entry.importKey}: resulting birthYear would disagree with birthDate`);
    }
    const fields = (["birthDate", "birthYear", "ageDisplayAuthorized"] as const).filter(
      (f) => entry[f] !== undefined,
    );
    if (fields.length > 0) changes.push({ importKey: entry.importKey, fields: [...fields] });
  }
  return { status: blockers.length > 0 ? "BLOCKED" : "READY", blockers, seasonId, changes };
}

export async function applyPrivateMetadata(
  prisma: PrismaClient,
  file: PrivateMetadataFile,
  options: {
    target: string;
    /** Test-only: runs after the scope check, before the writes. */
    testHooks?: { afterPlan?: (tx: Db) => Promise<void> };
  },
): Promise<PrivateMetadataPlan> {
  return prisma.$transaction(async (tx) => {
    await acquireRosterLock(tx);
    const plan = await planPrivateMetadata(tx, file, { target: options.target, lockRows: true });
    await options.testHooks?.afterPlan?.(tx);
    if (plan.status === "BLOCKED") throw new RosterPlanBlockedError(plan.blockers);
    for (const entry of file.players) {
      await tx.player.update({
        where: { importKey: entry.importKey },
        data: {
          ...(entry.birthDate !== undefined
            ? {
                birthDate:
                  entry.birthDate === null ? null : new Date(`${entry.birthDate}T00:00:00Z`),
              }
            : {}),
          ...(entry.birthYear !== undefined ? { birthYear: entry.birthYear } : {}),
          ...(entry.ageDisplayAuthorized !== undefined
            ? { ageDisplayAuthorized: entry.ageDisplayAuthorized }
            : {}),
        },
      });
    }
    await tx.rosterOperation.create({
      data: {
        kind: "PRIVATE_METADATA",
        seasonId: plan.seasonId,
        version: file.version,
        // A hash of a low-entropy date is brute-forceable, so no content checksum is stored.
        inputChecksum: "not-recorded",
        planChecksum: "not-recorded",
        targetName: options.target,
        summary: plan.changes,
      },
    });
    return plan;
  }, ROSTER_TRANSACTION_OPTIONS);
}
