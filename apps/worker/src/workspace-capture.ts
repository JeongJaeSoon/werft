import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { type FileHandle, lstat, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
  MAX_UNRESTORED_PATHS,
  UNRESTORED_PATH_PATTERN,
} from "@werft-ai/contracts";
import {
  CHECKPOINT_BRANCH_PREFIX,
  CHECKPOINT_HEAD_REF,
  CHECKPOINT_INDEX_REF,
  CHECKPOINT_INSTRUCTIONS_REF,
  CHECKPOINT_SOURCE_PREFIX,
  CHECKPOINT_UPSTREAM_PREFIX,
  CHECKPOINT_WORKTREE_REF,
  DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES,
  gitBundleOffersFrom,
  MAX_CHECKPOINT_SOURCES,
  OutsideError,
  openWorkspaceFile,
  UNTRACKED_PART_BYTES,
} from "@werft-ai/runtime-core";
import type { GitResourceLimits } from "@werft-ai/system";
import { copyIndex, required, unrepresentable } from "./capture-checks.ts";
import type { GitExtras } from "./git-environment.ts";
import { bundleHeader, lightObjects } from "./light-bundle.ts";
import {
  check,
  filterOverrides,
  type Git,
  GitOutputLimitError,
  GitResourceLimitError,
  type GitResult,
  LOCAL_DEADLINE_MS,
  runGit,
  runGitBytes,
  workerScratch,
} from "./workspace.ts";

/**
 * What one checkpoint pins of the workspace: a bundle that can recreate the
 * commit on its own, and the untracked files git does not carry.
 */
export type WorkspaceCapture = {
  /** Written where the caller asked (`bundlePath`), and never read into memory. */
  bundle: {
    bytes: number;
    path: string;
    sha256: string;
    /** Every ref's object id, which a later bundle may build on. */
    tips: string[];
    /** Whether it builds on the `base` it was given, or stands alone. */
    incremental: boolean;
  };
  /** The snapshot commit, `refs/checkpoint/worktree` in the bundle. */
  gitCommit: string;
  /**
   * The commit HEAD is on. It is not `gitCommit` exactly when tracked files
   * were left uncommitted and `gitCommit` is the platform's snapshot.
   */
  headCommit: string;
  /**
   * Paths .gitignore keeps out of the capture, a directory as one entry
   * ending in `/`: `count` in all, `paths` the first of them in name
   * order that may be shown. Werft's own instruction files are not among
   * them, since every restore writes those again.
   */
  ignored: { count: number; paths: string[] };
  /**
   * Set when the bundle leaves out the remote's history: what the manifest's
   * `remoteBase` names, and `carried` for the next capture's `remoteBase`.
   */
  remoteBase?: { carried: string[]; commits: string[]; needs: string[] };
  /** Local branches kept so a push can name them, newest commit first. */
  sources: Array<{ commit: string; name: string }>;
  /**
   * Hashed, never held: a file is read again, from the workspace, when its
   * parts are uploaded. Each part is at most `partBytes`, in file order.
   */
  untracked: UntrackedCapture[];
};

export type UntrackedCapture = {
  bytes: number;
  executable: boolean;
  parts: Array<{ bytes: number; offset: number; sha256: string }>;
  path: string;
};

export type WorkspaceCaptureResult =
  | { capture: WorkspaceCapture; status: "captured" }
  | {
      reason: string;
      status: "refused";
      /**
       * Set when what the workspace holds is too large to pin: the untracked
       * files over `maxUntrackedBytes` or `maxUntrackedFiles`, the bundle over
       * `maxBundleBytes`, or the tracked files over `maxFileBytes` or
       * `maxStagedBytes`. Fixed by
       * removing files, never by trying again.
       */
      overLimit?: true;
    };

type WorkspaceMarker =
  | { digest: string; status: "marked" }
  | { reason: string; status: "refused" };

export type WorkspaceCaptureLimits = {
  /**
   * At most `DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES`: the control plane refuses
   * anything larger. The bundle goes to disk and is streamed from
   * there, so what it costs is workspace quota, not memory.
   */
  maxBundleBytes: number;
  /**
   * Any one tracked file on disk. A restore writes each one back under a file
   * size limit (`checkpointGitLimits`), so a capture refuses what that would
   * refuse rather than pin a checkpoint no worker can resume from.
   */
  maxFileBytes: number;
  /** The workspace index is copied whole before anything reads it. */
  maxIndexBytes: number;
  /**
   * Tracked files that differ from the index, summed before `add -u` writes
   * them into the scratch object store: the bundle limit is only known once
   * that disk is spent.
   */
  maxStagedBytes: number;
  /**
   * Distinct untracked bytes, one stored part counted once. The caller
   * passes what the checkpoint has left; past it the capture stops reading.
   */
  maxUntrackedBytes: number;
  maxUntrackedFiles: number;
  /** `UNTRACKED_PART_BYTES`; smaller only in tests. */
  partBytes: number;
};

/**
 * The bundle limit is the control plane's, which it verifies within its time
 * budgets. The untracked files are hashed and streamed, never held, so their
 * bound is the installation's `checkpoint_workspace_limit_bytes`, which the
 * publisher applies.
 */
export const DEFAULT_WORKSPACE_CAPTURE_LIMITS: WorkspaceCaptureLimits = {
  maxBundleBytes: DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES,
  maxFileBytes: 512 * 1024 * 1024,
  maxIndexBytes: 256 * 1024 * 1024,
  maxStagedBytes: 512 * 1024 * 1024,
  maxUntrackedBytes: CHECKPOINT_WORKSPACE_LIMIT_BYTES_DEFAULT,
  maxUntrackedFiles: 10_000,
  partBytes: UNTRACKED_PART_BYTES,
};

/**
 * A new file at least this large in a session without a repository travels
 * as an untracked file rather than in the bundle, whose limit is far below
 * what a checkpoint may hold.
 */
export const LARGE_NEW_FILE_BYTES = 8 * 1024 * 1024;

/**
 * Whether a capture carries the index (`CHECKPOINT_INDEX_REF`) by default.
 * Off until the release after the one whose API and restore accept that
 * ref: an older API's finalize refuses it, and so every checkpoint.
 */
export const CHECKPOINT_INDEX_WRITE = false;

/**
 * The bundles a capture may build on: the chain of the checkpoint
 * before it, as the control plane will check the new one against it.
 */
