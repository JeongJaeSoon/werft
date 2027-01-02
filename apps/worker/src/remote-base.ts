import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorkspaceDescriptor } from "@werft-ai/contracts";
import { OutsideError } from "@werft-ai/runtime-core";
import type { GitExtras } from "./git-environment.ts";
import { messageOf } from "./message-of.ts";
import {
  check,
  type Git,
  GitResourceLimitError,
  type GitRunOptions,
  redactor,
  routed,
  runPreparingGit,
  splitSecret,
} from "./workspace.ts";
import { isDiskFull } from "./workspace-tree.ts";

/** What it takes to reach one repository of the session's from a repository of the worker's own. */
export type RepositoryAccess = {
  repository: Pick<
    NonNullable<WorkspaceDescriptor["repository"]>,
    "url" | "access"
  >;
  /** Set for a repository the session attached besides its own. */
  attachedId?: string | undefined;
  /** The worker's repository relay, as `GitWorkspace` takes it. */
  repositoryTransport: ((token: string) => string) | null;
  egressTraceId?: string | undefined;
};

/** The commits a light checkpoint left to one repository. */
export type RemoteBase = {
  access: RepositoryAccess;
  commits: readonly string[];
  /** Of the files, only the contents that `commits` have are fetched. */
  contentsOnDemand?: true | undefined;
};

/** The remote would not let this session read its repository. */
export class RemoteBaseRefused extends OutsideError {
  constructor(
    said: string,
    /** The attached repository; unset for the session's own. */
    readonly attachedId?: string,
    /** It lets the session read, and does not have what was asked for. */
    readonly gone = false,
  ) {
    super("git", `The repository refused the fetch: ${said}`);
  }
}

/** The remote did not answer; the restore waits and asks again. */
export class RemoteBaseUnreachable extends OutsideError {
  constructor(said: string) {
    super("git", `The repository did not answer: ${said}`);
  }
}

// What git says, directly or through the egress proxy, whose own refusals are
// a 403 or a 409.
const NOT_BY_ID = /not our ref|unadvertised object/i;
const REFUSED =
  /returned error: 40[1349]\b|Repository not found|repository '[^']*' not found|Authentication failed|could not read Username/i;

/** A network git command's failure, as refused or as not answered. */
export function remoteFailure(said: string, attachedId?: string): Error {
  // A host also answers 403 for too many requests, and says so in words.
  return REFUSED.test(said) && !/rate limit/i.test(said)
    ? new RemoteBaseRefused(said, attachedId)
    : new RemoteBaseUnreachable(said);
}

/**
 * A git in the bare repository `into` whose network commands reach the
 * repository of `access` under `url`. `into` must be one the worker just made:
 * the engine's own config never sees the credential.
 */
