import type { Dirent } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { required } from "./capture-checks.ts";
import { type Git, runGit, splitSecret } from "./workspace.ts";

/** A submodule's path and the commit the index names for it. */
type Gitlinks = ReadonlyMap<string, string>;

type Submodules =
  | { status: "refused"; reason: string }
  /** `filled` are those with files in their folder, which come back empty. */
  | { status: "kept"; filled: string[] };

/** How a capture reaches a submodule's repository, and its remote. */
type Reach = {
  /**
   * A git over the checkout at `root`, run with that repository's own
   * filters, hooks and helpers off.
   */
  gitIn(root: string, gitDirectory: string): Promise<Git>;
  signal: AbortSignal;
  egressTraceId: string | undefined;
};

/** Commits of submodules, whichever of them each one is of. */
type SubmoduleCommits = {
  /** What the repository named before the session did anything. */
  given: readonly string[];
  /** What the session's own branches and stash name now. */
  named: readonly string[];
};

const refused = (reason: string) => ({ status: "refused" as const, reason });

const UNREAD = "that git cannot read";
const OWN_COMMITS =
  "with commits or stashes in it that its remote does not have";
const TAGS_UNASKED =
  "with commits in it on no branch of its remote, which did not answer what tags it has";

/** The submodules `git ls-files --stage -z` or `git ls-tree -z` listed. */
function gitlinksIn(listed: string): Gitlinks {
  const links = new Map<string, string>();
  for (const entry of listed.split("\0")) {
    const [meta = "", path = ""] = entry.split("\t");
    const oid = /^160000 (?:commit )?([0-9a-f]+)/.exec(meta)?.[1];
    if (oid !== undefined) links.set(path, oid);
  }
  return links;
}

/**
 * What a checkpoint of the workspace at `root` makes of its submodules, and
 * of the submodule repositories it keeps. `listed` is its index as
 * `git ls-files --stage -z` lists it, and `git` runs over the workspace.
 */
export async function workspaceSubmodules(input: {
  root: string;
  git: Git;
  listed: string;
  /** What the worker itself last fetched of the repository. */
  pin: string | undefined;
  /** The commits the session's work started from. */
  began: readonly string[];
  reach: Reach;
}): Promise<Submodules> {
  const { root, git, pin, began, reach } = input;
  const links = gitlinksIn(input.listed);
  const modules = join(root, ".git", "modules");
  if (links.size === 0 && (await lstat(modules).catch(() => null)) === null) {
    return { status: "kept", filled: [] };
  }
  const commits = await submoduleCommits(git, began);
  const known = await knownSubmodules(
    git,
    [...links.keys()],
    pin === undefined ? began : [pin, ...began],
  );
  const checked = await checkSubmodules({ root, links, known, commits, reach });
  if (checked.status === "refused") return checked;
  const kept = await checkKeptModules(modules, commits, reach);
  return kept === undefined ? checked : refused(kept);
}

/**
 * Of the submodules at `paths`, those that came with the repository: named in
 * one of `pins`, the commits the worker vouches for, or in what HEAD builds on
 * that a branch of the remote has. One the session added is in neither.
 */
async function knownSubmodules(
  git: Git,
  paths: readonly string[],
  pins: readonly string[],
): Promise<ReadonlySet<string>> {
  const own = await git([
    ...["rev-list", "--boundary", "--ignore-missing", "HEAD"],
    ...["--not", "--remotes", ...pins],
  ]);
  const met = own.stdout
    .split("\n")
    .flatMap((line) => (line.startsWith("-") ? [line.slice(1)] : []));
  const known = new Set<string>();
  const from = own.stdout.trim() === "" ? ["HEAD"] : met;
  for (const commit of own.code === 0 ? [...from, ...pins] : pins) {
    const tree = await git(["ls-tree", "-z", commit, "--", ...paths]);
    if (tree.code !== 0) continue;
    for (const path of gitlinksIn(tree.stdout).keys()) known.add(path);
  }
  return known;
}

/** The submodule commits the trees of `commits` name; one not here has none. */
async function linkedIn(
  git: Git,
  commits: readonly string[],
): Promise<string[]> {
  const linked = new Set<string>();
  for (const commit of new Set(commits)) {
    const tree = await git(["ls-tree", "-r", "-z", commit]);
    if (tree.code !== 0) continue;
    for (const oid of gitlinksIn(tree.stdout).values()) linked.add(oid);
  }
  return [...linked];
}

