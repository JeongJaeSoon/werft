import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { Git } from "./workspace.ts";

/** A submodule's path and the commit the index names for it. */
export type Gitlinks = ReadonlyMap<string, string>;

type Submodules =
  | { status: "refused"; reason: string }
  /** `filled` are those with files in their folder, which come back empty. */
  | { status: "kept"; filled: string[] };

type GitIn = (root: string, gitDirectory: string) => Promise<Git>;

const refused = (reason: string) => ({ status: "refused" as const, reason });

/** The submodules `git ls-files --stage -z` or `git ls-tree -z` listed. */
export function gitlinksIn(listed: string): Gitlinks {
  const links = new Map<string, string>();
  for (const entry of listed.split("\0")) {
    const [meta = "", path = ""] = entry.split("\t");
    const oid = /^160000 (?:commit )?([0-9a-f]+)/.exec(meta)?.[1];
    if (oid !== undefined) links.set(path, oid);
  }
  return links;
}

/**
 * Of the submodules at `paths`, those that came with the repository, and the
 * commits it named for each: in the `pin` the worker fetched, or in what
 * HEAD builds on that a branch of the remote has. One the session added is
 * in neither.
 */
export async function givenSubmodules(
  git: Git,
  paths: readonly string[],
  pin: string | undefined,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const pins = pin === undefined ? [] : [pin];
  const own = await git([
    ...["rev-list", "--boundary", "--ignore-missing", "HEAD"],
    ...["--not", "--remotes", ...pins],
  ]);
  const met = own.stdout
    .split("\n")
    .flatMap((line) => (line.startsWith("-") ? [line.slice(1)] : []));
  const given = new Map<string, string[]>();
  const from = own.stdout.trim() === "" ? ["HEAD"] : met;
  for (const commit of own.code === 0 ? [...from, ...pins] : pins) {
    const tree = await git(["ls-tree", "-z", commit, "--", ...paths]);
    if (tree.code !== 0) continue;
    for (const [path, oid] of gitlinksIn(tree.stdout)) {
      given.set(path, [...(given.get(path) ?? []), oid]);
    }
  }
  return given;
}

/**
 * Whether a checkpoint can go without what is in the folders of the
 * submodules in `links`: it holds the commit of each and nothing else, and
 * never asks where one comes from. So a folder may be missing, empty, or
 * just as its remote has it; anything the session did in one refuses the
 * capture. `gitIn` is a git over the checkout at a path, run with that
 * repository's own filters, hooks and helpers off.
 */
export async function checkSubmodules(input: {
  root: string;
  links: Gitlinks;
  given: ReadonlyMap<string, readonly string[]>;
  gitIn: GitIn;
}): Promise<Submodules> {
  const { root, links, given, gitIn } = input;
  const filled: string[] = [];
  for (const [path, commit] of links) {
    const from = given.get(path);
    if (from === undefined) {
      return refused(
        `${path} is a submodule (a git worktree or clone inside the workspace, once added, is one; a branch made with git switch -c in the workspace itself is not)`,
      );
    }
    const at = join(root, path);
    const found = await lstat(at).catch(() => null);
    if (found === null) continue;
    if (
      !found.isDirectory() ||
      (await realpath(at)) !== join(await realpath(root), path)
    ) {
      return refused(`${path} is a submodule whose folder was replaced`);
    }
    const entries = await readdir(at);
    if (entries.length === 0) continue;
    if (!entries.includes(".git")) {
      return refused(
        `${path} is a submodule that is not checked out, and there are files in its folder, which a checkpoint cannot carry`,
      );
    }
    const changed = await changedIn(at, commit, from, gitIn);
    if (changed !== undefined) {
      return refused(
        `${path} is a submodule ${changed}, which a checkpoint cannot carry`,
      );
    }
    filled.push(path);
  }
  return { status: "kept", filled };
}

/** What the checkout of `commit` at `at` holds that its remote does not. */
async function changedIn(
  at: string,
  commit: string,
  given: readonly string[],
  gitIn: GitIn,
): Promise<string | undefined> {
  const unread = "that git cannot read";
  const git = await gitIn(at, join(at, ".git")).catch(() => undefined);
  if (git === undefined) return unread;
  const head = await git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.code !== 0) return unread;
  if (head.stdout.trim() !== commit) {
    return "checked out at another commit than the one the workspace has added";
  }
  const flagged = await git(["ls-files", "-z", "-v"]);
  const status = await git([
    ...["--no-optional-locks", "status", "--porcelain"],
    ...["--untracked-files=normal", "--ignore-submodules=all"],
  ]);
  // A commit the repository came with may be on no branch of its remote.
  const own = await git([
    ...["rev-list", "--max-count=1", "--ignore-missing", "HEAD"],
    ...["--branches", "refs/stash", "--not", "--remotes", ...given],
  ]);
  const staged = await git(["ls-files", "-z", "--stage"]);
  if ([flagged, status, own, staged].some(({ code }) => code !== 0)) {
    return unread;
  }
  // An entry marked skip-worktree or assume-unchanged hides its changes.
  if (/(?:^|\0)[Sa-z] /.test(flagged.stdout) || status.stdout !== "") {
    return "with changes in it";
  }
  if (own.stdout !== "") {
    return "with commits or stashes in it that its remote does not have";
  }
  const links = gitlinksIn(staged.stdout);
  const nested = await checkSubmodules({
    root: at,
    links,
    given: new Map([...links].map(([path, oid]) => [path, [oid]])),
    gitIn,
  });
  return nested.status === "refused"
    ? `with a submodule in it: ${nested.reason}`
    : undefined;
}
