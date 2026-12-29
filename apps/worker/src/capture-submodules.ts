import type { Dirent } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import type { SaveBlockKind } from "@werft-ai/contracts";
import { required } from "./capture-checks.ts";
import { because, type Refusal } from "./capture-refusal.ts";
import { askedAt, type RemoteAnswers } from "./capture-submodule-remotes.ts";
import { loggedOf, type Quoting, quoting, textOf } from "./message-of.ts";
import type { Git, GitResult } from "./workspace.ts";

/** A submodule's path and the commit the index names for it. */
type Gitlinks = ReadonlyMap<string, string>;

type Submodules =
  | (Refusal & { status: "refused" })
  | { status: "kept"; submodules?: LeftSubmodules };

/** What a checkpoint goes without, by the submodules' paths. */
export type LeftSubmodules = {
  /** Those with files in their folder, which comes back empty. */
  filled: string[];
  /**
   * Those the workspace has no more, whose repository, still kept, has commits
   * no remote was seen to have.
   */
  lost: string[];
};

/**
 * Git over a submodule. `input` goes to its stdin, and `objects` is one more
 * directory it finds objects in.
 */
export type SubmoduleGit = (
  args: string[],
  options?: Parameters<Git>[1] & { input?: string; objects?: string },
) => Promise<GitResult>;

/** How a capture reaches a submodule's repository, and its remote. */
type Reach = {
  /**
   * A git over the checkout at `root`, run with that repository's own
   * filters, hooks and helpers off.
   */
  gitIn(root: string, gitDirectory: string): Promise<SubmoduleGit>;
  remotes: RemoteAnswers;
};

/** Commits of submodules, whichever of them each one is of. */
type SubmoduleCommits = {
  /** What the repository named before the session did anything. */
  given: readonly string[];
  /** What the session's own branches and stash name now. */
  named: readonly string[];
};

const refused = (why: Refusal) => ({ status: "refused" as const, ...why });

/** What keeps one submodule from being left out; `said` follows its name. */
type Why = {
  kind: SaveBlockKind;
  said: string | Quoting;
  /** The submodule in it that this is about. */
  within?: string | undefined;
};

const UNREAD: Why = { kind: "submodule_folder", said: "that git cannot read" };
const OWN_COMMITS: Why = {
  kind: "submodule_unpushed",
  said: "with commits or stashes in it that its remote does not have",
};
const UNASKED: Why = {
  kind: "submodule_remote_silent",
  said: "with commits in it that its remote, which did not answer, may not have",
};

const whyOf = (name: string, { kind, said, within }: Why): Refusal => {
  const it = quoting((quote) => `${quote(name)} is a submodule`);
  const end = "which a checkpoint cannot carry";
  return because(
    kind,
    {
      text: `${it.text} ${textOf(said)}, ${end}`,
      logged: `${it.logged} ${loggedOf(said)}, ${end}`,
    },
    within === undefined ? name : `${name}/${within}`,
  );
};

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

/** Submodules looked at together, most of the time of each its remote's. */
const AT_ONCE = 16;

/** `work` on each of `items` in order, until one's result is the `last`. */
async function eachOf<T, R>(
  items: readonly T[],
  work: (item: T) => Promise<R>,
  last: (result: R) => boolean,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const lane = async () => {
    while (next < items.length) {
      const at = next++;
      try {
        const result = await work(items[at] as T);
        results[at] = result;
        if (last(result)) next = items.length;
      } catch (error) {
        next = items.length;
        throw error;
      }
    }
  };
  const lanes = await Promise.allSettled(Array.from({ length: AT_ONCE }, lane));
  for (const ran of lanes) if (ran.status === "rejected") throw ran.reason;
  return results;
}

/**
 * What a checkpoint of the workspace at `root` makes of its submodules, and
 * of the submodule repositories it keeps. `listed` is its index as
 * `git ls-files --stage -z` lists it, and `git` runs over the workspace. One
 * with no submodule now is not refused for what is left of those it had: its
 * own files would be lost over commits the checkpoint can only name.
 */