export type BundleBase = {
  /** Every ref tip the chain's bundles offer; a prerequisite must be one. */
  tips: readonly string[];
  /** What the new bundle may take of the chain's byte limit. */
  maxBytes: number;
};

export {
  CHECKPOINT_HEAD_REF,
  CHECKPOINT_INSTRUCTIONS_REF,
  CHECKPOINT_WORKTREE_REF,
};

/**
 * The instructions commit a capture pins, and where its objects are kept
 * when the workspace may no longer have them (a restore keeps them in a
 * repository of its own, outside the engine's reach).
 */
export type InstructionsPin = { commit: string; objects?: string };

// Neither side of a checkpoint may depend on the repository's own config:
// the restore runs in a fresh repository that has none, on Linux. With
// autocrlf off and eol at lf only `.gitattributes` converts, and it travels
// in the tree; safecrlf refuses a conversion that would not come back byte
// for byte. fileMode on, so a chmod the engine made is staged even in a
// checkout that was told to ignore modes. ignoreCase off, so an untracked `A`
// beside a tracked `a` is listed; symlinks on, so a file that replaced a
// tracked link is staged as the file it is. No attributes file outside the
// tree: the default one lives under the engine's HOME. No replace refs: they
// stay in the workspace, and HEAD read through one names a tree the bundled
// commit does not have. Full stat checks with ctime, so a file rewritten to
// its old size and mtime is still listed as changed when staging is sized;
// only one rewritten within the second its index entry was refreshed slips
// through (git keeps whole-second ctimes unless built with USE_NSEC), and
// what that stages is bounded by the tracked bytes the workspace quota holds.
//
// One pack thread, for `checkpointGitLimits`: each thread takes a malloc
// arena of its own out of the address space, and left alone git starts one
// per host CPU whatever the container's CPU share. `index-pack` reads the
// same setting, so a restore's delta resolution is one thread too.
export const CHECKPOINT_GIT_CONFIG: Array<[string, string]> = [
  ["core.attributesFile", "/dev/null"],
  ["core.autocrlf", "false"],
  ["core.checkStat", "default"],
  ["core.eol", "lf"],
  ["core.fileMode", "true"],
  ["core.ignoreCase", "false"],
  ["core.safecrlf", "true"],
  ["core.symlinks", "true"],
  ["core.trustctime", "true"],
  ["core.useReplaceRefs", "false"],
  ["pack.threads", "1"],
];

/**
 * Address space for each capture or restore git: resolving a delta near
 * `maxFileBytes` holds base and result at once, and staging a file that needs
 * converting has the same shape. This matches the control plane's
 * `DEFAULT_MAX_GIT_MEMORY_BYTES` and is deliberately independent of the
 * container memory setting.
 */
const CHECKPOINT_GIT_MEMORY_BYTES = 1536 * 1024 * 1024;
/** Compression's worst case on top of the largest file: zlib adds ~0.03%. */
const FILE_SIZE_SLACK_BYTES = 16 * 1024 * 1024;

/**
 * What each git in a capture or a restore may use, so that a repository the
 * engine built cannot take the worker's memory, disk or CPU with it. The
 * largest file either writes is a tracked file (as a loose object, or back
 * into the tree) or the index; packs are bounded by the bundle, well below.
 * CPU gets the wall-clock deadline: one thread cannot use more, and a helper
 * left running after git exits gets no more than that either.
 */
export function checkpointGitLimits(
  limits: WorkspaceCaptureLimits = DEFAULT_WORKSPACE_CAPTURE_LIMITS,
): GitResourceLimits {
  return {
    cpuSeconds: Math.ceil(LOCAL_DEADLINE_MS / 1000),
    fileSizeBytes:
      Math.max(limits.maxFileBytes, limits.maxIndexBytes) +
      FILE_SIZE_SLACK_BYTES,
    memoryBytes: CHECKPOINT_GIT_MEMORY_BYTES,
  };
}

/**
 * The same ceilings for a read-only probe (the request_push precheck, the
 * attribution check) whose deadline is shorter: CPU gets that deadline.
 */
export function probeGitLimits(deadlineMs: number): GitResourceLimits {
  return {
    ...checkpointGitLimits(),
    cpuSeconds: Math.ceil(deadlineMs / 1000),
  };
}

/**
 * What any one git call in a capture may print before it is killed: the
 * tracked-file listings grow with the repository, and nothing else bounds
 * them.
 */
const OUTPUT_LIMIT_BYTES = 256 * 1024 * 1024;
/** The longest path Linux hands back, plus its NUL. */
const PATH_BYTES = 4096 + 1;

const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_EMAIL: "checkpoint@werft.invalid",
  GIT_AUTHOR_NAME: "Werft checkpoint",
  GIT_COMMITTER_EMAIL: "checkpoint@werft.invalid",
  GIT_COMMITTER_NAME: "Werft checkpoint",
};

/**
 * Captures the workspace at `root` without changing anything in it.
 *
 * The engine's HEAD, index and object store are left as they are. The
 * working tree is staged into a copy of the index, and every object that
 * produces — blobs, the tree, the snapshot commit — is written to a scratch
 * repository that reads the workspace's objects through an alternate. The
 * bundle is built there too, under refs that exist nowhere else:
 *
 * - `refs/checkpoint/head`: the commit HEAD is on;
 * - `refs/checkpoint/worktree`: the tree as it is on disk, committed on top
 *   of HEAD when it differs and HEAD itself when it does not. This is the
 *   manifest's `gitCommit`.
 * - `refs/heads/<branch>`: HEAD's branch, when HEAD is on one.
 * - `refs/checkpoint/upstream/heads/<name>`: the commit `origin/<name>` is
 *   at, when HEAD's branch tracks it (`originUpstream`).
 * - `refs/checkpoint/instructions`: the `instructions` commit, when given.
 *   It comes from the caller's memory, never from a ref the engine can move.
 * - `refs/checkpoint/index`: the index as the engine left it, committed on
 *   top of HEAD, when `writeIndex` and it differs from HEAD.
 *
 * so a restore can put the same branch at the same commit and leave the
 * uncommitted edits uncommitted, rather than handing the engine a history
 * with a commit it never made.
 *
 * Given a `base`, the bundle leaves out what the base's tips reach, and
 * needs only commits the base offers as ref tips. A ref whose commit the
 * base already has is carried by an annotated tag over it, since a bundle
 * cannot name a commit it leaves out. When the result would not be one the
 * control plane accepts on that base — a prerequisite that is no tip (a
 * history rewritten under it), or over what the chain has left of the byte
 * limit — the bundle stands alone instead.
 *
 * A workspace whose state this cannot represent exactly is refused, never
 * approximated: an unborn HEAD, a shallow or partial clone, sparse checkout,
 * a split index, unmerged paths, entries marked assume-unchanged or
 * skip-worktree (their disk content is not what `add -u` stages), tracked
 * submodules, untracked symlinks, a tracked path that is now a special file,
 * and untracked nested repositories. An untracked special file (a FIFO,
 * say) is neither refused nor captured: git does not list it as untracked,
 * so it is left out, and a resumed session starts without it. Ignored
 * files are not captured at all — build output and dependencies, but also an
 * ignored `.env`; a resumed session starts without them.
 *
 * Git reads the repository's metadata as the engine left it, links
 * included: `.git/objects` or a ref pointed elsewhere is followed, and what
 * it reaches is bundled into this session's own checkpoint. That grants
 * nothing, because the engine runs as the worker's user and can read, and
 * commit, whatever this can. Running the engine under a user of its own
 * would make it a boundary; capture then has to read metadata the way
 * restore writes files, without following links.
 */
