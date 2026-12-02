import type { PrismaClient } from "@prisma/client";
import { sha256, shortChecksum } from "../roster/canonical";
import { leagueCalendarDate } from "../roster/private-metadata";
import { assertDeploymentTarget } from "../roster/target";
import { StalePlanError } from "../roster/types";
import { resolveSeason } from "./import";
import {
  MATCH_TRANSACTION_OPTIONS,
  MatchPlanBlockedError,
  MatchValidationError,
  STAGES,
  acquireMatchLock,
  type Db,
  type Stage,
} from "./types";

/**
 * Calendar reconciliation (`calendar:reconcile`): a reviewed file states, row by row, what the
 * league confirmed about existing fixtures. Nothing is deleted or invented:
 * - VOID       — the entry was never a real fixture (kept, hidden, never counted);
 * - UNCONFIRM  — the date is not confirmed by the league (kept, hidden until confirmed);
 * - CONFIRM    — the fixture is real; its start time is the confirmed one.
 * Every entry asserts the row's identity (stage, match number, Baku date, teams) so the file
 * can't act on a different row than the one reviewed. The superseded match number is kept in
 * `legacyMatchNumber` and `matchNumber` is released (official numbering is unconfirmed).
 */

export type CalendarEntry = {
  action: "VOID" | "UNCONFIRM" | "CONFIRM";
  stage: Stage;
  matchNumber: number;
  /** The row's current calendar date in Asia/Baku. */
  date: string;
  home: string;
  away: string;
  note: string;
  /** CONFIRM only: the confirmed start time (ISO with offset). */
  start?: string;
};

export type CalendarFile = {
  version: string;
  league: string;
  season: string;
  entries: CalendarEntry[];
};

export function parseCalendarFile(input: unknown): CalendarFile {
  const problems: string[] = [];
  const isRecord = (v: unknown): v is Record<string, unknown> =>
    typeof v === "object" && v !== null && !Array.isArray(v);
  if (!isRecord(input))
    throw new MatchValidationError("Calendar file is not an object", ["expected an object"]);
  if (
    typeof input.version !== "string" ||
    !/^[0-9]{4}-[0-9]{2}-calendar-[0-9]{3}$/.test(input.version)
  )
    problems.push("version must look like 2026-27-calendar-001");
  if (typeof input.league !== "string" || typeof input.season !== "string")
    problems.push("league and season required");
  const entries: CalendarEntry[] = [];
  if (!Array.isArray(input.entries) || input.entries.length === 0)
    problems.push("entries must be a non-empty list");
  else
    input.entries.forEach((raw, i) => {
      const where = `entries[${i}]`;
      if (!isRecord(raw)) return problems.push(`${where}: not an object`);
      if (!["VOID", "UNCONFIRM", "CONFIRM"].includes(raw.action as string))
        problems.push(`${where}: action must be VOID, UNCONFIRM or CONFIRM`);
      if (!STAGES.includes(raw.stage as Stage)) problems.push(`${where}: invalid stage`);
      if (!Number.isInteger(raw.matchNumber)) problems.push(`${where}: matchNumber required`);
      if (typeof raw.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.date))
        problems.push(`${where}: date must be YYYY-MM-DD`);
      if (typeof raw.home !== "string" || typeof raw.away !== "string")
        problems.push(`${where}: home/away required`);
      if (typeof raw.note !== "string" || raw.note.trim().length === 0)
        problems.push(`${where}: note required`);
      if (raw.action === "CONFIRM") {
        if (
          typeof raw.start !== "string" ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/.test(raw.start)
        )
          problems.push(`${where}: CONFIRM needs start (ISO with offset)`);
      } else if (raw.start !== undefined) problems.push(`${where}: start is only for CONFIRM`);
      entries.push(raw as unknown as CalendarEntry);
    });
  const keys = entries.map((e) => `${e.stage}#${e.matchNumber}`);
  if (new Set(keys).size !== keys.length) problems.push("an entry is listed twice");
  if (problems.length > 0) throw new MatchValidationError("Invalid calendar file", problems);
  return input as unknown as CalendarFile;
}

export type CalendarPlan = {
  status: "READY" | "ALREADY_APPLIED" | "BLOCKED";
  blockers: string[];
  changes: {
    gameId: string;
    action: CalendarEntry["action"];
    stage: Stage;
    matchNumber: number;
    label: string;
  }[];
  /** Fixtures of the season the file does not mention (reported, untouched). */
  unmentioned: string[];
  planChecksum: string;
};

