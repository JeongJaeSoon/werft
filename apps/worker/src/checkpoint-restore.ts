import {
  link,
  lstat,
  mkdir,
  opendir,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { BootstrapClaimResponse } from "@werft-ai/contracts";
import {
  CHECKPOINT_INDEX_REF,
  CHECKPOINT_INSTRUCTIONS_REF,
  type CheckpointBundleRefs,
  checkpointBundleRefs,
  PEELED_REF_FORMAT,
  peeledCommits,
  type RestorableRuntime,
  type RuntimeFingerprint,
  runtimeFor,
} from "@werft-ai/runtime-core";
import { required } from "./capture-checks.ts";
import { restoreStashes } from "./checkpoint-stash.ts";
import { writeLocalExcludes } from "./local-workspace.ts";
import { askOriginForMissing } from "./promisor-remotes.ts";
import {
  type CommittedInstructions,
  check,
  type Git,
  readCommittedInstructions,
  runPreparingGit,
} from "./workspace.ts";
import {
  CHECKPOINT_GIT_CONFIG,
  checkpointGitLimits,
} from "./workspace-capture.ts";
import { entriesIn, removeTree } from "./workspace-tree.ts";

/**
 * A checkpoint bundle fetched into a repository of the worker's own, outside
 * the workspace's tree, and checked against the manifest before the
 * workspace is touched. The instructions commit is read from it, and a
 * restore that keeps it cuts it down to that commit's objects and `history`,
 * which later captures take as an object source so the commit stays
 * bundleable after the engine prunes its own copy.
 */
export type StagedCheckpoint = CheckpointBundleRefs & {
  repository: string;
  /** What the bundles left to the remote, as it was before they came. */
  history: History;
  /** Every ref tip of the chain's bundles, which the next capture builds on. */
  tips: string[];
};

/**
 * Where, inside the restored workspace's new `.git`, the directory a restore
 * staged into (`restoreCheckpointTree`'s `keep`) ends up.
 */
export const RESTORED_CHECKPOINT_DIRECTORY = "werft-checkpoint";

/**
 * The earlier builds the claim says this worker's image resumes: what its
 * release recorded, which the image itself cannot know.
 */
export function claimRestorable(
  claim: Pick<BootstrapClaimResponse, "restorable_runtimes">,
): RestorableRuntime[] {
  return (claim.restorable_runtimes ?? []).map((build) => ({
    sdkVersion: build.sdk_version,
    cliVersion: build.cli_version,
  }));
}

/** `runtimeFor` with the claim's `claimRestorable`. */
export function restoreRuntimeOf(
  claim: Pick<BootstrapClaimResponse, "restorable_runtimes">,
  manifest: Parameters<typeof runtimeFor>[0],
  runtime: RuntimeFingerprint,
  alternates: readonly string[],
): RuntimeFingerprint {
  return runtimeFor(manifest, runtime, alternates, claimRestorable(claim));
}

type History = {
  /** Every file under the repository's `objects`. */
  files: string[];
  /** The commits whose history they hold, all of it. */
  commits: string[];
};

const STAGED = "refs/bundle/";
const RESTORING = "refs/restore/";
/** Names read from the old root before any of them is removed. */
const CLEAR_BATCH = 1024;

/**
 * A bundle that passed its digest but is not one `captureWorkspace` writes:
 * damage the checkpoint carries, which no retry of the restore mends.
 */
export class CheckpointBundleRefused extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "CheckpointBundleRefused";
  }
}

/**
 * Fetches `bundle` into a new bare repository at `repository` and reads its
 * refs back, after the `bases` it builds on, oldest first. Throws
 * `CheckpointBundleRefused` for a bundle that is not the one
 * `captureWorkspace` writes, by the rule
 * finalize applies too (`checkpointBundleRefs`). The fetch checks every
 * object (`fsckObjects`), so what is staged is whole.
 */
