import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, open, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  type LostBranches,
  MAX_LOST_BRANCHES,
  UNRESTORED_PATH_PATTERN,
} from "@werft-ai/contracts";
import {
  type CheckpointMergedCommit,
  readGitBundleHeader,
  writeWorkspaceFile,
} from "@werft-ai/runtime-core";
import { required } from "./capture-checks.ts";
import {
  CheckpointBundleRefused,
  localGit,
  stagedRefs,
  stageSubmodules,
} from "./checkpoint-restore.ts";
import { restoreStashes } from "./checkpoint-stash.ts";
import { moveCommits } from "./moved-commits.ts";
import { unwritten } from "./restore-plan-parts.ts";
import { check, type Git } from "./workspace.ts";

/** What merging a checkpoint onto a branch that moved on could not settle. */
export type ReplacedWorkspace = {
  /** Conflicts left marked in files. */
  conflicts: number;
  /** Files kept as the branch has them, the checkpoint's beside them. */
  kept: string[];
  /** Files with content that was only staged, which is beside them. */
  staged: string[];
  /** The subjects of the commits that could not be moved, whose changes are
   * uncommitted now. */
  commits: string[];
  /** Other local branches with commits that stay in the old checkpoint only. */
  branches: string[];
  /** The messages of stash entries that stay in the old checkpoint only. */
  stashes: string[];
  /**
   * Branches the session merged or built on whose commits the remote dropped
   * and the checkpoint does not hold.
   */
  lost?: LostBranches;
  /** The same, where the remote has the commits and the clone's branch not. */
  elsewhere?: LostBranches;
};

type Entry = { mode: string; oid: string };
type Change = { path: string; before: Entry | null; after: Entry | null };

const ABSENT = "000000";
const HEADER_BYTES = 1024 * 1024;
const BATCH = 200;
const SIDE = ".recovered";

const regular = (entry: Entry) => entry.mode.startsWith("100");

/** Branches by name, and how many merged commits came with none. */
class Branches {
  readonly #names = new Set<string>();
  #unnamed = 0;

  add(name: string | undefined) {
    if (name === undefined) this.#unnamed += 1;
    else this.#names.add(name);
  }

  /** The names that may be shown, or nothing when there are no branches. */
  told(): LostBranches | undefined {
    const count = this.#names.size + this.#unnamed;
    if (count === 0) return undefined;
    return {
      branches: [...this.#names]
        .filter((name) => UNRESTORED_PATH_PATTERN.test(name))
        .slice(0, MAX_LOST_BRANCHES),
      count,
    };
  }
}

/** `a/b/c` gives `a` and `a/b`. */
const foldersOf = (path: string) =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, at, parts) => parts.slice(0, at + 1).join("/"));

/**
 * Where a file the branch does not have can go: a name the branch holds as a
 * file cannot be a folder, nor the other way round, so that part of the path
 * takes a name beside it. Files of one such folder stay together.
 */
function placer(files: ReadonlySet<string>, added: Iterable<string>) {
  const folders = new Set([...files].flatMap(foldersOf));
  const taken = new Set([...files, ...folders]);
  for (const path of added) {
    for (const name of [path, ...foldersOf(path)]) taken.add(name);
  }
  const renamed = new Map<string, string>();
  return (path: string) => {
    const parts = path.split("/");
    let placed = "";
    for (const [at, part] of parts.entries()) {
      const wanted = placed === "" ? part : `${placed}/${part}`;
      const blocked =
        files.has(wanted) || (at === parts.length - 1 && folders.has(wanted));
      placed = blocked ? (renamed.get(wanted) ?? "") : wanted;
      if (placed !== "") continue;
      placed = `${wanted}${SIDE}`;
      for (let n = 2; taken.has(placed); n += 1) {
        placed = `${wanted}${SIDE}-${n}`;
      }
      taken.add(placed);
      renamed.set(wanted, placed);
    }
    return placed;
  };
}

/**
 * Opens the bundle chain without the remote: each pack is indexed into a bare
 * repository whose `shallow` file stops history at the commits the remote no
 * longer has, as the server verifies it.
 */
