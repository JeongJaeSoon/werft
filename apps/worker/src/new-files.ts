import { lstat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { namesOf } from "./capture-checks.ts";
import type { GitResult } from "./workspace.ts";

/**
 * A new file at least this large in a session without a repository travels
 * as an untracked file rather than in the bundle, whose limit is far below
 * what a checkpoint may hold.
 */
export const LARGE_NEW_FILE_BYTES = 8 * 1024 * 1024;

/**
 * Marks the untracked, unignored paths intent-to-add in the index `git` works
 * on, and answers why it could not. Only those: `add --all` would also stage
 * tracked paths, turning an unmerged path into a resolved one the capture no
 * longer refuses.
 */
export async function markNewFiles(
  root: string,
  scratch: string,
  git: (
    args: string[],
  ) => Promise<{ code: number; stderr: string; stdout: Uint8Array }>,
): Promise<string | undefined> {
  const why = ({ code, stderr }: { code: number; stderr: string }) =>
    stderr.trim().split("\n").at(-1) ?? `exit ${code}`;
  const listed = await git([
    "ls-files",
    "-z",
    "--others",
    "--exclude-standard",
  ]);
  if (listed.code !== 0) return `new files cannot be listed: ${why(listed)}`;
  if (listed.stdout.byteLength === 0) return undefined;
  const pathspec = await withoutLargeFiles(root, listed.stdout);
  if (pathspec.byteLength === 0) return undefined;
  const paths = join(scratch, "new-files");
  await writeFile(paths, pathspec);
  const marked = await git([
    "--literal-pathspecs",
    "add",
    "--intent-to-add",
    `--pathspec-from-file=${paths}`,
    "--pathspec-file-nul",
  ]);
  return marked.code === 0
    ? undefined
    : `new files cannot be marked intent-to-add: ${why(marked)}`;
}

/**
 * The NUL-separated `listed` without the regular files of
 * `LARGE_NEW_FILE_BYTES` or more. Only sizes are read, by lstat: what is
 * left out is read later through the capture's confined open. A list that
 * does not decode is passed on whole, for the capture to refuse.
 */
async function withoutLargeFiles(
  root: string,
  listed: Uint8Array,
): Promise<Uint8Array> {
  const names = namesOf(listed);
  if (names === undefined) return listed;
  const kept: string[] = [];
  for (const name of names.split("\0")) {
    if (name === "") continue;
    const info = await lstat(join(root, name)).catch(() => null);
    if (info?.isFile() === true && info.size >= LARGE_NEW_FILE_BYTES) continue;
    kept.push(name);
  }
  return new TextEncoder().encode(kept.map((name) => `${name}\0`).join(""));
}

const turns = new Map<string, Promise<unknown>>();

/**
 * Runs `work` once what was asked for `root` before it has ended. A capture
 * that marks new files and the end of an attach, which unmarks them, take
 * turns: a capture reads the marks for as long as it runs. Nothing slow may be
 * asked from the attach's side, for the save at a turn's end waits for it.
 */
export function takingTurns<T>(
  root: string,
  work: () => Promise<T>,
): Promise<T> {
  const turn = (turns.get(root) ?? Promise.resolve()).then(work);
  turns.set(
    root,
    turn.catch(() => undefined),
  );
  return turn;
}

/**
 * The workspaces whose index holds no mark of a checkpoint's, nor is to get
 * one: a `git add -N` there is the session's own.
 */
const unmarked = new Set<string>();
export const isUnmarked = (root: string) => unmarked.has(root);

/** Says whether checkpoints may have marked `root`, as they do without a repository. */
export function mayBeMarked(root: string, marked: boolean): void {
  if (marked) unmarked.delete(root);
  else unmarked.add(root);
}

const GITLINK = "160000";

/**
 * Makes the paths marked intent-to-add untracked again. No file is read or
 * written, only the index. Two kinds keep their mark, for the next checkpoint
 * would leave them out without it: a file an ignore rule matches, and a
 * submodule. Done once for a workspace; where git cannot say which are marked,
 * or unmark them, they stay for the next call.
 */
export async function unmarkNewFiles(
  root: string,
  git: (args: string[], input?: string) => Promise<GitResult>,
): Promise<void> {
  if (isUnmarked(root)) return;
  // An index entry with the mark is in the first listing and not in the second.
  const shown = await stagedAgainstHead(git, "--ita-visible-in-index");
  const hidden = await stagedAgainstHead(git, "--ita-invisible-in-index");
  const ignored = await git([
    "ls-files",
    "-z",
    "--cached",
    "--ignored",
    "--exclude-standard",
  ]);
  if (!shown || !hidden || ignored.code !== 0) return;
  const kept = new Set(ignored.stdout.split("\0"));
  const marked = [...new Set([...shown.keys(), ...hidden.keys()])].filter(
    (path) =>
      shown.get(path) !== hidden.get(path) &&
      !shown.get(path)?.includes(` ${GITLINK} `) &&
      !kept.has(path),
  );
  if (marked.length > 0) {
    const removed = await git(
      ["update-index", "--force-remove", "-z", "--stdin"],
      marked.map((path) => `${path}\0`).join(""),
    );
    if (removed.code !== 0) return;
  }
  mayBeMarked(root, false);
}

/** What the index has that HEAD has otherwise, by path, as git lists it raw. */
async function stagedAgainstHead(
  git: (args: string[]) => Promise<GitResult>,
  marks: string,
): Promise<Map<string, string> | undefined> {
  const listed = await git([
    ...["diff-index", "--cached", "--raw", "-z", "--no-abbrev"],
    ...["--no-renames", "--ignore-submodules=none", marks, "HEAD"],
  ]);
  if (listed.code !== 0) return undefined;
  const fields = listed.stdout.split("\0");
  const entries = new Map<string, string>();
  for (let at = 0; at + 1 < fields.length; at += 2) {
    entries.set(fields[at + 1] as string, fields[at] as string);
  }
  return entries;
}