export async function planCalendarReconcile(
  db: Db,
  file: CalendarFile,
  options: { target: string },
): Promise<CalendarPlan> {
  await assertDeploymentTarget(db, options.target);
  const seasonId = await resolveSeason(db, file.league, file.season);
  const blockers: string[] = [];
  const applied = await db.matchOperation.findMany({
    where: { kind: "CALENDAR_RECONCILE" },
    select: { summary: true },
  });
  const alreadyApplied = applied.some(
    (op) => (op.summary as { version?: string } | null)?.version === file.version,
  );
  const games = await db.game.findMany({
    where: { seasonId },
    include: {
      homeTeam: { select: { abbreviation: true } },
      awayTeam: { select: { abbreviation: true } },
      _count: { select: { protocols: true } },
    },
    orderBy: { id: "asc" },
  });
  const changes: CalendarPlan["changes"] = [];
  if (!alreadyApplied)
    for (const entry of file.entries) {
      const label = `${entry.stage} #${entry.matchNumber} ${entry.date} ${entry.home}–${entry.away}`;
      const game = games.find(
        (g) => g.stage === entry.stage && g.matchNumber === entry.matchNumber,
      );
      if (!game) {
        blockers.push(`${label}: no such fixture`);
        continue;
      }
      const actual = `${leagueCalendarDate(game.startTime)} ${game.homeTeam.abbreviation}–${game.awayTeam.abbreviation}`;
      if (actual !== `${entry.date} ${entry.home}–${entry.away}`)
        blockers.push(`${label}: the row is ${actual} — the file describes a different fixture`);
      if (
        entry.action !== "CONFIRM" &&
        (game.status === "FINAL" || game.status === "LIVE" || game._count.protocols > 0)
      )
        blockers.push(
          `${label}: has a result or protocol — it cannot be ${entry.action === "VOID" ? "voided" : "unconfirmed"}`,
        );
      if (entry.action === "CONFIRM" && leagueCalendarDate(new Date(entry.start!)) !== entry.date)
        blockers.push(`${label}: confirmed start ${entry.start} is not on ${entry.date}`);
      changes.push({
        gameId: game.id,
        action: entry.action,
        stage: entry.stage,
        matchNumber: entry.matchNumber,
        label,
      });
    }
  const mentioned = new Set(changes.map((c) => c.gameId));
  const unmentioned = alreadyApplied
    ? []
    : games
        .filter((g) => !mentioned.has(g.id))
        .map(
          (g) =>
            `${g.stage} ${g.matchNumber ?? "—"} ${leagueCalendarDate(g.startTime)} ${g.homeTeam.abbreviation}–${g.awayTeam.abbreviation} (${g.calendarStatus})`,
        );
  const planChecksum = shortChecksum(
    sha256({
      file,
      target: options.target,
      rows: games.map((g) => [
        g.id,
        g.matchNumber,
        g.calendarStatus,
        g.startTime,
        g.status,
        g._count.protocols,
      ]),
    }),
  );
  return {
    status: alreadyApplied ? "ALREADY_APPLIED" : blockers.length > 0 ? "BLOCKED" : "READY",
    blockers,
    changes,
    unmentioned,
    planChecksum,
  };
}

export async function applyCalendarReconcile(
  prisma: PrismaClient,
  file: CalendarFile,
  options: { target: string; planChecksum: string },
): Promise<CalendarPlan> {
  return prisma.$transaction(async (tx) => {
    await acquireMatchLock(tx);
    const plan = await planCalendarReconcile(tx, file, { target: options.target });
    if (plan.planChecksum !== options.planChecksum)
      throw new StalePlanError(options.planChecksum, plan.planChecksum);
    if (plan.status === "BLOCKED") throw new MatchPlanBlockedError(plan.blockers);
    if (plan.status === "ALREADY_APPLIED") return plan;
    // Release every reconciled number first so a confirmed renumbering can't collide.
    await tx.game.updateMany({
      where: { id: { in: plan.changes.map((c) => c.gameId) } },
      data: { matchNumber: null },
    });
    for (const change of plan.changes) {
      const entry = file.entries.find(
        (e) => e.stage === change.stage && e.matchNumber === change.matchNumber,
      )!;
      await tx.game.update({
        where: { id: change.gameId },
        data: {
          legacyMatchNumber: entry.matchNumber,
          calendarNote: entry.note,
          calendarStatus:
            entry.action === "VOID"
              ? "VOIDED"
              : entry.action === "UNCONFIRM"
                ? "UNCONFIRMED"
                : "CONFIRMED",
          ...(entry.action === "CONFIRM"
            ? { startTime: new Date(entry.start!), startTimeConfirmed: true }
            : {}),
        },
      });
    }
    await tx.matchOperation.create({
      data: {
        kind: "CALENDAR_RECONCILE",
        targetName: options.target,
        planChecksum: plan.planChecksum,
        reason: `calendar reconciliation ${file.version}`,
        summary: {
          version: file.version,
          changes: plan.changes.map(({ gameId, action, matchNumber }) => ({
            gameId,
            action,
            matchNumber,
          })),
        },
      },
    });
    // Run the commit-time consistency triggers now: Prisma interactive transactions don't surface
    // errors raised at COMMIT (the database rolls back, the promise resolves) — see
    // .claude/match-operations.md §Integrity.
    await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
    return plan;
  }, MATCH_TRANSACTION_OPTIONS);
}
