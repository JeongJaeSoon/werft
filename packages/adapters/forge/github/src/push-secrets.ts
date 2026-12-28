import { mkdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { MAX_PUSH_REFUSAL_FILES } from "@werft-ai/contracts";
import {
  isSecretFileName,
  type PushScanFile,
  type PushScanner,
  type PushScanResult,
  secretFilePlace,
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
  /** No parent has a file of this name. */
  named: boolean;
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
 * every version of every file, the files' names, the commits themselves as
 * they are stored (who made them and the message), and any file of a name a
 * session may not read; and in the tags pushed with them. A line or a name a
 * parent already has is not the push's to answer for, also when its file was
 * renamed or merged.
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
  /** The tag objects the push brings, as they are stored. */
  tags: readonly string[];
  /** Fingerprints a person let by: `[<commit>:]<path>:<rule>:<line>`. */
  ignored: ReadonlySet<string>;
  sessionId: string;
  scanner: PushScanner;
}): Promise<PushSecrets> {
  const { run, scanner, sessionId, ignored } = input;
  const range = [input.tip, "--not", ...input.not];
  const log = (...args: string[]) =>
    run(
      ["log", "-z", "--no-color", "--no-show-signature", ...args, ...range],
      MAX_READ_BYTES,
    );
  const [listed, said] = await Promise.all([
    log("--format=%H", "-c", "--raw", "--root", "-M", "--no-abbrev"),
    // Not converted from the encoding a commit names: GitHub gets the bytes.
    log("--format=raw", "--encoding=none", "--no-mailmap"),
  ]);
  const changes = whole(listed) ? parseChanges(listed.stdout) : null;
  const commits = whole(said) ? parseCommits(said.stdout) : null;
  if (changes === null || commits === null) {
    return unfinished("the new commits could not be listed");
  }

  const places = new Set<string>();

  const directory = join(input.directory, "scan");
  await mkdir(directory);
  try {
    const paths = [...new Set(changes.map(({ path }) => path))];
    const held = await secretNames(paths, { directory, sessionId, scanner });
    if (held.kind === "failed") return failedScan(held);
    const shown = (path: string) =>
      held.rules.has(path) ? WITHHELD : oneLine(path).slice(0, 300);
    for (const { commit, path, named } of changes) {
      const rule = held.rules.get(path);
      if (named && rule !== undefined) {
        places.add(`the name of a file (${rule}, commit ${short(commit)})`);
      }
      if (isSecretFileName(path)) {
        places.add(secretFilePlace(shown(path), short(commit)));
      }
    }

    const texts = [
      ...commits.map(({ commit, ...text }) => ({
        ...text,
        what: "commit",
        by: `, commit ${short(commit)}`,
      })),
      ...input.tags.map((text) => ({
        text,
        above: linesAbove(text),
        what: "tag",
        by: "",
      })),
    ];
    const written = await Promise.all(
      texts.map(async ({ text, what }, at) => {
        const from = join(directory, `text-${at}`);
        await writeFile(from, text);
        return { from, path: what };
      }),
    );
    for (let at = 0; at < written.length; at += SCAN_FILES) {
      const scan = await scanner.scan(
        written.slice(at, at + SCAN_FILES),
        sessionId,
      );
      if (scan.kind === "failed") return failedScan(scan);
      for (const { at: index, line, rule } of scan.findings) {
        const { what = "", by = "", above = 0 } = texts[at + index] ?? {};
        const place =
          line > above
            ? `${what} message line ${line - above}`
            : `${what} author or header`;
        places.add(`${place} (${rule}${by})`);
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
      const scan = await scanner.scan(files, sessionId);
      if (scan.kind === "failed") return failedScan(scan);
      await rm(out, { recursive: true, force: true });
      for (const finding of scan.findings) {
        const { line, lastLine, rule, byWorkspace = false } = finding;
        for (const change of blobs[batch[finding.at] ?? -1] ?? []) {
          const { commit, path } = change;
          const fingerprint = `${path}:${rule}:${line}`;
          if (
            (!byWorkspace &&
              (ignored.has(fingerprint) ||
                ignored.has(`${commit}:${fingerprint}`))) ||
            !(await addedLines(change, line, lastLine))
          ) {
            continue;
          }
          places.add(
            `${shown(path)}:${line} (${rule}, commit ${short(commit)})`,
          );
        }
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
  return places.size === 0
    ? { status: "clean" }
    : {
        status: "found",
        files: [...places].slice(0, MAX_PUSH_REFUSAL_FILES),
        total: places.size,
      };
}

/** In the place of a file name that holds a secret itself. */
const WITHHELD = "[a file whose name is withheld]";

/** The names among `paths` that hold a secret, each with its rule. */
async function secretNames(
  paths: readonly string[],
  input: { directory: string; sessionId: string; scanner: PushScanner },
): Promise<
  | { kind: "scanned"; rules: ReadonlyMap<string, string> }
  | Extract<PushScanResult, { kind: "failed" }>
> {
  const rules = new Map<string, string>();
  if (paths.length === 0) return { kind: "scanned", rules };
  const from = join(input.directory, "names");
  await writeFile(from, paths.map((path) => oneLine(path)).join("\n"));
  const scan = await input.scanner.scan(
    [{ from, path: "names" }],
    input.sessionId,
  );
  if (scan.kind === "failed") return scan;
  for (const { line, lastLine, rule } of scan.findings) {
    for (const path of paths.slice(line - 1, lastLine)) rules.set(path, rule);
  }
  return { kind: "scanned", rules };
}

/** The names as an answer may carry them; null when they were not checked. */
export async function withheldNames(
  paths: readonly string[],
  input: { directory: string; sessionId: string; scanner: PushScanner },
): Promise<string[] | null> {
  const held = await secretNames(paths, input);
  return held.kind === "failed"
    ? null
    : paths.map((path) => (held.rules.has(path) ? WITHHELD : path));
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
      named: !/[MT]/.test(letters),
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

/**
 * `git log -z --format=raw`: each commit as it is stored, behind its id and
 * with the message set in by four spaces. `above` is how many lines of `text`
 * come before the message. Null for anything else.
 */
export function parseCommits(
  output: string,
): Array<{ commit: string; text: string; above: number }> | null {
  const commits: Array<{ commit: string; text: string; above: number }> = [];
  for (const entry of output.split("\0")) {
    if (entry === "") continue;
    const [, commit, stored] =
      /^commit ([0-9a-f]{40})\n(tree [\s\S]*)$/.exec(entry) ?? [];
    if (commit === undefined || stored === undefined) return null;
    const end = stored.indexOf("\n\n");
    const header = end < 0 ? stored : stored.slice(0, end);
    const message = end < 0 ? "" : stored.slice(end + 2);
    const text = `${header}\n\n${message.replace(/^ {4}/gm, "")}`;
    commits.push({ commit, text, above: linesAbove(text) });
  }
  return commits;
}

/** How many lines a commit or a tag has before its message. */
const linesAbove = (text: string) =>
  (text.split("\n\n", 1)[0] ?? "").split("\n").length + 1;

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
const oneLine = (path: string) =>
  path.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "?");