/**
 * The submodule commits a capture of `git`'s workspace goes by. `began` are
 * the commits the session's work started from. What a branch of the remote
 * names is not among them: the session may have pushed it there itself, and
 * the submodule's commit nowhere.
 */
async function submoduleCommits(
  git: Git,
  began: readonly string[],
): Promise<SubmoduleCommits> {
  const tips = await git([
    ...["for-each-ref", "--format=%(objectname)", "refs/heads"],
  ]);
  const stashes = linesOf(
    await required(git(["stash", "list", "--format=%H"]), "stash list"),
  );
  // What was staged is in a stash's second parent, not in its own tree.
  const stashed =
    stashes.length === 0
      ? []
      : linesOf(
          await required(
            git(["rev-list", "--no-walk", "--parents", ...stashes]),
            "rev-list",
          ),
        ).flatMap((line) => line.split(" "));
  return {
    given: await linkedIn(git, began),
    named: await linkedIn(git, ["HEAD", ...linesOf(tips.stdout), ...stashed]),
  };
}

const linesOf = (listed: string) =>
  listed.split("\n").filter((line) => line !== "");

/** An address on another machine, and no path of this one. */
const ELSEWHERE = /^(?:(?:https?|ssh|git):\/\/|[^/:]+:(?!:|\/\/))/i;

/**
 * The remotes of `git`'s repository that are on another machine, with the
 * addresses each is fetched from. A push moves the tracking branches too, so
 * one that pushes to a path here is not among them.
 */
async function remotesElsewhere(
  git: Git,
): Promise<ReadonlyMap<string, string[]>> {
  const remotes = new Map<string, string[]>();
  const here = new Set<string>();
  const listed = await required(git(["remote", "-v"]), "remote");
  for (const line of linesOf(listed)) {
    const [, name = "", url = "", way] =
      /^([^\t]*)\t(.*) \((fetch|push)\)/.exec(line) ?? [];
    if (!ELSEWHERE.test(url)) here.add(name);
    else if (way === "fetch") {
      remotes.set(name, [...(remotes.get(name) ?? []), url]);
    }
  }
  for (const name of here) remotes.delete(name);
  return remotes;
}

/** The tags, each by its address and object, that a remote said it has. */
const tagsFound = new Set<string>();
const TAGS_DEADLINE_MS = 30_000;
const TAGS_BYTES = 32 * 1024 * 1024;

/**
 * Asks the remote at `url` for its tags, and false when it does not say. Git
 * keeps no word of a tag's having been fetched or pushed. Run outside every
 * repository, so nothing a submodule configures has a part in it.
 */
async function tagsAt(
  url: string,
  { signal, egressTraceId }: Reach,
): Promise<boolean> {
  const remote = splitSecret(url);
  if (!/^https?$/.test(remote.protocol)) return false;
  const listed = await runGit(["ls-remote", "--tags", "--", remote.url], {
    cwd: "/",
    deadlineMs: TAGS_DEADLINE_MS,
    egressTraceId,
    maxStdoutBytes: TAGS_BYTES,
    network: remote,
    overrides: [],
    redact: (text) => text,
    signal,
  }).catch(() => undefined);
  signal.throwIfAborted();
  if (listed?.code !== 0) return false;
  for (const line of linesOf(listed.stdout)) {
    tagsFound.add(`${url} ${line.split("\t")[0]}`);
  }
  return true;
}

/** Why a submodule's repository holds more than its remote; undefined if not. */
async function ownCommits(
  git: Git,
  { given, named }: SubmoduleCommits,
  reach: Reach,
): Promise<string | undefined> {
  const remotes = await remotesElsewhere(git);
  const urls = [...remotes.values()].flat();
  const tags = await git([
    ...["for-each-ref", "--format=%(objectname)", "refs/tags"],
  ]);
  const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  // A shallow clone has no tag of its own for the commit it was given.
  const tips = [...linesOf(tags.stdout), ...linesOf(head.stdout), ...named];
  // A commit the repository came with may be on no branch of its remote.
  const own = () =>
    git([
      ...["rev-list", "--max-count=1", "--ignore-missing", "HEAD"],
      ...["refs/stash", ...named, "--branches", "--tags", "--not"],
      ...[...remotes.keys()].map((name) => `--remotes=${name}`),
      ...given,
      ...tips.filter((oid) =>
        urls.some((url) => tagsFound.has(`${url} ${oid}`)),
      ),
    ]);
  let left = await own();
  let answered = true;
  if (left.code === 0 && left.stdout !== "") {
    for (const url of urls) answered = (await tagsAt(url, reach)) && answered;
    left = await own();
  }
  if (left.code !== 0) return UNREAD;
  if (left.stdout === "") return undefined;
  return answered ? OWN_COMMITS : TAGS_UNASKED;
}