async function openChain(
  repository: string,
  bundles: readonly string[],
  needs: readonly string[],
  signal: AbortSignal,
): Promise<{ git: Git; refs: Map<string, string> }> {
  const git = localGit(dirname(repository), signal, { GIT_DIR: repository });
  await check(
    git(["init", "--quiet", "--bare", "--template=", repository]),
    "init",
  );
  let refs = new Map<string, string>();
  for (const [at, bundle] of bundles.entries()) {
    const file = await open(bundle);
    const head = Buffer.alloc(HEADER_BYTES);
    let read: number;
    try {
      ({ bytesRead: read } = await file.read(head, 0, head.length, 0));
    } finally {
      await file.close();
    }
    const header = readGitBundleHeader(head.subarray(0, read));
    if (header === undefined) {
      throw new CheckpointBundleRefused("Checkpoint bundle has no header");
    }
    const pack = join(repository, "objects", "pack", `pack-${at}.pack`);
    // Not `Bun.write` of a slice, which copies the file from its start.
    await pipeline(
      createReadStream(bundle, { start: header.packOffset }),
      createWriteStream(pack),
      { signal },
    );
    await check(git(["index-pack", "--fsck-objects", pack]), "index-pack");
    refs = new Map(header.refs.map(({ name, oid }) => [name, oid]));
  }
  await writeFile(join(repository, "shallow"), `${needs.join("\n")}\n`);
  // Where `stagedRefs` reads them.
  for (const [name, oid] of refs) {
    const staged = `refs/bundle/${name.slice("refs/".length)}`;
    await check(git(["update-ref", staged, oid]), "update-ref");
  }
  return { git, refs };
}

async function entriesOf(git: Git): Promise<Map<string, Entry>> {
  const listed = await required(
    git(["ls-tree", "-r", "-z", "--full-tree", "HEAD"]),
    "ls-tree",
  );
  const entries = new Map<string, Entry>();
  for (const line of listed.split("\0")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const [mode = "", , oid = ""] = line.slice(0, tab).split(" ");
    entries.set(line.slice(tab + 1), { mode, oid });
  }
  return entries;
}

function changesOf(listed: string): Change[] {
  const fields = listed.split("\0");
  const changes: Change[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [before = "", after = "", from = "", to = ""] = (fields[at] as string)
      .slice(1)
      .split(" ");
    changes.push({
      path: fields[at + 1] as string,
      before: before === ABSENT ? null : { mode: before, oid: from },
      after: after === ABSENT ? null : { mode: after, oid: to },
    });
  }
  return changes;
}

/**
 * Puts the checkpoint onto the fresh clone at `root`. The session's commits,
 * local branches and stash entries are moved first (`moveCommits`). What the
 * checkpoint changed past the last commit moved on its branch then goes on top,
 * file by file, uncommitted. A file the branch did not touch takes the
 * checkpoint's; one both changed is merged (`git merge-file`), conflicts
 * marked; where no merge can be written (a binary file, a link, a deletion on
 * one side) the branch's stays and the checkpoint's goes beside it.
 *
 * `bundles` is the chain, oldest first; `untracked` are the files the
 * checkpoint keeps outside it; `scratch` is a directory of the worker's own
 * on the workspace volume.
 */