export async function stageCheckpointBundle(input: {
  bases?: readonly string[];
  bundle: string;
  gitCommit: string;
  repository: string;
  signal: AbortSignal;
  /** Brings into the repository what the bundles need and do not carry. */
  prerequisites?: (repository: string) => Promise<void>;
}): Promise<StagedCheckpoint> {
  const { repository, signal } = input;
  const git = localGit(dirname(repository), signal, { GIT_DIR: repository });
  await check(
    git(["init", "--quiet", "--bare", "--template=", repository]),
    "init",
  );
  await input.prerequisites?.(repository);
  const history = await historyIn(git, repository);
  const fetch = (bundle: string, refspec: string) =>
    check(
      git([
        "-c",
        "fetch.fsckObjects=true",
        "-c",
        "transfer.fsckObjects=true",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        bundle,
        refspec,
      ]),
      "fetch bundle",
    );
  const listed = async (bundle: string) => {
    const heads = await required(
      git(["bundle", "list-heads", bundle]),
      "bundle list-heads",
    );
    const refs = new Map<string, string>();
    for (const line of heads.split("\n")) {
      if (line === "") continue;
      const [oid, name] = line.split(" ");
      if (oid === undefined || name === undefined || refs.has(name)) {
        throw new CheckpointBundleRefused(
          `Checkpoint bundle lists a malformed ref: ${line}`,
        );
      }
      refs.set(name, oid);
    }
    return refs;
  };
  const tips: string[] = [];
  // Each base's refs kept apart, so the next one's prerequisites are here
  // and nothing of the tip's is shadowed.
  for (const [index, base] of (input.bases ?? []).entries()) {
    tips.push(...(await listed(base)).values());
    await fetch(base, `refs/*:refs/base/${index}/*`);
  }
  const refs = await listed(input.bundle);
  tips.push(...refs.values());
  await fetch(input.bundle, `refs/*:${STAGED}*`);
  return {
    ...(await stagedRefs(git, refs, input.gitCommit)),
    history,
    repository,
    tips,
  };
}

async function historyIn(git: Git, repository: string): Promise<History> {
  const entries = await readdir(join(repository, "objects"), {
    recursive: true,
    withFileTypes: true,
  });
  const commits = await required(
    git(["for-each-ref", "--format=%(objectname)"]),
    "for-each-ref",
  );
  return {
    files: entries
      .filter((entry) => entry.isFile())
      .map(({ parentPath, name }) =>
        relative(join(repository, "objects"), join(parentPath, name)),
      ),
    commits: commits.split("\n").filter((commit) => commit !== ""),
  };
}

/**
 * Gives the new repository `into` the history of the one at `source` as links:
 * a fetch would pack all of it again, which for a large one is longer than a
 * local git may run, and twice its size. git never writes to an object file
 * it has, so neither repository sees what is done in the other. The refs
 * under `RESTORING` let the fetch that follows leave the history out.
 */
async function linkHistory(
  { files, commits }: History,
  source: string,
  into: string,
  git: Git,
): Promise<void> {
  for (const file of files) {
    const path = join(into, "objects", file);
    await mkdir(dirname(path), { recursive: true });
    await link(join(source, "objects", file), path);
  }
  for (const commit of commits) {
    await check(
      git(["update-ref", `${RESTORING}history/${commit}`, commit]),
      "update-ref",
    );
  }
}

/** The checkpoint's refs, fetched under `refs/bundle/`, read and checked. */
export async function stagedRefs(
  git: Git,
  refs: ReadonlyMap<string, string>,
  gitCommit: string,
): Promise<CheckpointBundleRefs> {
  const staged = peeledCommits(
    await required(
      git(["for-each-ref", `--format=${PEELED_REF_FORMAT}`, STAGED]),
      "for-each-ref",
    ),
  );
  const stagedAs = (name: string) =>
    name.startsWith("refs/")
      ? (staged.get(`${STAGED}${name.slice("refs/".length)}`) ?? null)
      : null;
  const indexCommit = refs.has(CHECKPOINT_INDEX_REF)
    ? stagedAs(CHECKPOINT_INDEX_REF)
    : null;
  const checked = checkpointBundleRefs(
    [...refs.keys()].map((name) => [name, stagedAs(name)]),
    gitCommit,
    indexCommit === null
      ? undefined
      : (await required(git(["rev-parse", `${indexCommit}^@`]), "rev-parse"))
          .split("\n")
          .filter((parent) => parent !== ""),
  );
  if (checked.status === "invalid") {
    throw new CheckpointBundleRefused(checked.reason);
  }
  return checked.refs;
}

/**
 * The first of the instruction files `files` that is committed at the staged
 * instructions commit.
 * A checkpoint that pins none is refused rather than read as having no file,
 * so a run that wants the file fails instead of resuming without it.
 */
export async function stagedInstructions(
  staged: Pick<StagedCheckpoint, "repository" | "instructions">,
  files: readonly string[],
  signal: AbortSignal,
): Promise<CommittedInstructions> {
  if (staged.instructions === null) {
    return {
      kind: "refused",
      reason: "the checkpoint pins no commit it can be read at",
    };
  }
  return readCommittedInstructions(
    localGit(staged.repository, signal, { GIT_DIR: staged.repository }),
    staged.repository,
    staged.instructions,
    files,
    signal,
  );
}