/**
 * Why the submodule repositories kept in `directory` hold what their remotes
 * do not. A submodule's commits stay there once its folder is emptied, and
 * once the branch checked out has no such submodule.
 */
async function checkKeptModules(
  directory: string,
  commits: SubmoduleCommits,
  reach: Reach,
  name = "",
): Promise<string | undefined> {
  const entries: Dirent[] = await readdir(directory, {
    withFileTypes: true,
  }).catch((error: unknown) => {
    // Nothing is kept there, or `.git` is a file that names where it is.
    const { code } = error as { code?: unknown };
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  });
  if (name !== "" && entries.some((entry) => entry.name === "HEAD")) {
    const git = await reach.gitIn(directory, directory).catch(() => undefined);
    const why =
      git === undefined ? UNREAD : await ownCommits(git, commits, reach);
    if (git === undefined || why !== undefined) {
      return `${name} is a submodule ${why}, which a checkpoint cannot carry`;
    }
    return checkKeptModules(
      join(directory, "modules"),
      await submoduleCommits(git, commits.given),
      reach,
      `${name}/`,
    );
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = await checkKeptModules(
      join(directory, entry.name),
      commits,
      reach,
      name === "" || name.endsWith("/")
        ? `${name}${entry.name}`
        : `${name}/${entry.name}`,
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Whether a checkpoint can go without what is in the folders of the
 * submodules in `links`: it holds the commit of each and nothing else, and
 * asks where one comes from only for its tags (`tagsAt`). So a folder may be
 * missing, empty, or just as its remote has it; anything the session did in
 * one refuses the capture.
 */
async function checkSubmodules(input: {
  root: string;
  links: Gitlinks;
  /** The paths of those that came with the repository. */
  known: ReadonlySet<string>;
  commits: SubmoduleCommits;
  reach: Reach;
}): Promise<Submodules> {
  const { root, links, known, commits, reach } = input;
  const filled: string[] = [];
  for (const [path, commit] of links) {
    if (!known.has(path)) {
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
    const changed = await changedIn(at, commit, commits, reach);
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
  commits: SubmoduleCommits,
  reach: Reach,
): Promise<string | undefined> {
  const git = await reach.gitIn(at, join(at, ".git")).catch(() => undefined);
  if (git === undefined) return UNREAD;
  const head = await git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.code !== 0) return UNREAD;
  if (head.stdout.trim() !== commit) {
    return "checked out at another commit than the one the workspace has added";
  }
  const flagged = await git(["ls-files", "-z", "-v"]);
  const status = await git([
    ...["--no-optional-locks", "status", "--porcelain"],
    ...["--untracked-files=normal", "--ignore-submodules=all"],
  ]);
  const staged = await git(["ls-files", "-z", "--stage"]);
  if ([flagged, status, staged].some(({ code }) => code !== 0)) {
    return UNREAD;
  }
  // An entry marked skip-worktree or assume-unchanged hides its changes.
  if (/(?:^|\0)[Sa-z] /.test(flagged.stdout) || status.stdout !== "") {
    return "with changes in it";
  }
  const own = await ownCommits(git, commits, reach);
  if (own !== undefined) return own;
  const links = gitlinksIn(staged.stdout);
  const inner = await submoduleCommits(git, commits.given);
  const nested = await checkSubmodules({
    root: at,
    links,
    known: new Set(links.keys()),
    commits: inner,
    reach,
  });
  const lost =
    nested.status === "refused"
      ? nested.reason
      : await checkKeptModules(join(at, ".git", "modules"), inner, reach);
  return lost === undefined ? undefined : `with a submodule in it: ${lost}`;
}
