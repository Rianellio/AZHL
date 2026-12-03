import { closeSync, lstatSync, openSync, realpathSync, writeSync } from "node:fs";
import path from "node:path";
import { RosterValidationError } from "./types";

/**
 * Operator files that carry private or production data (biography metadata, reconciliation
 * files and templates, dry-run reports with production ids and names) must stay outside the
 * public repository worktree. The check works on what the filesystem actually resolves to, not
 * on the spelling of the path:
 *
 *   * the repository root and an existing input are resolved with realpath, so symlinks,
 *     Windows junctions, 8.3 names and drive-letter case can't hide the real location;
 *   * containment is decided per path component (".." exactly — a directory named "..foo" is
 *     an ordinary child) and case-insensitively on Windows;
 *   * an output's parent directory must already exist and resolve outside the worktree, and the
 *     output itself must not exist yet: it is created exclusively (O_CREAT|O_EXCL), which never
 *     follows or overwrites an existing file, symlink or junction.
 *
 * Diagnostics never include the path. Remaining assumption: the operator's directories are
 * trusted and not concurrently re-pointed by another user between check and use (a classic
 * TOCTOU window the exclusive create only closes for the final path component).
 */

const REFUSED =
  "operator data files must live outside the repository worktree (the repository is public)";

function comparable(p: string): string {
  const normalized = path.normalize(p);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function isInside(child: string, root: string): boolean {
  const relative = path.relative(comparable(root), comparable(child));
  if (relative === "") return true;
  if (path.isAbsolute(relative)) return false; // different drive / root
  return relative.split(/[\\/]/)[0] !== "..";
}

function realRoot(repositoryRoot: string): string {
  return realpathSync.native(path.resolve(repositoryRoot));
}

/** For an existing input file: refuses it if it (really) lives inside the worktree. */
export function assertOutsideRepository(filePath: string, repositoryRoot: string): void {
  let real: string;
  try {
    real = realpathSync.native(path.resolve(filePath));
  } catch {
    throw new RosterValidationError("Cannot read the operator input file", [
      "the file does not exist or is not accessible",
    ]);
  }
  if (isInside(real, realRoot(repositoryRoot)))
    throw new RosterValidationError("Refusing to use a file inside the repository worktree", [
      REFUSED,
    ]);
}

/** For a new output file: validates the destination and returns the path to create. */
export function prepareOutsideRepositoryOutput(filePath: string, repositoryRoot: string): string {
  const target = path.resolve(filePath);
  let parent: string;
  try {
    parent = realpathSync.native(path.dirname(target));
  } catch {
    throw new RosterValidationError("Cannot write the operator output file", [
      "its directory does not exist — create it outside the repository first",
    ]);
  }
  if (isInside(parent, realRoot(repositoryRoot)))
    throw new RosterValidationError("Refusing to write a file inside the repository worktree", [
      REFUSED,
    ]);
  let exists = true;
  try {
    lstatSync(target);
  } catch {
    exists = false;
  }
  if (exists)
    throw new RosterValidationError("Refusing to overwrite an existing file", [
      "choose a new output file name (existing files, links and junctions are never overwritten)",
    ]);
  return path.join(parent, path.basename(target));
}

/** Writes a new operator output file outside the worktree, never replacing anything. */
export function writeOutsideRepository(
  filePath: string,
  repositoryRoot: string,
  contents: string,
): void {
  const target = prepareOutsideRepositoryOutput(filePath, repositoryRoot);
  let fd: number;
  try {
    fd = openSync(target, "wx", 0o600);
  } catch {
    throw new RosterValidationError("Cannot create the operator output file", [
      "the destination already exists or is not writable",
    ]);
  }
  try {
    writeSync(fd, contents);
  } finally {
    closeSync(fd);
  }
}