/**
 * Replaces everything under `root` with the staged checkout: the branch (or
 * detached HEAD) at HEAD's commit, the working tree as it was on disk, and
 * the index as it was when the bundle carries it, at HEAD when not, so edits
 * that were uncommitted are uncommitted again, and staged when they were.
 * Files the snapshot added are left intent-to-add rather than untracked, so
 * the next capture stages them again even when they are ignored.
 *
 * The root is the mount point and stays; its contents go, so nothing a
 * previous execution wrote after the checkpoint survives — except `keep`,
 * the directory directly under the root this restore downloaded and staged
 * into (the workspace volume being the only disk a worker has), which is
 * moved into the new `.git` as `RESTORED_CHECKPOINT_DIRECTORY`, out of the
 * tree's way. The staged checkpoint comes back with its repository where it
 * now is, when that is inside `keep`, holding only what the instructions
 * commit reaches. The repository is new: the old one's config, hooks and
 * remotes are the last engine's.
 * A null `origin` is a session without a repository: no remote, and the
 * local git's default excludes written again, since the new `.git` has none.
 * Stops between steps once `signal` aborts; a restore stopped half way is
 * redone whole by the next attempt, which never reads what this one left.
 */
export async function restoreCheckpointTree(input: {
  origin: string | null;
  root: string;
  signal: AbortSignal;
  staged: StagedCheckpoint;
  keep?: string;
}): Promise<{
  kept?: string;
  staged: StagedCheckpoint;
  /** Stash entries git would not put back; the restore went on without them. */
  stashesSkipped: string[];
}> {
  const { root, signal } = input;
  let { staged } = input;
  const keep = input.keep === undefined ? undefined : resolve(input.keep);
  if (
    keep !== undefined &&
    (dirname(keep) !== resolve(root) || !(await lstat(keep)).isDirectory())
  ) {
    throw new Error(`${keep} is not a directory directly under ${root}`);
  }
  await clearWorkspace(root, signal, keep);
  const git = localGit(root, signal, {});
  await check(git(["init", "--quiet", "--template="]), "init");
  if (input.origin !== null) {
    await check(git(["remote", "add", "origin", input.origin]), "remote add");
  }
  await expectMissing(staged.history, git);
  let kept: string | undefined;
  let slim = false;
  if (keep !== undefined) {
    kept = join(root, ".git", RESTORED_CHECKPOINT_DIRECTORY);
    await rename(keep, kept);
    const inside = relative(keep, resolve(staged.repository));
    if (!inside.startsWith("..")) {
      staged = { ...staged, repository: join(kept, inside) };
      slim = true;
    }
  }
  await linkHistory(staged.history, staged.repository, join(root, ".git"), git);
  await check(
    git([
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      staged.repository,
      `${STAGED}*:${RESTORING}*`,
    ]),
    "fetch staged checkpoint",
  );
  if (slim) await keepInstructionsOnly(staged, root, signal);
  const putHead = async () => {
    if (staged.branch === null) {
      await check(
        git(["update-ref", "--no-deref", "HEAD", staged.head]),
        "update-ref",
      );
    } else {
      await check(
        git(["update-ref", staged.branch, staged.head]),
        "update-ref",
      );
      await check(git(["symbolic-ref", "HEAD", staged.branch]), "symbolic-ref");
    }
  };
  // The reset below moves HEAD's branch, so with an index to stage HEAD
  // waits detached on its commit and the branch goes on afterwards.
  if (staged.index === null) {
    await putHead();
  } else {
    await check(
      git(["update-ref", "--no-deref", "HEAD", staged.index]),
      "update-ref",
    );
  }
  for (const source of staged.sources) {
    const ref = `refs/heads/${source.name}`;
    if (ref !== staged.branch) {
      await check(git(["update-ref", ref, source.commit]), "update-ref");
    }
  }
  await check(
    git(["read-tree", "--reset", "-u", staged.worktree]),
    "read-tree",
  );
  await check(
    git([
      "reset",
      "--quiet",
      "--mixed",
      "--intent-to-add",
      staged.index ?? staged.head,
    ]),
    "reset",
  );
  if (staged.index !== null) await putHead();
  else await stageSubmodules(git, staged);
  const stashesSkipped = await restoreStashes(staged.stashes, (env) =>
    localGit(root, signal, env),
  );
  const upstream =
    staged.branch === null || staged.upstream === null || input.origin === null
      ? null
      : {
          ...staged.upstream,
          branch: staged.branch.slice("refs/heads/".length),
        };
  if (upstream !== null) {
    await check(
      git([
        "update-ref",
        `refs/remotes/origin/${upstream.merge.slice("refs/heads/".length)}`,
        upstream.commit,
      ]),
      "update-ref",
    );
  }
  const restoring = await required(
    git(["for-each-ref", "--format=%(refname)", RESTORING]),
    "for-each-ref",
  );
  for (const name of restoring.split("\n")) {
    if (name !== "") await check(git(["update-ref", "-d", name]), "update-ref");
  }
  if (input.origin === null) await writeLocalExcludes(root);
  if (upstream !== null) {
    await check(
      git(["config", `branch.${upstream.branch}.remote`, "origin"]),
      "config",
    );
    await check(
      git(["config", `branch.${upstream.branch}.merge`, upstream.merge]),
      "config",
    );
  }
  return { ...(kept === undefined ? {} : { kept }), staged, stashesSkipped };
}