type WorkspaceCaptureInput = {
  root: string;
  /** A path in a directory the caller owns and removes. */
  bundlePath: string;
  signal: AbortSignal;
  limits?: WorkspaceCaptureLimits;
  instructions?: InstructionsPin;
  base?: BundleBase;
  /**
   * For a session without a repository: first marks every new file in the
   * workspace's own index intent-to-add, the one change a capture makes, so
   * the files ride the bundle — symlinks included, which the untracked
   * path refuses — rather than travel as untracked files. A regular file of
   * `LARGE_NEW_FILE_BYTES` or more is left unmarked and travels untracked.
   */
  markNewFiles?: boolean;
  /**
   * Carry every local branch (`CHECKPOINT_SOURCE_PREFIX`). An older API
   * refuses the manifest field and an older verifier refuses the refs, so the
   * API is rolled out before the workers that set this.
   */
  keepBranches?: boolean;
  /** Carry the index; `CHECKPOINT_INDEX_WRITE` when not given. */
  writeIndex?: boolean;
  /**
   * Leave out what a remote already has: `commits` are those the worker
   * itself fetched from it, and `carried` what the bundles this one builds on
   * hold of the remote's trees and files. A bundle then needs the remote to be
   * opened (`light-bundle.ts`). Commits this workspace no longer holds are
   * dropped; with none left the bundle is a whole one.
   */
  remoteBase?: { carried?: readonly string[]; commits: readonly string[] };
  /** For tests that need procfs to be missing. */
  fdDirectory?: string;
  /**
   * The runtime's instruction file names the worker places at the root:
   * ignored, and written again by every restore, so not listed as ignored.
   */
  instructionFiles?: readonly string[];
};

export async function captureWorkspace(
  input: WorkspaceCaptureInput,
): Promise<WorkspaceCaptureResult> {
  const limits = input.limits ?? DEFAULT_WORKSPACE_CAPTURE_LIMITS;
  if (input.markNewFiles === true) {
    const marked = await markNewFiles(input.root, input.signal, limits);
    if (marked !== undefined) return { status: "refused", reason: marked };
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const before = await workspaceMarker(input.root, input.signal, limits);
    if (before.status === "refused") return before;
    let result: WorkspaceCaptureResult | undefined;
    let failure: unknown;
    try {
      result = await captureWorkspaceOnce(input);
    } catch (error) {
      if (input.signal.aborted) throw error;
      failure = error;
    }
    const after = await workspaceMarker(input.root, input.signal, limits);
    if (after.status === "refused") {
      await rm(input.bundlePath, { force: true });
      return after;
    }
    if (before.digest === after.digest) {
      if (failure !== undefined) throw failure;
      if (result === undefined)
        throw new Error("workspace capture returned no result");
      return result;
    }
    await rm(input.bundlePath, { force: true });
  }
  return {
    status: "refused",
    reason: "the workspace changed during both checkpoint capture attempts",
  };
}

/**
 * Marks the untracked, unignored paths intent-to-add in the workspace's own
 * index, under the capture's settings and limits, its filter drivers
 * emptied. Only those: `add --all` would also stage tracked paths, turning an
 * unmerged path into a resolved one the capture no longer refuses. A `.git`
 * that is no directory is left for the capture to refuse.
 */
