import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceDescriptor } from "@werft-ai/contracts";
import { OutsideError } from "@werft-ai/runtime-core";
import { loggedAs, messageOf } from "./message-of.ts";
import {
  causeIn,
  check,
  type Git,
  redactor,
  routed,
  runGit,
  splitSecret,
} from "./workspace.ts";
import { isDiskFull } from "./workspace-tree.ts";

/** What it takes to reach the session's repository from a repository of the worker's own. */
export type RepositoryAccess = {
  descriptor: WorkspaceDescriptor;
  /** The worker's repository relay, as `GitWorkspace` takes it. */
  repositoryTransport: ((token: string) => string) | null;
  egressTraceId?: string | undefined;
};

/** The remote would not let this session read its repository. */
export class RemoteBaseRefused extends OutsideError {
  constructor(said: string) {
    const refused = "The repository refused the fetch";
    super("git", `${refused}: ${said}`);
    loggedAs(this, `${refused}${causeIn(said)}`);
  }
}

/** The remote did not answer; the restore waits and asks again. */
export class RemoteBaseUnreachable extends OutsideError {
  constructor(said: string) {
    const unanswered = "The repository did not answer";
    super("git", `${unanswered}: ${said}`);
    loggedAs(this, `${unanswered}${causeIn(said)}`);
  }
}

// What git says, directly or through the egress proxy, whose own refusals are
// a 403 or a 409.
const NOT_BY_ID = /not our ref|unadvertised object/i;
const REFUSED =
  /returned error: 40[1349]\b|Repository not found|repository '[^']*' not found|Authentication failed|could not read Username/i;

/** A network git command's failure, as refused or as not answered. */
export function remoteFailure(said: string): Error {
  // A host also answers 403 for too many requests, and says so in words.
  return REFUSED.test(said) && !/rate limit/i.test(said)
    ? new RemoteBaseRefused(said)
    : new RemoteBaseUnreachable(said);
}

/**
 * A git in the bare repository `into` whose network commands reach the
 * session's repository under `url`. `into` must be one the worker just made:
 * the engine's own config never sees the credential.
 */
export function repositoryGit(
  access: RepositoryAccess,
  into: string,
  signal: AbortSignal,
): { git: Git; url: string } {
  const { repository } = access.descriptor;
  if (repository === null) {
    throw new Error("The session has no repository");
  }
  const remote = routed(
    splitSecret(repository.url),
    repository.access,
    access.repositoryTransport,
  );
  const git: Git = (args, options = {}) =>
    runGit(args, {
      cwd: options.cwd ?? into,
      egressTraceId: access.egressTraceId,
      extra: { env: { GIT_DIR: into } },
      network: options.network === true ? remote : null,
      overrides: [],
      redact: redactor(
        repository.url,
        remote.secret,
        repository.access === undefined ? [] : [repository.access.token],
      ),
      signal,
    });
  return { git, url: remote.route ?? remote.url };
}

/**
 * Fetches `commits` into `into`, leaving a ref on each. False when the
 * repository answers and no longer has one of them: a commit counts as gone
 * only after every branch was fetched too, since a server may refuse to be
 * asked by commit id.
 */
async function fetchCommits(
  { git, url }: { git: Git; url: string },
  commits: readonly string[],
  options: { filter?: string; depth?: string } = {},
): Promise<boolean> {
  const fetch = (
    limits: ReadonlyArray<string | undefined>,
    refspecs: readonly string[],
  ) =>
    git(
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        ...limits.filter((limit) => limit !== undefined),
        "--",
        url,
        ...refspecs,
      ],
      { network: true },
    );
  const byId = await fetch(
    [options.filter, options.depth],
    commits.map((commit) => `+${commit}:refs/remote-base/${commit}`),
  );
  if (byId.code === 0) return true;
  if (!NOT_BY_ID.test(byId.stderr)) throw remoteFailure(byId.stderr.trim());
  // Whole history here: the commit is rarely a branch's tip. The fetch above
  // may have brought the commits that are one, and left `into` shallow there.
  const branches = await fetch(
    [options.filter, options.depth && "--depth=2147483647"],
    ["+refs/heads/*:refs/remote-branches/*"],
  );
  if (branches.code !== 0) throw remoteFailure(branches.stderr.trim());
  for (const commit of commits) {
    if ((await git(["cat-file", "-e", `${commit}^{commit}`])).code !== 0) {
      return false;
    }
    await check(
      git(["update-ref", `refs/remote-base/${commit}`, commit]),
      "update-ref",
    );
  }
  return true;
}

/**
 * Whether the repository still has every one of `commits`, asked before the
 * workspace is touched and without downloading their history.
 */
export async function remoteHolds(
  access: RepositoryAccess,
  commits: readonly string[],
  signal: AbortSignal,
): Promise<boolean> {
  const into = await mkdtemp(join(tmpdir(), "werft-remote-base-"));
  try {
    const remote = repositoryGit(access, into, signal);
    await check(
      remote.git(["init", "--quiet", "--bare", "--template=", into]),
      "init",
    );
    return await fetchCommits(remote, commits, {
      filter: "--filter=tree:0",
      depth: "--depth=1",
    });
  } finally {
    await rm(into, { force: true, recursive: true });
  }
}

/**
 * `commit` and its whole history in a new bare repository at `into`; false
 * where it is gone. All of it is downloaded: `into` borrows no object from
 * another repository, so it neither reads one nor needs one to stay.
 */
export async function fetchCommitApart(
  access: RepositoryAccess,
  into: string,
  commit: string,
  signal: AbortSignal,
): Promise<boolean> {
  const remote = repositoryGit(access, into, signal);
  await check(
    remote.git(["init", "--quiet", "--bare", "--template=", into]),
    "init",
  );
  return fetchCommits(remote, [commit]);
}

/**
 * A new spool under `prefix` holding the base history beside the tree.
 * Undefined when the volume cannot hold both: the tree goes first then, and
 * the fetch follows.
 */
export async function fetchBesideTree(
  access: RepositoryAccess,
  prefix: string,
  commits: readonly string[],
  signal: AbortSignal,
): Promise<string | undefined> {
  let spool: string | undefined;
  try {
    spool = await mkdtemp(prefix);
    const into = join(spool, "checkpoint.git");
    await check(
      repositoryGit(access, into, signal).git(
        ["init", "--quiet", "--bare", "--template=", into],
        { cwd: spool },
      ),
      "init",
    );
    await fetchRemoteBase(access, into, commits, signal);
    return spool;
  } catch (error) {
    if (spool) await rm(spool, { force: true, recursive: true });
    if (isDiskFull(error)) return undefined;
    throw error;
  }
}

/**
 * Throws what a failed fresh clone is to its restore: one the repository
 * turned down or did not answer is waited out or reported as the fetches
 * are; anything else, a stop included, is thrown as it came.
 */
export function notCloned(error: unknown): never {
  const said = messageOf(error);
  if (!said.includes("git clone failed") || isDiskFull(error)) throw error;
  throw remoteFailure(said);
}

/** The history a light bundle leaves out, fetched into the bare repository `into`. */
export async function fetchRemoteBase(
  access: RepositoryAccess,
  into: string,
  commits: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  if (!(await fetchCommits(repositoryGit(access, into, signal), commits))) {
    // It had them a moment ago; the next attempt's check decides.
    throw new RemoteBaseUnreachable("a base commit went away mid-restore");
  }
}