export function repositoryGit(
  access: RepositoryAccess,
  into: string,
  signal: AbortSignal,
) {
  const { repository } = access;
  const remote = routed(
    splitSecret(repository.url),
    repository.access,
    access.repositoryTransport,
    access.attachedId,
  );
  const git = (
    args: string[],
    {
      config = [],
      ...options
    }: NonNullable<Parameters<Git>[1]> &
      Pick<GitRunOptions, "deadlineMs" | "input" | "limits"> &
      Pick<GitExtras, "config"> = {},
  ) =>
    runPreparingGit(args, {
      ...options,
      cwd: options.cwd ?? into,
      egressTraceId: access.egressTraceId,
      extra: { config, env: { GIT_DIR: into } },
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
 * Fetches `commits` into `into`, leaving a ref on each, and answers those the
 * repository no longer has: a commit counts as gone only after every branch
 * was fetched too, since a server may refuse to be asked by commit id.
 */
async function fetchCommits(
  { access, commits }: RemoteBase,
  into: string,
  signal: AbortSignal,
  options: { filter?: string; depth?: string } = {},
): Promise<string[]> {
  const { git, url } = repositoryGit(access, into, signal);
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
  if (byId.code === 0) return [];
  if (!NOT_BY_ID.test(byId.stderr)) {
    throw remoteFailure(byId.stderr.trim(), access.attachedId);
  }
  // Whole history here: the commit is rarely a branch's tip. The fetch above
  // may have brought the commits that are one, and left `into` shallow there.
  const branches = await fetch(
    [options.filter, options.depth && "--depth=2147483647"],
    ["+refs/heads/*:refs/remote-branches/*"],
  );
  if (branches.code !== 0) {
    throw remoteFailure(branches.stderr.trim(), access.attachedId);
  }
  const gone: string[] = [];
  for (const commit of commits) {
    if ((await git(["cat-file", "-e", `${commit}^{commit}`])).code !== 0) {
      gone.push(commit);
      continue;
    }
    await check(
      git(["update-ref", `refs/remote-base/${commit}`, commit]),
      "update-ref",
    );
  }
  return gone;
}

/**
 * Downloads the objects `ids` into `into`: contents of files that a workspace
 * was cloned without. All of them arrive, or it throws: within `deadlineMs`, in
 * a pack of at most `maxBytes` (Linux only), where `bounds` are given, and as
 * a clone is otherwise.
 */
export async function fetchObjects(
  access: RepositoryAccess,
  into: string,
  ids: readonly string[],
  signal: AbortSignal,
  bounds?: { deadlineMs: number; maxBytes: number },
): Promise<void> {
  const { git, url } = repositoryGit(access, into, signal);
  const fetched = await git(
    [
      // Nothing to negotiate: a file's contents have no history.
      ...["-c", "fetch.negotiationAlgorithm=noop"],
      ...["fetch", "--quiet", "--no-tags", "--no-write-fetch-head"],
      ...["--stdin", "--", url],
    ],
    {
      network: true,
      input: `${ids.join("\n")}\n`,
      ...(bounds && {
        deadlineMs: bounds.deadlineMs,
        // As unlimited as the clone is, but for the disk.
        limits: {
          cpuSeconds: Math.ceil(bounds.deadlineMs / 1000),
          fileSizeBytes: bounds.maxBytes,
          memoryBytes: Number.MAX_SAFE_INTEGER,
        },
      }),
    },
  ).catch((error: unknown) => {
    if (!(error instanceof GitResourceLimitError)) throw error;
    throw error.limit === "file_size"
      ? new GitResourceLimitError(
          `file too large: ${ids.length} contents to download are over ${bounds?.maxBytes} bytes`,
        )
      : new RemoteBaseUnreachable(error.message);
  });
  if (fetched.code !== 0) {
    throw objectsFailure(fetched.stderr.trim(), access.attachedId);
  }
}

/**
 * Downloads, in one request, what `into` lacks of the files as they are at
 * each of `commits`, and nothing of their history.
 */
export async function fetchTreeContents(
  access: RepositoryAccess,
  into: string,
  commits: readonly string[],
  signal: AbortSignal,
): Promise<void> {
  const { git } = repositoryGit(access, into, signal);
  const listed = await git([
    ...["rev-list", "--objects", "--no-walk", "--missing=print"],
    ...commits,
  ]);
  await check(Promise.resolve(listed), "rev-list");
  const missing = listed.stdout
    .split("\n")
    .filter((line) => line.startsWith("?"))
    .map((line) => line.slice(1));
  if (missing.length > 0) await fetchObjects(access, into, missing, signal);
}

/** What a failed `fetchObjects` failed for. */
export function objectsFailure(said: string, attachedId?: string): Error {
  if (isDiskFull(said)) {
    const why = "The disk has no room for what the repository sent";
    return new OutsideError("git", `${why}: ${said}`);
  }
  // It no longer has them, so asking again would not help.
  return NOT_BY_ID.test(said)
    ? new RemoteBaseRefused(said, attachedId, true)
    : remoteFailure(said, attachedId);
}

const initBare = (access: RepositoryAccess, into: string, stop: AbortSignal) =>
  check(
    repositoryGit(access, into, stop).git(
      ["init", "--quiet", "--bare", "--template=", into],
      { cwd: "/" },
    ),
    "init",
  );

/**
 * The commits of `bases` their repositories no longer have, asked before the
 * workspace is touched and without downloading their history.
 */
export async function goneFromRemote(
  bases: readonly RemoteBase[],
  signal: AbortSignal,
): Promise<string[]> {
  const gone: string[] = [];
  for (const base of bases) {
    const into = await mkdtemp(join(tmpdir(), "werft-remote-base-"));
    try {
      await initBare(base.access, into, signal);
      gone.push(
        ...(await fetchCommits(base, into, signal, {
          filter: "--filter=tree:0",
          depth: "--depth=1",
        })),
      );
    } finally {
      await rm(into, { force: true, recursive: true });
    }
  }
  return gone;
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
  await initBare(access, into, signal);
  const gone = await fetchCommits({ access, commits: [commit] }, into, signal);
  return gone.length === 0;
}

/**
 * A new spool under `prefix` holding the base history beside the tree.
 * Undefined when the volume cannot hold both: the tree goes first then, and
 * the fetch follows.
 */
export async function fetchBesideTree(
  bases: readonly [RemoteBase, ...RemoteBase[]],
  prefix: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  let spool: string | undefined;
  try {
    spool = await mkdtemp(prefix);
    const into = join(spool, "checkpoint.git");
    await initBare(bases[0].access, into, signal);
    await fetchRemoteBases(bases, into, signal);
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
export async function fetchRemoteBases(
  bases: readonly RemoteBase[],
  into: string,
  signal: AbortSignal,
): Promise<void> {
  // One without old contents goes last: a repository asked after it would take
  // the commits they share for whole, and leave those contents out too.
  const whole = bases.filter((base) => !base.contentsOnDemand);
  const light = bases.filter((base) => base.contentsOnDemand);
  for (const base of [...whole, ...light]) {
    const gone = await fetchCommits(
      base,
      into,
      signal,
      base.contentsOnDemand && { filter: "--filter=blob:none" },
    );
    if (gone.length > 0) {
      // It had them a moment ago; the next attempt's check decides.
      throw new RemoteBaseUnreachable("a base commit went away mid-restore");
    }
  }
  // A bundle carries every file its commits do not have.
  for (const { access, commits } of light) {
    await fetchTreeContents(access, into, commits, signal);
  }
}
