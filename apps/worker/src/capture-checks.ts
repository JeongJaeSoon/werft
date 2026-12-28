import { constants } from "node:fs";
import { lstat, open, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MAX_UNRESTORED_PATHS,
  UNRESTORED_PATH_PATTERN,
} from "@werft-ai/contracts";
import {
  loggedAs,
  loggedOf,
  type Quoting,
  quoting,
  textOf,
} from "./message-of.ts";
import {
  type Git,
  GitOutputLimitError,
  type GitResult,
  gitFailed,
} from "./workspace.ts";

export type CaptureRefused = {
  reason: string;
  /** What a log line says, where `reason` names a file or repeats git. */
  logged?: string;
  status: "refused";
  /**
   * Set when what the workspace holds is too large to pin: the untracked
   * files over `maxUntrackedBytes` or `maxUntrackedFiles`, the bundle over
   * `maxBundleBytes`, or the tracked files over `maxFileBytes` or
   * `maxStagedBytes`. Fixed by removing files, never by trying again.
   */
  overLimit?: true;
};

export function refused(
  reason: string | Quoting,
  overLimit = false,
): CaptureRefused {
  return {
    status: "refused",
    reason: textOf(reason),
    ...(loggedOf(reason) === textOf(reason)
      ? {}
      : { logged: loggedOf(reason) }),
    ...(overLimit ? { overLimit: true } : {}),
  };
}

/** Why `add -u` against this repository would not stage what is on disk. */
export async function unrepresentable(
  git: Git,
  gitDirectory: string,
): Promise<string | Quoting | undefined> {
  const shallow = await git(["rev-parse", "--is-shallow-repository"]);
  if (shallow.code !== 0 || shallow.stdout.trim() !== "false") {
    return "the workspace is a shallow clone";
  }
  const flags: Array<[string, string]> = [
    ["core.sparseCheckout", "uses sparse checkout"],
    ["core.splitIndex", "uses a split index"],
  ];
  for (const [key, what] of flags) {
    const value = await git(["config", "--bool", "--get", key]);
    if (value.code === 0 && value.stdout.trim() === "true") {
      return `the workspace ${what}`;
    }
  }
  const partial = await git([
    "config",
    "--get-regexp",
    "^(extensions\\.partialclone|remote\\..*\\.promisor)$",
  ]);
  if (partial.code === 0 && partial.stdout.trim() !== "") {
    return "the workspace is a partial clone";
  }
  const shared = (await readdir(gitDirectory)).find((name) =>
    name.startsWith("sharedindex."),
  );
  if (shared !== undefined) return "the workspace uses a split index";
  const staged = await required(git(["ls-files", "-z", "--stage"]), "ls-files");
  for (const entry of staged.split("\0")) {
    if (entry === "") continue;
    const [meta = "", path = ""] = entry.split("\t");
    const [, , stageNumber] = meta.split(" ");
    if (stageNumber !== "0") {
      return quoting(
        (quote) => `${quote(path)} has unresolved merge conflicts`,
      );
    }
  }
  const tagged = await required(git(["ls-files", "-z", "-v"]), "ls-files");
  for (const entry of tagged.split("\0")) {
    if (entry === "") continue;
    const tag = entry.slice(0, 1);
    const path = entry.slice(2);
    const marked = (as: string) =>
      quoting((quote) => `${quote(path)} is marked ${as}`);
    if (tag === "S") return marked("skip-worktree");
    if (tag !== tag.toUpperCase()) return marked("assume-unchanged");
  }
  return undefined;
}

/**
 * Copies the workspace index without following a symlink planted in its
 * place; the copy is what gets staged into. A missing index is refused, not
 * read as empty: staging into an empty one would drop every tracked file an
 * ignore rule matches, and list the rest as untracked.
 */