export async function mergeOntoClone(input: {
  root: string;
  scratch: string;
  bundles: readonly string[];
  needs: readonly string[];
  /**
   * What an attached repository has now in place of a need it lost. Any other
   * lost one is replaced by the clone's commit.
   */
  onto: ReadonlyMap<string, string>;
  /** The manifest's `remoteBase.merged`: commits that are not the session's. */
  merged?: readonly CheckpointMergedCommit[];
  gitCommit: string;
  untracked: ReadonlyArray<{
    path: string;
    executable: boolean;
    bytes: () => AsyncIterable<Uint8Array>;
  }>;
  signal: AbortSignal;
}): Promise<ReplacedWorkspace> {
  const { root, scratch, signal } = input;
  const repository = join(scratch, "recovered.git");
  const opened = await openChain(
    repository,
    input.bundles,
    input.needs,
    signal,
  );
  const staged = await stagedRefs(opened.git, opened.refs, input.gitCommit);
  const history = await required(
    opened.git(["rev-list", "--first-parent", staged.head]),
    "rev-list",
  );
  // The commit the branch was on when it left what the remote had.
  const left = history.trim().split("\n").at(-1) as string;
  const within = async (commit: string, tip: string) =>
    (await opened.git(["merge-base", "--is-ancestor", commit, tip])).code === 0;
  const diff = async (from: string, to: string) =>
    changesOf(
      await required(
        opened.git([
          "diff-tree",
          "-r",
          "-z",
          "--no-renames",
          "--no-abbrev",
          from,
          to,
        ]),
        "diff-tree",
      ),
    );
  const same = ({ path, after }: Change) =>
    `${path}\0${after?.mode} ${after?.oid}`;
  // Without the recovered objects: what the remote gave the clone, no more.
  const remote = localGit(root, signal, {
    GIT_DIR: join(root, ".git"),
    GIT_WORK_TREE: root,
  });
  // One that is not in this history is not taken at the manifest's word.
  const merged: CheckpointMergedCommit[] = [];
  for (const one of input.merged ?? []) {
    if (
      input.needs.includes(one.commit) ||
      (await within(one.commit, staged.head))
    ) {
      merged.push(one);
    }
  }
  const theirs = merged
    .map(({ commit }) => commit)
    .filter((commit) => !input.needs.includes(commit));
  const cloned = (
    await required(remote(["rev-parse", "HEAD"]), "rev-parse")
  ).trim();
  const moves = await moveCommits({
    root,
    repository,
    tips: [staged.head, ...staged.sources.map(({ commit }) => commit)],
    stashes: staged.stashes,
    needs: input.needs,
    onto: (need) => input.onto.get(need) ?? cloned,
    foreign: new Set(
      theirs.length === 0
        ? []
        : (await required(opened.git(["rev-list", ...theirs]), "rev-list"))
            .trim()
            .split("\n"),
    ),
    signal,
  });
  const { from: base, to: head } = moves.landing(staged.head);
  await check(
    remote([
      "checkout",
      "--quiet",
      ...(staged.branch === null
        ? ["--detach"]
        : ["-B", staged.branch.slice("refs/heads/".length)]),
      head,
    ]),
    "checkout",
  );
  // What the merged commits changed. A file the checkpoint has exactly as one
  // of them does is the remote's, not the session's.
  const remoteChanges = new Set<string>();
  const lost = new Branches();
  const elsewhere = new Branches();
  const current = await entriesOf(remote);
  for (const { commit: tip, branch } of merged) {
    // Told from what is on top of it, which was moved without it.
    const below = await within(tip, base);
    const leaveOut = async (from: string) => {
      if (below) return;
      for (const change of await diff(from, tip)) {
        remoteChanges.add(same(change));
      }
    };
    // Left to the remote with whatever the session had pushed below it, which
    // a branch other than HEAD's may be on.
    if (input.needs.includes(tip)) {
      if (moves.onRemote(tip)) continue;
      lost.add(branch);
      // Its folders are in the bundle and its files are not: what is as it
      // had them cannot be put back.
      await leaveOut(left);
      continue;
    }
    const fork = await opened.git(["merge-base", left, tip]);
    // Its files are then the session's changes, which are put back.
    if (fork.code !== 0) continue;
    await leaveOut(fork.stdout.trim());
    if (!moves.onRemote(tip)) lost.add(branch);
    // Merged on top of what could not be moved.
    else if (!below) elsewhere.add(branch);
  }
  const unmoved = (
    await required(
      opened.git([
        "rev-list",
        staged.head,
        `^${base}`,
        // Without their commits, merging them left nothing to name either.
        ...(theirs.length === 0 ? [] : ["--no-merges"]),
        ...theirs.map((tip) => `^${tip}`),
      ]),
      "rev-list",
    )
  )
    .split("\n")
    .filter((commit) => commit !== "" && moves.movedTo(commit) === undefined);
  const subject = (commit: string) =>
    (moves.commits.get(commit)?.message ?? "").split("\n", 1)[0] as string;

  const alternates = {
    GIT_DIR: join(root, ".git"),
    GIT_WORK_TREE: root,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: join(repository, "objects"),
  };
  const git = localGit(root, signal, alternates);
  const result: ReplacedWorkspace = {
    conflicts: 0,
    kept: [],
    staged: [],
    commits: unmoved.map(subject),
    branches: [],
    stashes: [],
  };
  for (const source of staged.sources) {
    const ref = `refs/heads/${source.name}`;
    if (ref === staged.branch) continue;
    const { from, to } = moves.landing(source.commit);
    if (from !== source.commit) {
      result.branches.push(source.name);
      // With none of its commits it would only look like the branch.
      if (input.needs.includes(from) || moves.onRemote(from)) continue;
    }
    await check(remote(["update-ref", ref, to]), "update-ref");
  }
  const stashes = new Map<string, string>();
  for (const stash of staged.stashes) {
    const now = moves.movedTo(stash);
    if (now === undefined) result.stashes.push(subject(stash));
    else stashes.set(now, stash);
  }
  for (const skipped of await restoreStashes([...stashes.keys()], (env) =>
    localGit(root, signal, env),
  )) {
    result.stashes.push(subject(stashes.get(skipped) as string));
  }
  const gone = lost.told();
  if (gone !== undefined) result.lost = gone;
  const away = elsewhere.told();
  if (away !== undefined) result.elsewhere = away;

  const written = new Map<string, Entry | null>();
  const branchFolders = new Set([...current.keys()].flatMap(foldersOf));
  const beside = (path: string, suffix = SIDE) => {
    let name = `${path}${suffix}`;
    for (
      let n = 2;
      current.has(name) || branchFolders.has(name) || written.has(name);
      n += 1
    ) {
      name = `${path}${suffix}-${n}`;
    }
    return name;
  };
  const hash = async (file: string, path: string) =>
    (
      await required(
        git(["hash-object", "-w", `--path=${path}`, "--", file]),
        "hash-object",
      )
    ).trim();
  const empty = (
    await required(git(["hash-object", "-w", "/dev/null"]), "hash-object")
  ).trim();

  const merge = async ({ path, before, after }: Change) => {
    // git's listing came through as text: a name that is not UTF-8 is no
    // longer its name, so nothing here can be applied to it.
    if (path.includes("\uFFFD")) return void result.kept.push(path);
    const now = current.get(path);
    const keep = () => {
      result.kept.push(path);
      if (after?.mode !== "160000") {
        written.set(beside(path), after);
      }
    };
    if (after === null) {
      if (now === undefined) return;
      if (now.oid === before?.oid) written.set(path, null);
      else result.kept.push(path);
      return;
    }
    if (now === undefined) {
      written.set(path, after);
      // The branch deleted what the session had changed.
      if (before !== null) result.kept.push(path);
      return;
    }
    if (now.oid === after.oid && now.mode === after.mode) return;
    if (now.oid === before?.oid) return void written.set(path, after);
    const mode = before?.mode === after.mode ? now.mode : after.mode;
    // A mode alone goes onto a file: a link's blob is its target, not text.
    if (after.oid === before?.oid && regular(now) && regular(after)) {
      return void written.set(path, { mode, oid: now.oid });
    }
    if (![now, after, before].every((e) => e === null || regular(e as Entry))) {
      return keep();
    }
    const merged = await git([
      "merge-file",
      "--object-id",
      "-L",
      "current",
      "-L",
      "base",
      "-L",
      "checkpoint",
      now.oid,
      before?.oid ?? empty,
      after.oid,
    ]);
    // Over 127 is an error, a binary file for one.
    if (merged.code < 0 || merged.code > 127) return keep();
    result.conflicts += merged.code;
    written.set(path, { mode, oid: merged.stdout.trim() });
  };

  for (const change of await diff(base, staged.worktree)) {
    if (!remoteChanges.has(same(change))) await merge(change);
  }

  // Untracked files the branch now has a file at are merged like any other;
  // the rest are written back byte for byte, after the tracked ones.
  const plain: (typeof input.untracked)[number][] = [];
  for (const [at, file] of input.untracked.entries()) {
    if (!current.has(file.path)) {
      plain.push(file);
      continue;
    }
    const spooled = join(scratch, `untracked-${at}.merge`);
    await writeFile(spooled, file.bytes());
    await merge({
      path: file.path,
      before: null,
      after: {
        mode: file.executable ? "100755" : "100644",
        oid: await hash(spooled, file.path),
      },
    });
    await rm(spooled);
  }

  // What was staged and then edited again is not in the tree merged above.
  if (staged.index !== null) {
    const edited = new Set(
      (await diff(staged.index, staged.worktree)).map(({ path }) => path),
    );
    for (const { path, after } of await diff(staged.head, staged.index)) {
      if (after === null || !edited.has(path)) continue;
      if (current.get(path)?.oid === after.oid) continue;
      // There is no file to put beside a submodule.
      if (after.mode === "160000") {
        result.kept.push(path);
        continue;
      }
      written.set(beside(path, ".staged"), after);
      result.staged.push(path);
    }
  }

  // `update-index --replace` would drop the branch's side of such a clash,
  // and an untracked file could not be written through one.
  const place = placer(
    new Set([...current.keys()].filter((path) => written.get(path) !== null)),
    [...written.keys(), ...plain.map(({ path }) => path)],
  );
  for (const [path, entry] of [...written]) {
    if (entry === null || current.has(path)) continue;
    const placed = place(path);
    if (placed === path) continue;
    written.delete(path);
    written.set(placed, entry);
    result.kept.push(path);
  }

  const index = join(scratch, "merged.index");
  await mkdir(scratch, { recursive: true });
  await copyFile(join(root, ".git", "index"), index);
  const staging = localGit(root, signal, {
    ...alternates,
    GIT_INDEX_FILE: index,
  });
  const removed = [...written]
    .filter(([, entry]) => entry === null)
    .map(([path]) => path);
  for (let at = 0; at < removed.length; at += BATCH) {
    const batch = removed.slice(at, at + BATCH);
    await check(
      staging(["update-index", "--force-remove", "--", ...batch]),
      "update-index",
    );
  }
  for (const [path, entry] of written) {
    if (entry === null) continue;
    await check(
      staging([
        "update-index",
        "--add",
        "--replace",
        "--cacheinfo",
        `${entry.mode},${entry.oid},${path}`,
      ]),
      "update-index",
    );
  }
  const tree = (await required(staging(["write-tree"]), "write-tree")).trim();
  // git's own checkout: it refuses to write through a link or into `.git`.
  // Not `-m`, which stops at a file that looks edited: nothing here is, but
  // the clone's move changed the ctimes its index holds.
  await check(git(["read-tree", "--reset", "-u", "HEAD", tree]), "read-tree");
  await check(
    git(["reset", "--quiet", "--mixed", "--intent-to-add", "HEAD"]),
    "reset",
  );
  await stageSubmodules(git, { head: "HEAD", worktree: tree });

  for (const file of plain) {
    signal.throwIfAborted();
    const path = place(file.path);
    if (path !== file.path) result.kept.push(file.path);
    const refusal = await writeWorkspaceFile({
      bytes: file.bytes(),
      executable: file.executable,
      path,
      workspaceRoot: root,
    });
    if (refusal !== undefined) {
      throw new CheckpointBundleRefused(unwritten(refusal.reason));
    }
  }
  await rm(repository, { force: true, recursive: true });
  // What `fetchRemoteBases` left on commits that a branch has by now.
  for (const refs of ["remote-base", "remote-branches"]) {
    await rm(join(root, ".git", "refs", refs), {
      force: true,
      recursive: true,
    });
  }
  return result;
}
