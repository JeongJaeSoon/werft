import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { MAX_PUSH_REFUSAL_FILES } from "@werft-ai/contracts";
import {
  isSecretFileName,
  type PushScanFile,
  type PushScanner,
} from "@werft-ai/platform";
import type { GitCommandResult } from "@werft-ai/system";

// Some 400,000 changed files, or the diff of a file as large as GitHub takes.
const MAX_READ_BYTES = 128 * 1024 * 1024;
/** GitHub takes no file past this. */
const MAX_FILE_BYTES = 100 * 1024 * 1024;
// What one scan is handed, so that a push's files are not all on disk at once.
const SCAN_BYTES = 64 * 1024 * 1024;
const SCAN_FILES = 1_000;
const NO_BLOB = /^0+$/;

/** What a new commit made of one file, against each of its parents. */
type Change = {
  commit: string;
  path: string;
  /** Null in the place of a parent without the file. */
  before: ReadonlyArray<string | null>;
  blob: string;
};

type Run = (
  args: readonly string[],
  outputLimitBytes?: number,
) => Promise<GitCommandResult>;

export type PushSecrets =
  | { status: "clean" }
  /** Where, one to a line and never the value; `total` may be more. */
  | { status: "found"; files: string[]; total: number }
  /** `detail` is safe to log. */
  | { status: "unfinished"; detail: string };

/**
 * Looks for secrets in what the commits of `tip` that `not` does not hold add:
 * every version of every file, the commit messages, and any file of a name a
 * session may not read. A line a parent already has is not the push's to
 * answer for, also when its file was renamed or merged.
 *
 * `run` is git in a bare repository of the caller's own. The files are written
 * out under names of ours, so no attribute or settings file among them
 * applies to them.
 */