async function markNewFiles(
  root: string,
  signal: AbortSignal,
  limits: WorkspaceCaptureLimits,
): Promise<string | undefined> {
  const gitDirectory = join(root, ".git");
  const found = await lstat(gitDirectory).catch(() => null);
  if (found?.isDirectory() !== true) return undefined;
  const neutralized: Array<[string, string]> = [];
  const options = {
    cwd: root,
    extra: {
      config: CHECKPOINT_GIT_CONFIG,
      env: { GIT_DIR: gitDirectory, GIT_WORK_TREE: root },
    },
    limits: checkpointGitLimits(limits),
    network: null,
    overrides: neutralized,
    redact: (text: string) => text,
    signal,
  };
  neutralized.push(...(await filterOverrides((args) => runGit(args, options))));
  const listed = await runGitBytes(
    ["ls-files", "-z", "--others", "--exclude-standard"],
    { ...options, maxStdoutBytes: OUTPUT_LIMIT_BYTES },
  );
  if (listed.code !== 0) {
    return `new files cannot be listed: ${lastLine({ ...listed, stdout: "" })}`;
  }
  if (listed.stdout.byteLength === 0) return undefined;
  const pathspec = await withoutLargeFiles(root, listed.stdout);
  if (pathspec.byteLength === 0) return undefined;
  const scratch = await workerScratch(root, "mark");
  if (scratch === undefined) return undefined;
  try {
    const paths = join(scratch, "paths");
    await writeFile(paths, pathspec);
    const marked = await runGit(
      [
        "--literal-pathspecs",
        "add",
        "--intent-to-add",
        `--pathspec-from-file=${paths}`,
        "--pathspec-file-nul",
      ],
      options,
    );
    return marked.code === 0
      ? undefined
      : `new files cannot be marked intent-to-add: ${lastLine(marked)}`;
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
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

async function captureWorkspaceOnce(
  input: WorkspaceCaptureInput,
): Promise<WorkspaceCaptureResult> {
  const { root, signal } = input;
  const limits = input.limits ?? DEFAULT_WORKSPACE_CAPTURE_LIMITS;
  const refused = (reason: string): WorkspaceCaptureResult => ({
    status: "refused",
    reason,
  });
  const tooLarge = (reason: string): WorkspaceCaptureResult => ({
    status: "refused",
    reason,
    overLimit: true,
  });
  const gitDirectory = join(root, ".git");
  const scratch = await workerScratch(root, "capture");
  if (scratch === undefined) {
    return refused("the workspace .git is not a directory");
  }
  try {
    const repository = join(scratch, "checkpoint.git");
    const neutralized: Array<[string, string]> = [];
    const gitLimits = checkpointGitLimits(limits);
    const runBytes = captureGit(root, limits, signal, neutralized);
    const run = async (
      args: string[],
      env: Record<string, string>,
    ): Promise<GitResult> => {
      const result = await runBytes(args, env);
      return { ...result, stdout: new TextDecoder().decode(result.stdout) };
    };
    const workspace: Git = (args) =>
      run(args, { GIT_DIR: gitDirectory, GIT_WORK_TREE: root });
    neutralized.push(...(await filterOverrides(workspace)));

    const index = join(scratch, "index");
    const early = await beforeStaging(runBytes, root, index, limits, signal);
    if (typeof early !== "string") return early;
    const headCommit = early;
    await check(
      run(["init", "--quiet", "--bare", repository], {}),
      "init scratch",
    );
    const pin = input.instructions;
    await writeFile(
      join(repository, "objects", "info", "alternates"),
      [join(gitDirectory, "objects"), pin?.objects]
        .filter((directory) => directory !== undefined)
        .map((directory) => `${directory}\n`)
        .join(""),
    );
    // Stages into the copy and writes objects into the scratch repository;
    // the workspace's own index and object store are only read. The scratch
    // repository is the GIT_DIR too, so nothing only the workspace's
    // repository holds — `info/attributes`, its config — shapes what is
    // staged: a restore has neither.
    // `--renormalize` re-reads every tracked file rather than trusting the
    // index's stat data, which an edit that kept size and mtime slips past.
    // Deliberately simple: every capture hashes the whole tree; revisit with
    // if that shows in turn latency.
    const staging: GitExtras["env"] = {
      GIT_DIR: repository,
      GIT_INDEX_FILE: index,
      GIT_WORK_TREE: root,
    };
    const stage = (args: string[], env: Record<string, string> = {}) =>
      run(args, { ...staging, ...env });
    // Before anything is staged into the copy, it is still the engine's index.
    // write-tree leaves intent-to-add entries out, as a restore expects.
    const indexTree =
      (input.writeIndex ?? CHECKPOINT_INDEX_WRITE)
        ? (await required(stage(["write-tree"]), "write-tree")).trim()
        : undefined;
    // No `.` pathspec: on an empty index (a local git whose engine wrote
    // nothing) it matches nothing, and git calls that an error.
    let added = await stage(["add", "--update"]);
    if (added.code === 0) {
      added = await stage(["add", "--renormalize", "--", ":/"]);
    }
    if (added.code !== 0) {
      return refused(`the working tree cannot be staged: ${lastLine(added)}`);
    }
    const endings = await lineEndingProblem((args) => runBytes(args, staging));
    if (endings !== undefined) return refused(endings);
    // `ident` collapses `$Id: <blob> $` as it stages, and a checkout expands
    // it to the new blob's id: a changed file would come back with other
    // bytes than it had.
    const expanded = await required(
      stage([
        "diff-index",
        "--cached",
        "--name-only",
        headCommit,
        "--",
        ":(attr:ident)",
      ]),
      "diff-index",
    );
    const identFile = expanded.split("\n").find((path) => path !== "");
    if (identFile !== undefined) {
      return refused(
        `${identFile} has the ident attribute and changed, and a restore would rewrite its $Id$`,
      );
    }
    const tree = (await required(stage(["write-tree"]), "write-tree")).trim();
    const headTree = (
      await required(
        workspace(["rev-parse", `${headCommit}^{tree}`]),
        "rev-parse",
      )
    ).trim();
    const onHead = async (onto: string, message: string) =>
      (
        await required(
          stage(
            ["commit-tree", onto, "-p", headCommit, "-m", message],
            SNAPSHOT_IDENTITY,
          ),
          "commit-tree",
        )
      ).trim();
    const gitCommit =
      tree === headTree
        ? headCommit
        : await onHead(tree, "Werft checkpoint: working tree");
    const indexCommit =
      indexTree === undefined || indexTree === headTree
        ? undefined
        : await onHead(indexTree, "Werft checkpoint: index");

    // Bytes, decoded strictly: a lossy decode turns an untracked `a\xff`
    // into `a\ufffd`, which may be another file entirely — an ignored one.
    const paths = await untrackedPaths(runBytes, root, index, limits);
    if (!Array.isArray(paths)) return paths;

    const ignored = await ignoredPaths(
      new Set(input.instructionFiles),
      (args) =>
        runBytes(
          args,
          { GIT_DIR: gitDirectory, GIT_INDEX_FILE: index, GIT_WORK_TREE: root },
          IGNORED_LISTING_BYTES,
        ),
    );

    const branch = await workspace(["symbolic-ref", "--quiet", "HEAD"]);
    const refs: Array<[string, string]> = [
      [CHECKPOINT_HEAD_REF, headCommit],
      [CHECKPOINT_WORKTREE_REF, gitCommit],
    ];
    if (indexCommit !== undefined)
      refs.push([CHECKPOINT_INDEX_REF, indexCommit]);
    if (branch.code === 0) {
      const name = branch.stdout.trim();
      const valid = await workspace(["check-ref-format", name]);
      if (!name.startsWith("refs/heads/") || valid.code !== 0) {
        return refused(`HEAD is on a ref git would not restore: ${name}`);
      }
      refs.push([name, headCommit]);
      const upstream = await originUpstream(
        workspace,
        name.slice("refs/heads/".length),
      );
      if (upstream !== undefined) refs.push(upstream);
    }
    const sources =
      input.keepBranches === true ? await localSources(workspace) : [];
    const headBranch = branch.code === 0 ? branch.stdout.trim() : null;
    for (const source of sources) {
      if (`refs/heads/${source.name}` === headBranch) continue;
      refs.push([`${CHECKPOINT_SOURCE_PREFIX}${source.name}`, source.commit]);
    }
    const bundling = (args: string[]) => run(args, { GIT_DIR: repository });
    if (pin !== undefined) {
      // Gone once the engine pruned what no ref of its own still reached.
      const present = await bundling([
        "cat-file",
        "-e",
        `${pin.commit}^{commit}`,
      ]);
      if (present.code !== 0) {
        return refused(
          `the instructions commit ${pin.commit} is no longer in the repository`,
        );
      }
      refs.push([CHECKPOINT_INSTRUCTIONS_REF, pin.commit]);
    }
    // Written to disk under a file size limit one byte past the bundle's,
    // so an oversized history costs that much disk and is stopped there
    // (Linux; elsewhere it is measured once written). Undefined when it
    // came out over `maxBytes`.
    const bundleOnto = async (
      names: readonly string[],
      negatives: readonly string[],
      maxBytes: number,
    ) => {
      await rm(input.bundlePath, { force: true });
      try {
        const created = await runGitBytes(
          [
            "bundle",
            "create",
            "--quiet",
            input.bundlePath,
            ...names,
            ...(negatives.length === 0 ? [] : ["--not", ...negatives]),
          ],
          {
            cwd: root,
            extra: {
              config: CHECKPOINT_GIT_CONFIG,
              env: { GIT_DIR: repository },
            },
            limits: { ...gitLimits, fileSizeBytes: maxBytes + 1 },
            maxStdoutBytes: OUTPUT_LIMIT_BYTES,
            network: null,
            overrides: neutralized,
            redact: (text) => text,
            signal,
          },
        );
        if (created.code !== 0) {
          throw new OutsideError(
            "git",
            `git bundle create failed (exit ${created.code}): ${created.stderr.trim()}`,
          );
        }
      } catch (error) {
        if (
          error instanceof GitResourceLimitError &&
          error.limit === "file_size"
        ) {
          return undefined;
        }
        throw error;
      }
      const digest = await digestFile(input.bundlePath);
      return digest.bytes > maxBytes ? undefined : digest;
    };
    // The pack is written by `pack-objects` under a header of our own, since
    // `bundle create` would thin it against the remote's objects.
    const lightOnto = async (
      names: readonly string[],
      covered: readonly string[],
      chain: readonly string[],
      maxBytes: number,
    ) => {
      const listing = await lightObjects(
        (args) => required(bundling(args), args[0] ?? "git"),
        {
          carried: new Set(input.remoteBase?.carried),
          chain,
          covered,
          names,
          remote,
          snapshot: gitCommit,
        },
      );
      if (listing === undefined) return undefined;
      const tips = (
        await required(bundling(["rev-parse", ...names]), "rev-parse")
      )
        .split("\n")
        .filter((oid) => oid !== "");
      const header = bundleHeader(
        listing.prerequisites,
        names.map((name, at) => [name, tips[at] as string]),
      );
      let packed: Awaited<ReturnType<typeof runGitBytes>>;
      try {
        packed = await runGitBytes(
          ["pack-objects", "--stdout", "--delta-base-offset"],
          {
            cwd: root,
            extra: {
              config: CHECKPOINT_GIT_CONFIG,
              env: { GIT_DIR: repository },
            },
            input: `${listing.objects.join("\n")}\n`,
            limits: gitLimits,
            maxStdoutBytes: maxBytes + 1,
            network: null,
            overrides: neutralized,
            redact: (text) => text,
            signal,
          },
        );
      } catch (error) {
        if (error instanceof GitOutputLimitError) return undefined;
        throw error;
      }
      if (packed.code !== 0) {
        throw new OutsideError(
          "git",
          `git pack-objects failed (exit ${packed.code}): ${packed.stderr.trim()}`,
        );
      }
      await writeFile(
        input.bundlePath,
        Buffer.concat([Buffer.from(header), packed.stdout]),
      );
      const digest = await digestFile(input.bundlePath);
      return digest.bytes > maxBytes
        ? undefined
        : {
            ...digest,
            light: { carried: listing.carried, needs: listing.needs },
          };
    };
    const direct = async () => {
      for (const [name, oid] of refs) {
        await check(bundling(["update-ref", name, oid]), "update-ref");
      }
    };
    const base = input.base;
    // Only what is still here can be left out: the remote's commits the
    // worker fetched, and the snapshot commits and tags of earlier captures,
    // which lived only in their scratch repositories.
    const stillHere = async (oids: Iterable<string>) => {
      const here: string[] = [];
      for (const oid of new Set(oids)) {
        const present = await bundling(["cat-file", "-e", `${oid}^{commit}`]);
        if (present.code === 0) here.push(oid);
      }
      return here;
    };
    const remote = await stillHere(input.remoteBase?.commits ?? []);
    let built: (Written & { tips: string[]; incremental: boolean }) | undefined;
    // Leaves out `chain`'s tips and, for a light bundle, the remote's commits.
    const incremental = async (chain: string[], maxBytes: number) => {
      const negatives = [...remote, ...chain];
      await direct();
      const names: string[] = [];
      const covered: string[] = [];
      for (const [ref, oid] of refs) {
        const reached = await required(
          bundling(["rev-list", "-n", "1", oid, "--not", ...negatives]),
          "rev-list",
        );
        if (reached.trim() !== "") {
          names.push(ref);
          continue;
        }
        covered.push(oid);
        const name = ref.startsWith("refs/heads/")
          ? `${CHECKPOINT_BRANCH_PREFIX}${ref.slice("refs/".length)}`
          : ref;
        names.push(name);
        await check(
          run(
            [
              "-c",
              "tag.gpgSign=false",
              "-c",
              "tag.forceSignAnnotated=false",
              "tag",
              "--force",
              "-a",
              "-m",
              `Werft checkpoint: ${name}`,
              `werft/${name}`,
              oid,
            ],
            { GIT_DIR: repository, ...SNAPSHOT_IDENTITY },
          ),
          "tag",
        );
        await check(
          bundling(["update-ref", name, `refs/tags/werft/${name}`]),
          "update-ref",
        );
      }
      const digest: Written | undefined = await (remote.length === 0
        ? bundleOnto(names, negatives, maxBytes)
        : lightOnto(names, covered, chain, maxBytes));
      if (digest === undefined) return undefined;
      const offer = await gitBundleOffersFrom(
        createReadStream(input.bundlePath),
        gitCommit,
        new Set(
          [...(base?.tips ?? []), ...(digest.light?.needs ?? [])].map((oid) =>
            oid.toLowerCase(),
          ),
        ),
      );
      return offer.status === "offers"
        ? { ...digest, incremental: chain.length > 0, tips: [...offer.tips] }
        : undefined;
    };
    // A chain written under a larger limit than this one may leave nothing.
    const chain =
      base !== undefined && base.maxBytes > 0 ? await stillHere(base.tips) : [];
    if (base !== undefined && chain.length > 0) {
      built = await incremental(chain, base.maxBytes);
    }
    if (built === undefined && remote.length > 0) {
      built = await incremental([], limits.maxBundleBytes);
      if (built === undefined) {
        return tooLarge(
          `the workspace bundle is over the ${limits.maxBundleBytes} bytes the control plane verifies`,
        );
      }
    }
    if (built === undefined) {
      await direct();
      const digest = await bundleOnto(
        refs.map(([name]) => name),
        [],
        limits.maxBundleBytes,
      );
      if (digest === undefined) {
        return tooLarge(
          `the workspace bundle is over the ${limits.maxBundleBytes} bytes the control plane verifies`,
        );
      }
      built = {
        ...digest,
        incremental: false,
        tips: refs.map(([, oid]) => oid),
      };
    }

    const untracked: UntrackedCapture[] = [];
    const counted = new Set<string>();
    const sizes = new Set<number>();
    let total = 0;
    for (const path of paths.sort()) {
      const opened = await openWorkspaceFile({
        path,
        workspaceRoot: root,
        ...(input.fdDirectory === undefined
          ? {}
          : { fdDirectory: input.fdDirectory }),
      });
      if (opened.status === "refused") return refused(opened.reason);
      const over = () => ({
        status: "refused" as const,
        reason: `the untracked files are over the ${limits.maxUntrackedBytes} bytes this checkpoint has left`,
        overLimit: true as const,
      });
      try {
        // Only a file of a size seen before can be stored bytes already
        // counted; any other is refused unread.
        if (
          total + opened.size > limits.maxUntrackedBytes &&
          !sizes.has(opened.size)
        ) {
          return over();
        }
        sizes.add(opened.size);
        const parts = await hashParts(
          opened.file,
          opened.size,
          limits.partBytes,
        );
        if (parts === undefined) {
          return refused(
            `untracked file ${JSON.stringify(path)} changed while it was read`,
          );
        }
        for (const part of parts) {
          if (counted.has(part.sha256)) continue;
          counted.add(part.sha256);
          total += part.bytes;
        }
        if (total > limits.maxUntrackedBytes) return over();
        untracked.push({
          bytes: opened.size,
          executable: opened.executable,
          parts,
          path,
        });
      } finally {
        await opened.file.close().catch(() => undefined);
      }
    }
    const { light, ...bundle } = built;
    return {
      status: "captured",
      capture: {
        bundle: { ...bundle, path: input.bundlePath },
        gitCommit,
        headCommit,
        ignored,
        ...(light === undefined
          ? {}
          : { remoteBase: { ...light, commits: remote } }),
        sources,
        untracked,
      },
    };
  } catch (error) {
    // Any git in the capture that ran past what it may use or print, where
    // no step above has a more specific reason.
    if (
      error instanceof GitResourceLimitError ||
      error instanceof GitOutputLimitError
    ) {
      return refused(error.message);
    }
    throw error;
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}

/** A bundle written to disk; `light` when it leaves out the remote's history. */
type Written = {
  bytes: number;
  sha256: string;
  light?: { carried: string[]; needs: string[] };
};

type CaptureRefused = Extract<WorkspaceCaptureResult, { status: "refused" }>;

type CaptureGit = (
  args: string[],
  env: Record<string, string>,
  maxStdoutBytes?: number,
) => Promise<{ code: number; stderr: string; stdout: Uint8Array }>;

/** Git as a capture runs it, under its settings and limits. */
function captureGit(
  root: string,
  limits: WorkspaceCaptureLimits,
  signal: AbortSignal,
  neutralized: Array<[string, string]>,
): CaptureGit {
  const gitLimits = checkpointGitLimits(limits);
  return (args, env, maxStdoutBytes = OUTPUT_LIMIT_BYTES) =>
    runGitBytes(args, {
      cwd: root,
      extra: { config: CHECKPOINT_GIT_CONFIG, env },
      limits: gitLimits,
      maxStdoutBytes,
      network: null,
      overrides: neutralized,
      redact: (text) => text,
      signal,
    });
}

/**
 * What a capture refuses before it writes an object: HEAD with no commit,
 * an index past its size, a state it cannot represent, tracked files past
 * their sizes. Answers HEAD's commit when none of them stands. The index
 * is copied to `index` first, and every check reads the copy.
 */
async function beforeStaging(
  runBytes: CaptureGit,
  root: string,
  index: string,
  limits: WorkspaceCaptureLimits,
  signal: AbortSignal,
): Promise<string | CaptureRefused> {
  const gitDirectory = join(root, ".git");
  const refused = (reason: string, overLimit = false): CaptureRefused =>
    overLimit
      ? { status: "refused", reason, overLimit: true }
      : { status: "refused", reason };
  const env = { GIT_DIR: gitDirectory, GIT_WORK_TREE: root };
  const head = await runBytes(
    ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    env,
  );
  if (head.code !== 0) return refused("HEAD has no commit yet");
  // Copied, bounded, before any git command reads it: an index a previous
  // engine grew to gigabytes would otherwise be loaded whole by the checks.
  const copied = await copyIndex(gitDirectory, index, limits.maxIndexBytes);
  if (copied !== undefined) return refused(copied);
  const indexed = (args: string[]) =>
    runBytes(args, { ...env, GIT_INDEX_FILE: index });
  const problem = await unrepresentable(async (args) => {
    const result = await indexed(args);
    return { ...result, stdout: new TextDecoder().decode(result.stdout) };
  }, gitDirectory);
  if (problem !== undefined) return refused(problem);
  const staged = await trackedSizes(indexed, root, limits, signal);
  if (staged !== undefined) return refused(staged.reason, staged.overLimit);
  return new TextDecoder().decode(head.stdout).trim();
}

/**
 * The untracked, unignored paths of the workspace as the `index` copy
 * sees them, or why a capture refuses them: a nested repository, more of
 * them than a checkpoint carries, a name that is not UTF-8.
 */
async function untrackedPaths(
  runBytes: CaptureGit,
  root: string,
  index: string,
  limits: WorkspaceCaptureLimits,
): Promise<string[] | CaptureRefused> {
  const refused = (reason: string, overLimit = false): CaptureRefused =>
    overLimit
      ? { status: "refused", reason, overLimit: true }
      : { status: "refused", reason };
  let listed: Uint8Array;
  try {
    // Against the workspace's repository: a file its own excludes leave
    // out is left out like an ignored one.
    const others = await runBytes(
      ["ls-files", "-z", "--others", "--exclude-standard"],
      {
        GIT_DIR: join(root, ".git"),
        GIT_INDEX_FILE: index,
        GIT_WORK_TREE: root,
      },
      (limits.maxUntrackedFiles + 1) * PATH_BYTES,
    );
    if (others.code !== 0) {
      throw new OutsideError(
        "git",
        `git ls-files failed (exit ${others.code}): ${others.stderr.trim()}`,
      );
    }
    listed = others.stdout;
  } catch (error) {
    if (!(error instanceof GitOutputLimitError)) throw error;
    return refused(
      `more untracked files than the ${limits.maxUntrackedFiles} a checkpoint carries`,
      true,
    );
  }
  const others = namesOf(listed);
  if (others === undefined) {
    return refused("an untracked file's name is not valid UTF-8");
  }
  const paths = others.split("\0").filter((path) => path !== "");
  const nested = paths.find((path) => path.endsWith("/"));
  if (nested !== undefined) {
    return refused(
      `untracked ${nested} is a nested repository, which a checkpoint cannot carry (a git worktree or clone inside the workspace is one; a branch made with git switch -c in the workspace itself is not)`,
    );
  }
  if (paths.length > limits.maxUntrackedFiles) {
    return refused(
      `${paths.length} untracked files, over the ${limits.maxUntrackedFiles} a checkpoint carries`,
      true,
    );
  }
  return paths;
}

/**
 * Why a capture of the workspace would be refused, judged now from what it
 * checks before writing anything (the workspace is only read; the index is
 * read through a copy). Undefined is no promise the capture succeeds:
 * staging, line endings and the bundle's size are judged only by one.
 */
export async function workspaceRefusal(input: {
  root: string;
  signal: AbortSignal;
  limits?: WorkspaceCaptureLimits;
  /** False skips the untracked files, for a capture that marks them first. */
  untracked?: boolean;
}): Promise<string | undefined> {
  const { root, signal } = input;
  const limits = input.limits ?? DEFAULT_WORKSPACE_CAPTURE_LIMITS;
  const scratch = await workerScratch(root, "preflight");
  if (scratch === undefined) return "the workspace .git is not a directory";
  try {
    const neutralized: Array<[string, string]> = [];
    const runBytes = captureGit(root, limits, signal, neutralized);
    neutralized.push(
      ...(await filterOverrides(async (args) => {
        const result = await runBytes(args, {
          GIT_DIR: join(root, ".git"),
          GIT_WORK_TREE: root,
        });
        return { ...result, stdout: new TextDecoder().decode(result.stdout) };
      })),
    );
    const index = join(scratch, "index");
    const early = await beforeStaging(runBytes, root, index, limits, signal);
    if (typeof early !== "string") return early.reason;
    if (input.untracked === false) return undefined;
    const paths = await untrackedPaths(runBytes, root, index, limits);
    return Array.isArray(paths) ? undefined : paths.reason;
  } catch (error) {
    if (
      error instanceof GitResourceLimitError ||
      error instanceof GitOutputLimitError
    ) {
      return error.message;
    }
    throw error;
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}

async function workspaceMarker(
  root: string,
  signal: AbortSignal,
  limits: WorkspaceCaptureLimits,
): Promise<WorkspaceMarker> {
  const hash = createHash("sha256");
  const gitDirectory = join(root, ".git");
  const scratch = await workerScratch(root, "marker");
  if (scratch === undefined) {
    return {
      status: "refused",
      reason: "the workspace .git is not a directory",
    };
  }
  const run = (args: string[], index?: string) =>
    runGitBytes(args, {
      cwd: root,
      extra: {
        config: CHECKPOINT_GIT_CONFIG,
        env: {
          GIT_DIR: gitDirectory,
          ...(index === undefined ? {} : { GIT_INDEX_FILE: index }),
          GIT_WORK_TREE: root,
        },
      },
      limits: checkpointGitLimits(limits),
      maxStdoutBytes: OUTPUT_LIMIT_BYTES,
      network: null,
      overrides: [],
      redact: (text) => text,
      signal,
    });
  try {
    const head = await run([
      "rev-parse",
      "--verify",
      "--quiet",
      "HEAD^{commit}",
    ]);
    if (head.code !== 0) {
      return { status: "refused", reason: "HEAD has no commit yet" };
    }
    const index = join(scratch, "index");
    const copied = await copyIndex(gitDirectory, index, limits.maxIndexBytes);
    if (copied !== undefined) return { status: "refused", reason: copied };
    const result = await run(
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      index,
    );
    hash.update(result.stdout);
    hash.update(`\0${result.code}\0${result.stderr}\0`);
    const listed = result.stdout;
    hash.update(head.stdout);
    hash.update(`\0${head.code}\0${head.stderr}\0`);
    const decoded = namesOf(listed);
    if (decoded === undefined) {
      return { status: "marked", digest: hash.digest("hex") };
    }
    const paths = decoded
      .split("\0")
      .filter((path) => path !== "")
      .sort();
    const mark = async (relative: string): Promise<void> => {
      signal.throwIfAborted();
      const path = join(root, relative);
      const found = await lstat(path, { bigint: true }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
          throw error;
        },
      );
      hash.update(`${relative}\0`);
      if (found === null) {
        hash.update("missing\0");
        return;
      }
      hash.update(
        `${found.mode}\0${found.size}\0${found.mtimeNs}\0${found.ctimeNs}\0`,
      );
    };
    for (const path of paths) await mark(path.replace(/\/$/, ""));
    for (const path of [".git/HEAD", ".git/index", ".git/config"]) {
      await mark(path);
    }
    return { status: "marked", digest: hash.digest("hex") };
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}

async function localSources(
  workspace: Git,
): Promise<Array<{ commit: string; name: string }>> {
  const listed = await workspace([
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)%00%(objectname)%00%(objecttype)",
    "refs/heads/",
  ]);
  if (listed.code !== 0) return [];
  const sources: Array<{ commit: string; name: string }> = [];
  for (const line of listed.stdout.split("\n")) {
    const [ref = "", commit = "", type = ""] = line.split("\0");
    const name = ref.slice("refs/heads/".length);
    if (
      type !== "commit" ||
      !/^[0-9a-f]{40}$/.test(commit) ||
      name === "" ||
      name.length > MAX_SOURCE_NAME_LENGTH
    ) {
      continue;
    }
    sources.push({ commit, name });
    if (sources.length === MAX_CHECKPOINT_SOURCES) break;
  }
  return sources;
}

const MAX_SOURCE_NAME_LENGTH = 200;

/**
 * The `CHECKPOINT_UPSTREAM_PREFIX` ref for what `branch` tracks, when that
 * is a branch on origin the checkout has a commit for. Only origin's: it is
 * the one remote a restore adds back. Anything else is left out rather than
 * refused, the checkout restoring without an upstream as before.
 */
async function originUpstream(
  workspace: Git,
  branch: string,
): Promise<[string, string] | undefined> {
  // One read, so the remote, origin's branch and the ref origin's fetch
  // refspec maps it to (not always `refs/remotes/origin/<name>`) come from
  // the same `branch.<name>.merge` entry when the config lists several.
  const upstream = await workspace([
    "for-each-ref",
    "--format=%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)",
    `refs/heads/${branch}`,
  ]);
  const [remote, tracked = "", ref = ""] = upstream.stdout
    .replace(/\n$/, "")
    .split("\0");
  if (
    upstream.code !== 0 ||
    remote !== "origin" ||
    ref === "" ||
    !tracked.startsWith("refs/heads/") ||
    (await workspace(["check-ref-format", tracked])).code !== 0
  ) {
    return undefined;
  }
  const commit = await workspace([
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`,
  ]);
  if (commit.code !== 0) return undefined;
  return [
    `${CHECKPOINT_UPSTREAM_PREFIX}${tracked.slice("refs/".length)}`,
    commit.stdout.trim(),
  ];
}

async function digestFile(
  path: string,
): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
    hash.update(chunk);
    bytes += chunk.byteLength;
  }
  return { bytes, sha256: hash.digest("hex") };
}

/**
 * Every tracked file on disk against `maxFileBytes`, and what staging would
 * write into the scratch object store against `maxStagedBytes`: the tracked
 * files whose disk content differs from the index, by their size on disk (an
 * upper bound on the loose objects they become). Once a `.gitattributes` has
 * changed, `--renormalize` may rewrite any tracked file, so every one counts.
 */
async function trackedSizes(
  git: (
    args: string[],
  ) => Promise<{ code: number; stderr: string; stdout: Uint8Array }>,
  root: string,
  limits: WorkspaceCaptureLimits,
  signal: AbortSignal,
): Promise<{ overLimit: boolean; reason: string } | undefined> {
  const listing = async (args: string[]) => {
    const listed = await git(["ls-files", "-z", ...args]);
    if (listed.code !== 0) {
      throw new OutsideError(
        "git",
        `git ls-files failed (exit ${listed.code}): ${listed.stderr.trim()}`,
      );
    }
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
        reason: `${path} is ${found.size} bytes, over the ${limits.maxFileBytes} a checkpoint restores`,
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
 * A tracked file whose line endings on disk are not what checking out its
 * staged blob writes under `CHECKPOINT_GIT_CONFIG`, which is how a restore writes
 * it. Staging normalizes a text file's line endings into the blob, so a file
 * the engine's own config wrote with CRLF (`core.eol`, `core.autocrlf`), or
 * one a `.gitattributes` edit since left stale, would come back different
 * without anything failing. `ls-files --eol` reads the working tree itself
 * rather than trusting the index's stat data.
 */
async function lineEndingProblem(
  git: (
    args: string[],
  ) => Promise<{ code: number; stderr: string; stdout: Uint8Array }>,
): Promise<string | undefined> {
  const listed = await git(["ls-files", "--eol", "-z"]);
  if (listed.code !== 0) {
    throw new OutsideError(
      "git",
      `git ls-files failed (exit ${listed.code}): ${listed.stderr.trim()}`,
    );
  }
  const entries = namesOf(listed.stdout);
  if (entries === undefined) return "a tracked file's name is not valid UTF-8";
  for (const entry of entries.split("\0")) {
    if (entry === "") continue;
    const tab = entry.indexOf("\t");
    const info = /^i\/(\S*)\s+w\/(\S*)\s+attr\/(.*)$/.exec(entry.slice(0, tab));
    if (tab < 0 || info === null) {
      throw new Error(`git ls-files --eol printed ${JSON.stringify(entry)}`);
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
      return `${entry.slice(tab + 1)} has ${disk} line endings on disk, and a restore would write ${written}`;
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
const HASH_CHUNK_BYTES = 1024 * 1024;

/**
 * The sha256 of each `partBytes` slice of a file `size` bytes long, or
 * undefined when it did not end at `size`. An empty file is one empty part.
 */
async function hashParts(
  file: FileHandle,
  size: number,
  partBytes: number,
): Promise<UntrackedCapture["parts"] | undefined> {
  const parts: UntrackedCapture["parts"] = [];
  const buffer = new Uint8Array(Math.min(HASH_CHUNK_BYTES, partBytes) + 1);
  let position = 0;
  do {
    const bytes = Math.min(partBytes, size - position);
    const hash = createHash("sha256");
    let filled = 0;
    while (filled < bytes) {
      const want = Math.min(buffer.byteLength - 1, bytes - filled);
      const { bytesRead } = await file.read(buffer, 0, want, position + filled);
      if (bytesRead === 0) return undefined;
      hash.update(buffer.subarray(0, bytesRead));
      filled += bytesRead;
    }
    parts.push({ bytes, offset: position, sha256: hash.digest("hex") });
    position += bytes;
  } while (position < size);
  // One byte past what fstat said, so a file that grew is not cut short.
  const { bytesRead } = await file.read(buffer, 0, 1, size);
  return bytesRead === 0 ? parts : undefined;
}

/** Enough for the names a person reads; past it they are not listed. */
const IGNORED_LISTING_BYTES = 1024 * 1024;
/**
 * What .gitignore keeps out of the capture, each ignored directory once
 * (`--directory`), for the restore to name. Best effort: a listing past
 * its bytes, or one git refuses, names nothing.
 */
async function ignoredPaths(
  written: ReadonlySet<string>,
  git: (
    args: string[],
  ) => Promise<{ code: number; stderr: string; stdout: Uint8Array }>,
): Promise<WorkspaceCapture["ignored"]> {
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

function namesOf(listed: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      listed,
    );
  } catch {
    return undefined;
  }
}

function lastLine(result: GitResult): string {
  return result.stderr.trim().split("\n").at(-1) ?? `exit ${result.code}`;
}