/**
 * Before a fetch into the new repository of `git`, which fails over contents
 * that `history` lacks unless they are origin's to give.
 */
async function expectMissing({ files }: History, git: Git): Promise<void> {
  if (!files.some((file) => file.endsWith(".promisor"))) return;
  await askOriginForMissing((args) => check(git(args), "config"));
}

/**
 * Stages the commit of each submodule the snapshot has moved on from HEAD's.
 * Its folder is empty after a restore, so the index alone can still say so.
 */
export async function stageSubmodules(
  git: Git,
  { head, worktree }: Pick<StagedCheckpoint, "head" | "worktree">,
): Promise<void> {
  const changed = await required(
    git(["diff-tree", "-r", "-z", "--no-renames", head, worktree]),
    "diff-tree",
  );
  const fields = changed.split("\0");
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [, mode, , oid] = (fields[at] ?? "").split(" ");
    if (mode !== "160000") continue;
    await check(
      git([
        ...["update-index", "--add", "--cacheinfo"],
        `160000,${oid},${fields[at + 1]}`,
      ]),
      "update-index",
    );
  }
}

/**
 * Replaces the staged repository with one holding only what the
 * instructions commit reaches, and the history. Captures need nothing else from
 * it; the rest is in the workspace's own `.git`, which just fetched it, and
 * keeping it twice for the whole session would charge the workspace quota
 * for the bundle twice. The staged repository goes first, so the restore
 * never holds it, the workspace's copy, and this one at once; the
 * instructions commit is read back from the workspace, under the ref the
 * fetch left it at.
 */
async function keepInstructionsOnly(
  staged: StagedCheckpoint,
  root: string,
  signal: AbortSignal,
): Promise<void> {
  const { repository } = staged;
  await rm(repository, { force: true, recursive: true });
  const git = localGit(dirname(repository), signal, { GIT_DIR: repository });
  await check(
    git(["init", "--quiet", "--bare", "--template=", repository]),
    "init",
  );
  if (staged.instructions === null) return;
  await expectMissing(staged.history, git);
  await linkHistory(staged.history, join(root, ".git"), repository, git);
  await check(
    git([
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      join(root, ".git"),
      `${RESTORING}${CHECKPOINT_INSTRUCTIONS_REF.slice("refs/".length)}:${CHECKPOINT_INSTRUCTIONS_REF}`,
    ]),
    "fetch instructions",
  );
}

/**
 * Removes everything under `root` but `root` itself and `spare`, a direct
 * child of it. A restore clears the old tree before it downloads anything,
 * unless the volume is stale, so the old tree's disk is free for the
 * checkpoint: the workspace volume's quota holds both only if it holds neither
 * twice.
 */
export async function clearWorkspace(
  root: string,
  signal: AbortSignal,
  spare?: string,
): Promise<void> {
  // Everything below deletes through `root`: a link there would aim it
  // somewhere else.
  if (!(await lstat(root)).isDirectory()) {
    throw new Error(`the workspace root ${root} is not a directory`);
  }
  const spared = spare === undefined ? undefined : basename(spare);
  // In batches, so an execution that left millions of names behind is not
  // read into memory at once. Each pass starts over, since what a directory
  // stream returns after its own entries are removed is unspecified.
  for (;;) {
    const batch: string[] = [];
    for await (const entry of await opendir(root)) {
      if (entry.name === spared) continue;
      batch.push(entry.name);
      if (batch.length === CLEAR_BATCH) break;
    }
    if (batch.length === 0) break;
    // A name that was not UTF-8 came back with U+FFFD in it, and removing
    // that removes nothing: this loop would never end. Ask for the bytes.
    const paths = batch.some((name) => name.includes("\uFFFD"))
      ? (await entriesIn(root))
          .filter(({ name }) => name !== spared)
          .map(({ path }) => path)
      : batch.map((name) => join(root, name));
    for (const path of paths) {
      signal.throwIfAborted();
      await removeTree(path);
    }
  }
}

/**
 * A git that never reaches the network, with the capture's settings and
 * limits: one that runs out throws `GitResourceLimitError`, which fails the
 * restore like any other git failure.
 */
export function localGit(
  cwd: string,
  signal: AbortSignal,
  env: Record<string, string>,
) {
  return (
    args: string[],
    options: NonNullable<Parameters<Git>[1]> & { input?: string } = {},
  ) =>
    runPreparingGit(args, {
      cwd: options.cwd ?? cwd,
      ...(options.input !== undefined && { input: options.input }),
      extra: { config: CHECKPOINT_GIT_CONFIG, env },
      limits: checkpointGitLimits(),
      network: null,
      overrides: [],
      redact: (text) => text,
      signal,
    });
}