export async function pushSecrets(input: {
  run: Run;
  /** Holds the files while they are read; removed after. */
  directory: string;
  tip: string;
  not: readonly string[];
  /** Fingerprints a person let by: `[<commit>:]<path>:<rule>:<line>`. */
  ignored: ReadonlySet<string>;
  scanner: PushScanner;
  deadline: number;
}): Promise<PushSecrets> {
  const { run, scanner, deadline, ignored } = input;
  const range = [input.tip, "--not", ...input.not];
  const log = (...args: string[]) =>
    run(
      ["log", "-z", "--no-color", "--no-show-signature", ...args, ...range],
      MAX_READ_BYTES,
    );
  const [listed, said] = await Promise.all([
    log("--format=%H", "-c", "--raw", "--root", "-M", "--no-abbrev"),
    log("--format=%H%n%B"),
  ]);
  const changes = whole(listed) ? parseChanges(listed.stdout) : null;
  if (changes === null || !whole(said)) {
    return unfinished("the new commits could not be listed");
  }

  const places: string[] = [];
  let total = 0;
  const found = (place: string) => {
    total += 1;
    if (places.length < MAX_PUSH_REFUSAL_FILES) places.push(place);
  };
  for (const { commit, path } of changes) {
    if (isSecretFileName(path)) {
      found(`${shown(path)} (secret file name, commit ${short(commit)})`);
    }
  }

  const directory = join(input.directory, "scan");
  await mkdir(directory);
  try {
    const messages = said.stdout.split("\0").filter((message) => message);
    const written = await Promise.all(
      messages.map(async (message, at) => {
        const from = join(directory, `message-${at}`);
        await writeFile(from, message.slice(message.indexOf("\n") + 1));
        return { from, path: "message" };
      }),
    );
    for (let at = 0; at < written.length; at += SCAN_FILES) {
      const scan = await scanner.scan(
        written.slice(at, at + SCAN_FILES),
        deadline,
      );
      if (scan.kind === "failed") return failedScan(scan);
      for (const { at: index, line, rule } of scan.findings) {
        const commit = messages[at + index]?.slice(0, 40) ?? "";
        found(`commit message line ${line} (${rule}, commit ${short(commit)})`);
      }
    }

    // One version of a file is read once, however many commits hold it. Its
    // name stays with it, as some rules go by the name.
    const versions = new Map<string, Change[]>();
    for (const change of changes) {
      const key = `${change.blob} ${basename(change.path)}`;
      const same = versions.get(key);
      if (same === undefined) versions.set(key, [change]);
      else same.push(change);
    }
    const blobs = [...versions.values()];
    const batches = await writeIndex(run, blobs);
    if (typeof batches === "string") return unfinished(batches);
    const addedLines = linesAdded(run);
    for (const batch of batches) {
      const out = join(directory, "files");
      const files: PushScanFile[] = [];
      const checkedOut = await run([
        "--work-tree",
        directory,
        "checkout-index",
        `--prefix=${out}/`,
        "--",
        ...batch.map(String),
      ]);
      if (checkedOut.exitCode !== 0) {
        return unfinished("the new files could not be written out");
      }
      for (const at of batch) {
        const path = blobs[at]?.[0]?.path ?? "";
        files.push({ from: join(out, String(at)), path });
      }
      const scan = await scanner.scan(files, deadline);
      if (scan.kind === "failed") return failedScan(scan);
      await rm(out, { recursive: true, force: true });
      for (const finding of scan.findings) {
        const { line, lastLine, rule } = finding;
        for (const change of blobs[batch[finding.at] ?? -1] ?? []) {
          const { commit, path } = change;
          const fingerprint = `${path}:${rule}:${line}`;
          if (
            ignored.has(fingerprint) ||
            ignored.has(`${commit}:${fingerprint}`) ||
            !(await addedLines(change, line, lastLine))
          ) {
            continue;
          }
          found(`${shown(path)}:${line} (${rule}, commit ${short(commit)})`);
        }
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  return total === 0
    ? { status: "clean" }
    : { status: "found", files: places, total };
}

/**
 * Names each file by its place in git's index and answers the places in
 * parts one scan takes, or why it could not.
 */
async function writeIndex(
  run: Run,
  blobs: ReadonlyArray<readonly Change[]>,
): Promise<number[][] | string> {
  const emptied = await run(["read-tree", "--empty"]);
  if (emptied.exitCode !== 0) return "the new files could not be listed";
  for (let at = 0; at < blobs.length; at += SCAN_FILES) {
    const added = await run([
      "update-index",
      "--add",
      ...blobs
        .slice(at, at + SCAN_FILES)
        .flatMap((changes, index) => [
          "--cacheinfo",
          `100644,${changes[0]?.blob},${at + index}`,
        ]),
    ]);
    if (added.exitCode !== 0) return "the new files could not be listed";
  }
  if (blobs.length === 0) return [];
  const sized = await run(
    ["ls-files", "-z", "--format=%(objectsize) %(path)"],
    MAX_READ_BYTES,
  );
  if (!whole(sized)) return "the new files' sizes could not be read";
  const batches: number[][] = [];
  let bytes = Number.POSITIVE_INFINITY;
  for (const line of sized.stdout.split("\0").filter((entry) => entry)) {
    const [size = Number.NaN, at = Number.NaN] = line.split(" ").map(Number);
    if (!(size <= MAX_FILE_BYTES)) return "a new file is too large to read";
    const last = batches.at(-1);
    if (
      last === undefined ||
      bytes + size > SCAN_BYTES ||
      last.length === SCAN_FILES
    ) {
      batches.push([at]);
      bytes = size;
    } else {
      last.push(at);
      bytes += size;
    }
  }
  return batches.flat().length === blobs.length
    ? batches
    : "the new files' sizes could not be read";
}

/** Whether a change adds one of the lines, against every parent. */
function linesAdded(run: Run) {
  const known = new Map<string, Promise<ReadonlyArray<[number, number]>>>();
  const between = async (
    before: string,
    after: string,
  ): Promise<ReadonlyArray<[number, number]>> => {
    const diff = await run(
      [
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "--text",
        "-U0",
        before,
        after,
      ],
      MAX_READ_BYTES,
    );
    // One that cannot be read whole leaves every line the push's.
    if (!whole(diff)) return [[1, Number.POSITIVE_INFINITY]];
    return [...diff.stdout.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)].map(
      ([, first, count]) => [
        Number(first),
        Number(first) + Number(count ?? 1) - 1,
      ],
    );
  };
  return async (
    { before, blob }: Change,
    line: number,
    lastLine: number,
  ): Promise<boolean> => {
    for (const parent of before) {
      if (parent === null) continue;
      const key = `${parent} ${blob}`;
      const ranges = known.get(key) ?? between(parent, blob);
      known.set(key, ranges);
      if (
        !(await ranges).some(
          ([first, last]) => first <= lastLine && line <= last,
        )
      ) {
        return false;
      }
    }
    return true;
  };
}

/**
 * `git log -z --format=%H -c --raw -M`: each commit's id, then a record per
 * file (`:<mode> <mode> <blob> <blob> <letter>`, with a colon, a mode and a
 * blob more for each further parent) and its name, or both of a renamed one's.
 * A deleted file and a submodule bring no content. Null for anything else.
 */
export function parseChanges(output: string): Change[] | null {
  const changes: Change[] = [];
  const tokens = output.split("\0");
  let commit = "";
  for (let at = 0; at < tokens.length; at += 1) {
    const token = (tokens[at] ?? "").replace(/^\n/, "");
    if (token === "") continue;
    if (/^[0-9a-f]{40}$/.test(token)) {
      commit = token;
      continue;
    }
    const parents = /^:+/.exec(token)?.[0].length ?? 0;
    const fields = token.slice(parents).split(" ");
    if (commit === "" || parents === 0 || fields.length !== 2 * parents + 3) {
      return null;
    }
    const letters = fields.at(-1) ?? "";
    if (parents === 1 && /^[RC]/.test(letters)) at += 1;
    at += 1;
    const path = tokens[at];
    const mode = fields[parents];
    const blob = fields[2 * parents + 1];
    if (!path || mode === undefined || blob === undefined) return null;
    if (NO_BLOB.test(mode) || mode === "160000") continue;
    changes.push({
      commit,
      path,
      before: fields
        .slice(parents + 1, 2 * parents + 1)
        .map((parent, index) =>
          NO_BLOB.test(parent) || fields[index] === "160000" ? null : parent,
        ),
      blob,
    });
  }
  return changes;
}

/** The fingerprints of a `.gitleaksignore`. */
export const parseIgnored = (text: string): ReadonlySet<string> =>
  new Set(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#")),
  );

const whole = (result: GitCommandResult) =>
  result.exitCode === 0 && result.truncated !== true;

const unfinished = (detail: string): PushSecrets => ({
  status: "unfinished",
  detail,
});

const failedScan = (scan: { reason: string; detail?: string }) =>
  unfinished(
    `the secret scan gave no answer: ${scan.reason}${scan.detail === undefined ? "" : ` (${scan.detail})`}`,
  );

const short = (commit: string) => commit.slice(0, 12);

/** A name as one line of an answer: a repository may name a file anything. */
const shown = (path: string) =>
  path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?").slice(0, 300);