export async function copyIndex(
  gitDirectory: string,
  destination: string,
  limit: number,
): Promise<string | undefined> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(
      join(gitDirectory, "index"),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") return "the workspace has no index";
    if (code === "ELOOP") return "the workspace index is a symlink";
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return "the workspace index is not a regular file";
    if (info.size > limit) {
      return `the workspace index is ${info.size} bytes, over the ${limit} a checkpoint reads`;
    }
    // One byte past what fstat said, so an index still growing is noticed.
    const buffer = new Uint8Array(info.size + 1);
    let filled = 0;
    while (filled < buffer.byteLength) {
      const { bytesRead } = await handle.read(
        buffer,
        filled,
        buffer.byteLength - filled,
      );
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    if (filled !== info.size)
      return "the workspace index changed while it was read";
    await writeFile(destination, buffer.subarray(0, filled));
    return undefined;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

export async function required(
  result: Promise<GitResult>,
  step: string,
): Promise<string> {
  const answer = await result;
  if (answer.code !== 0) throw gitFailed(step, answer);
  return answer.stdout;
}

/**
 * A tracked file whose line endings on disk are not what checking out its
 * staged blob writes under `CHECKPOINT_GIT_CONFIG`, which is how a restore writes
 * it. Staging normalizes a text file's line endings into the blob, so a file
 * the engine's own config wrote with CRLF (`core.eol`, `core.autocrlf`), or
 * one a `.gitattributes` edit since left stale, would come back different
 * without anything failing. `ls-files --eol` reads the working tree itself
 * rather than trusting the index's stat data.
 */
export async function lineEndingProblem(
  git: (
    args: string[],
  ) => Promise<{ code: number; stderr: string; stdout: Uint8Array }>,
): Promise<string | Quoting | undefined> {
  const listed = await git(["ls-files", "--eol", "-z"]);
  if (listed.code !== 0) throw gitFailed("ls-files", listed);
  const entries = namesOf(listed.stdout);
  if (entries === undefined) return "a tracked file's name is not valid UTF-8";
  for (const entry of entries.split("\0")) {
    if (entry === "") continue;
    const tab = entry.indexOf("\t");
    const info = /^i\/(\S*)\s+w\/(\S*)\s+attr\/(.*)$/.exec(entry.slice(0, tab));
    if (tab < 0 || info === null) {
      const printed = "git ls-files --eol printed";
      throw loggedAs(
        new Error(`${printed} ${JSON.stringify(entry)}`),
        `${printed} a line of another shape`,
      );
    }
    const [, staged, disk, attributes] = info as unknown as [
      string,
      string,
      string,
      string,
    ];
    const attribute = attributes.trim().split(/\s+/);
    // `eol` implies `text`; `text=auto` converts only what git calls text.
    const converted =
      !attribute.includes("-text") &&
      (attribute.includes("text") ||
        attribute.some((value) => value.startsWith("eol=")) ||
        (attribute.includes("text=auto") && staged !== "-text"));
    if (!converted) continue;
    const written = attribute.includes("eol=crlf") ? "crlf" : "lf";
    const differs =
      written === "lf"
        ? disk === "crlf" || disk === "mixed"
        : disk === "lf" || disk === "mixed";
    if (differs) {
      return quoting(
        (quote) =>
          `${quote(entry.slice(tab + 1))} has ${disk} line endings on disk, and a restore would write ${written}`,
      );
    }
  }
  return undefined;
}

/** Enough for the names a person reads; past it they are not listed. */
export const IGNORED_LISTING_BYTES = 1024 * 1024;
/**
 * What .gitignore keeps out of the capture, each ignored directory once
 * (`--directory`), for the restore to name. Best effort: a listing past
 * its bytes, or one git refuses, names nothing.
 */
export async function ignoredPaths(
  written: ReadonlySet<string>,
  git: (
    args: string[],
  ) => Promise<{ code: number; stderr: string; stdout: Uint8Array }>,
): Promise<{ count: number; paths: string[] }> {
  const none = { count: 0, paths: [] };
  let listed: { code: number; stdout: Uint8Array };
  try {
    listed = await git([
      "ls-files",
      "-z",
      "--others",
      "--ignored",
      "--exclude-standard",
      "--directory",
    ]);
  } catch (error) {
    if (error instanceof GitOutputLimitError) return none;
    throw error;
  }
  if (listed.code !== 0) return none;
  // Each name on its own: one that is not UTF-8 is left out of the list but
  // still counted, and does not silence the rest.
  const all: string[] = [];
  const parents = new Set<string>();
  let unreadable = 0;
  let start = 0;
  for (let end = 0; end <= listed.stdout.length; end += 1) {
    if (end < listed.stdout.length && listed.stdout[end] !== 0) continue;
    if (end > start) {
      const path = namesOf(listed.stdout.subarray(start, end));
      if (path === undefined) unreadable += 1;
      else if (!written.has(path)) {
        all.push(path);
        for (let slash = path.indexOf("/"); slash >= 0; ) {
          if (slash + 1 < path.length) parents.add(path.slice(0, slash + 1));
          slash = path.indexOf("/", slash + 1);
        }
      }
    }
    start = end + 1;
  }
  // git lists every level above a nested ignored directory too; the
  // directory itself is the one to name.
  all.sort();
  const leaves = all.filter((path) => !parents.has(path));
  return {
    count: leaves.length + unreadable,
    paths: leaves
      .filter((path) => UNRESTORED_PATH_PATTERN.test(path))
      .slice(0, MAX_UNRESTORED_PATHS),
  };
}

/**
 * Every tracked file on disk against `maxFileBytes`, and what staging would
 * write into the scratch object store against `maxStagedBytes`: the tracked
 * files whose disk content differs from the index, by their size on disk (an
 * upper bound on the loose objects they become). Once a `.gitattributes` has
 * changed, `--renormalize` may rewrite any tracked file, so every one counts.
 */
export async function trackedSizes(
  git: (
    args: string[],
  ) => Promise<{ code: number; stderr: string; stdout: Uint8Array }>,
  root: string,
  limits: { maxFileBytes: number; maxStagedBytes: number },
  signal: AbortSignal,
): Promise<{ overLimit: boolean; reason: string | Quoting } | undefined> {
  const listing = async (args: string[]) => {
    const listed = await git(["ls-files", "-z", ...args]);
    if (listed.code !== 0) throw gitFailed("ls-files", listed);
    return listed.stdout;
  };
  const rules = await listing([
    "--modified",
    "--others",
    "--exclude-standard",
    "--",
    ":(glob)**/.gitattributes",
  ]);
  // Decoded as strictly as the untracked names, or lstat measures a
  // different file than the one `add -u` is about to write.
  const tracked = namesOf(await listing(["--cached"]));
  const modified =
    rules.byteLength > 0 ? tracked : namesOf(await listing(["--modified"]));
  if (tracked === undefined || modified === undefined) {
    return {
      overLimit: false,
      reason: "a tracked file's name is not valid UTF-8",
    };
  }
  const changed = new Set(modified.split("\0"));
  let total = 0;
  for (const path of new Set(tracked.split("\0"))) {
    if (path === "") continue;
    signal.throwIfAborted();
    const found = await lstat(join(root, path)).catch(() => null);
    // A link is staged as a blob of its target, which lstat sizes.
    if (found === null || !(found.isFile() || found.isSymbolicLink())) {
      continue;
    }
    if (found.size > limits.maxFileBytes) {
      return {
        overLimit: true,
        reason: quoting(
          (quote) =>
            `${quote(path)} is ${found.size} bytes, over the ${limits.maxFileBytes} a checkpoint restores`,
        ),
      };
    }
    if (!changed.has(path)) continue;
    total += found.size;
    if (total > limits.maxStagedBytes) {
      return {
        overLimit: true,
        reason: `the tracked changes are over the ${limits.maxStagedBytes} bytes a checkpoint stages`,
      };
    }
  }
  return undefined;
}

/**
 * NUL-separated names as git listed them, or undefined when they are not
 * UTF-8. Strict, because a lossy decode turns `a\xff` into `a\ufffd`, which
 * may be another file entirely; and a leading U+FEFF is part of the name
 * (`\ufeff.env` is not `.env`), not a byte-order mark to drop.
 */
export function namesOf(listed: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      listed,
    );
  } catch {
    return undefined;
  }
}
