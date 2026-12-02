import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  PostconditionError,
  PrerequisiteError,
  RosterPlanBlockedError,
  RosterValidationError,
  StalePlanError,
} from "../src/roster";
import { MatchPlanBlockedError, MatchValidationError } from "../src/matches";

/** The real (symlink/junction-resolved) worktree root — the boundary for operator files. */
export const REPOSITORY_ROOT = realpathSync.native(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.."),
);

/** "host:port/database" — never the user, password or query string. */
export function describeDatabase(): string {
  const raw = process.env.DATABASE_URL;
  if (!raw) throw new PrerequisiteError("DATABASE_URL is not set");
  try {
    const url = new URL(raw);
    return `${url.hostname}${url.port ? `:${url.port}` : ""}${url.pathname}`;
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}

/** An input-file problem described by category and position only — never by content. */
export class InputFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputFileError";
  }
}

/**
 * Reads and parses a JSON input file. Parser diagnostics quote the offending input (V8 prints a
 * snippet of the document), and file-system errors print the path, so neither is ever passed
 * through: the error names the category and, when the parser reports one, a numeric position.
 */
export function readJsonFile(filePath: string): unknown {
  let text: string;
  try {
    text = readFileSync(filePath, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    throw new InputFileError(
      `could not read the input file${code && /^E[A-Z]+$/.test(code) ? ` (${code})` : ""}`,
    );
  }
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const lineColumn = /line (\d+) column (\d+)/.exec(message);
    const position = /position (\d+)/.exec(message);
    const where = lineColumn
      ? ` at line ${lineColumn[1]}, column ${lineColumn[2]}`
      : position
        ? ` at character ${position[1]}`
        : "";
    throw new InputFileError(
      `the input file is not valid JSON${where} — fix the syntax there and re-run`,
    );
  }
}

const KNOWN_ERRORS = [
  RosterValidationError,
  RosterPlanBlockedError,
  StalePlanError,
  PostconditionError,
  PrerequisiteError,
  InputFileError,
  MatchValidationError,
  MatchPlanBlockedError,
];

/**
 * Allowlisted diagnostics for anything unexpected: the error class and, for Prisma, its error
 * code — never the message (Prisma messages can embed query arguments, constraint details with
 * values, or connection information) and never a stack trace.
 */
export function safeDiagnostic(error: unknown): string {
  if (error instanceof Prisma.PrismaClientKnownRequestError)
    return `database request failed (Prisma ${/^P\d{4}$/.test(error.code) ? error.code : "error"})`;
  if (error instanceof Prisma.PrismaClientValidationError) return "invalid database request";
  if (error instanceof Prisma.PrismaClientInitializationError)
    return "could not connect to the database (check DATABASE_URL and that the server is reachable)";
  if (
    error instanceof Prisma.PrismaClientUnknownRequestError ||
    error instanceof Prisma.PrismaClientRustPanicError
  )
    return "database request failed";
  const name = error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "Error";
  return `unexpected ${name}`;
}

/** Runs a CLI body with uniform, non-leaky error reporting and exit codes. */
export async function runCli(body: (prisma: PrismaClient) => Promise<number>): Promise<void> {
  // No query/info/warn logging, minimal error formatting: nothing about a request is echoed.
  const prisma = new PrismaClient({ errorFormat: "minimal", log: [] });
  try {
    process.exitCode = await body(prisma);
  } catch (error) {
    if (KNOWN_ERRORS.some((known) => error instanceof known)) {
      // Messages of these classes are composed by the roster tooling from validated data only.
      const e = error as Error;
      console.error(`\n${e.name}: ${e.message}\n\nNo changes were written.`);
    } else {
      console.error(
        `\nFailed: ${safeDiagnostic(error)} — the transaction was rolled back and no changes were written.`,
      );
    }
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

/** Mutually exclusive CLI modes: returns the one selected, or exits with usage error 2. */
export function exclusiveMode<T extends string, F extends string>(
  selected: Record<T, boolean>,
  fallback: F,
): T | F | null {
  const chosen = (Object.keys(selected) as T[]).filter((k) => selected[k]);
  if (chosen.length > 1) {
    console.error(
      `Choose one of: ${chosen.map((c) => `--${c}`).join(", ")} — they can't be combined.`,
    );
    return null;
  }
  return chosen[0] ?? fallback;
}