export async function workspaceSubmodules(input: {
  root: string;
  git: Git;
  listed: string;
  /** Commits whose submodules came with the repository. */
  pins: readonly string[];
  /** The commits the session's work started from. */
  began: readonly string[];
  reach: Reach;
}): Promise<Submodules> {
  const { root, git, pins, began, reach } = input;
  const links = gitlinksIn(input.listed);
  const modules = join(root, ".git", "modules");
  if (links.size === 0 && (await lstat(modules).catch(() => null)) === null) {
    return { status: "kept" };
  }
  const commits = await submoduleCommits(git, began);
  if (links.size === 0) {
    const lost = await lostWith(modules, commits, reach, { all: true });
    return {
      status: "kept",
      submodules: { filled: [], lost: lost.map(({ name }) => name) },
    };
  }
  const known = await knownSubmodules(
    git,
    [...links.keys()],
    [...pins, ...began],
  );
  const checked = await checkSubmodules({ root, links, known, commits, reach });
  if (checked.status === "refused") return checked;
  const why = lostReason(await lostWith(modules, commits, reach));
  return why === undefined ? checked : refused(why);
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

/**
 * Why a checkpoint cannot leave out what a submodule's repository holds;
 * undefined when it can. The one place that is decided, on two grounds: a
 * commit came with the repository, or a remote says during this capture that
 * a branch or tag of its has it. What git recorded of a remote earlier is no
 * ground, since its address and what it has may both have changed; it only
 * says when more is worth asking. A commit on neither ground refuses the
 * capture.
 */
async function ownCommits(
  git: SubmoduleGit,
  { given, named }: SubmoduleCommits,
  { remotes }: Reach,
): Promise<Why | undefined> {
  const held = [...given];
  /** A commit not among `held`, "" for none, undefined when git cannot say. */
  const missing = async (
    more: { unless?: string[]; objects?: string } = {},
  ) => {
    const listed = await git(
      [
        ...["rev-list", "--max-count=1", "--ignore-missing", "--stdin"],
        ...["HEAD", "refs/stash", "--branches", "--tags"],
        ...(more.unless ?? []),
      ],
      {
        // A remote may have more tags than a command line has room for.
        input: [...named, ...held.map((oid) => `^${oid}`), ""].join("\n"),
        ...(more.objects && { objects: more.objects }),
      },
    );
    return listed.code === 0 ? listed.stdout.trim() : undefined;
  };
  let left = await missing();
  let answered = true;
  if (left) {
    const listed = await required(git(["remote", "-v"]), "remote");
    const addresses = linesOf(listed).flatMap(
      (line) => askedAt(/^[^\t]*\t(.*) \(fetch\)/.exec(line)?.[1] ?? "") ?? [],
    );
    const tips = await Promise.all(addresses.map((at) => remotes.tips(at)));
    answered = !tips.includes(undefined);
    for (const oids of tips) held.push(...(oids ?? []));
    left = await missing();
    // A branch of the remote may have moved on from the commit fetched of it.
    if (left && (await missing({ unless: ["--not", "--remotes"] })) === "") {
      const path = async (name: string) => {
        const args = ["rev-parse", "--path-format=absolute", "--git-path"];
        return (await required(git([...args, name]), "rev-parse")).trimEnd();
      };
      const refs = linesOf(await required(git(["show-ref", "--head"]), "refs"));
      const fetched = await remotes.missingWithHistory(
        addresses.filter((_, at) => tips[at] !== undefined),
        {
          objects: await path("objects"),
          shallow: await path("shallow"),
          commits: refs.flatMap(
            (ref) => /^(\S+) refs\/remotes\//.exec(ref)?.[1] ?? [],
          ),
        },
        { refs, named, held },
        (objects) => missing({ objects }),
      );
      left = fetched.left;
      answered &&= fetched.whole;
    }
  }
  if (left === undefined) return UNREAD;
  if (left === "") return undefined;
  return answered ? OWN_COMMITS : UNASKED;
}

/** A submodule's repository and its name, which may have slashes in it. */
type Kept = { at: string; name: string };

/** The submodule repositories in `directory`, but not those in one of them. */
async function keptIn(directory: string, within: string): Promise<Kept[]> {
  const entries: Dirent[] = await readdir(directory, {
    withFileTypes: true,
  }).catch((error: unknown) => {
    // Nothing is kept there, or `.git` is a file that names where it is.
    const { code } = error as { code?: unknown };
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  });
  const found: Kept[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const at = join(directory, entry.name);
    const name = `${within}${entry.name}`;
    if (await lstat(join(at, "HEAD")).catch(() => null)) {
      found.push({ at, name });
    } else {
      found.push(...(await keptIn(at, `${name}/`)));
    }
  }
  return found;
}

type Lost = { name: string; why: Why };

const lostReason = ([lost]: readonly Lost[]) =>
  lost && whyOf(lost.name, lost.why);

/**
 * Which submodule repositories kept in `directory` hold what their remotes do
 * not: the first, or `all`. A submodule's commits stay there once its folder is
 * emptied, and once the branch checked out has no such submodule.
 */
async function lostWith(
  directory: string,
  commits: SubmoduleCommits,
  reach: Reach,
  { all = false, within = "" } = {},
): Promise<Lost[]> {
  const found = await eachOf(
    await keptIn(directory, within),
    async ({ at, name }): Promise<Lost[]> => {
      try {
        const git = await reach.gitIn(at, at).catch(() => undefined);
        if (git === undefined) return [{ name, why: UNREAD }];
        const why = await ownCommits(git, commits, reach);
        if (why !== undefined) return [{ name, why }];
        const inner = await submoduleCommits(git, commits.given);
        return await lostWith(join(at, "modules"), inner, reach, {
          all,
          within: `${name}/`,
        });
      } catch (error) {
        if (!all) throw error;
        return [{ name, why: UNREAD }];
      }
    },
    (lost) => !all && lost.length > 0,
  );
  return found.flat();
}

/**
 * Whether a checkpoint can go without what is in the folders of the
 * submodules in `links`: it holds the commit of each and nothing else. So a
 * folder may be missing, empty, or just as its remote has it (`ownCommits`);
 * anything the session did in one refuses the capture.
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
  const checked = await eachOf(
    [...links],
    async ([path, commit]): Promise<{ filled?: string; why?: Refusal }> => {
      if (!known.has(path)) {
        return {
          why: because(
            "nested_repository",
            quoting(
              (quote) =>
                `${quote(path)} is a submodule (a git worktree or clone inside the workspace, once added, is one; a branch made with git switch -c in the workspace itself is not)`,
            ),
            path,
          ),
        };
      }
      const at = join(root, path);
      const found = await lstat(at).catch(() => null);
      if (found === null) return {};
      if (
        !found.isDirectory() ||
        (await realpath(at)) !== join(await realpath(root), path)
      ) {
        const reason = quoting(
          (quote) => `${quote(path)} is a submodule whose folder was replaced`,
        );
        return { why: because("submodule_folder", reason, path) };
      }
      const entries = await readdir(at);
      if (entries.length === 0) return {};
      if (!entries.includes(".git")) {
        const said =
          "that is not checked out, and there are files in its folder";
        return { why: whyOf(path, { kind: "submodule_folder", said }) };
      }
      const changed = await changedIn(at, commit, commits, reach);
      return changed === undefined
        ? { filled: path }
        : { why: whyOf(path, changed) };
    },
    ({ why }) => why !== undefined,
  );
  const [why] = checked.flatMap((one) => one.why ?? []);
  if (why !== undefined) return refused(why);
  const filled = checked.flatMap((one) => one.filled ?? []);
  return { status: "kept", submodules: { filled, lost: [] } };
}

/** What the checkout of `commit` at `at` holds that its remote does not. */
async function changedIn(
  at: string,
  commit: string,
  commits: SubmoduleCommits,
  reach: Reach,
): Promise<Why | undefined> {
  const git = await reach.gitIn(at, join(at, ".git")).catch(() => undefined);
  if (git === undefined) return UNREAD;
  const head = await git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (head.code !== 0) return UNREAD;
  if (head.stdout.trim() !== commit) {
    return {
      kind: "submodule_moved",
      said: "checked out at another commit than the one the workspace has added",
    };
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
    return { kind: "submodule_changed", said: "with changes in it" };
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
  const lost: Refusal | undefined =
    nested.status === "refused"
      ? nested
      : lostReason(await lostWith(join(at, ".git", "modules"), inner, reach));
  if (lost === undefined) return undefined;
  const inside = "with a submodule in it";
  return {
    kind: lost.cause?.kind ?? "submodule_folder",
    said: {
      text: `${inside}: ${lost.reason}`,
      logged: `${inside}: ${lost.logged ?? lost.reason}`,
    },
    within: lost.cause?.path,
  };
}
