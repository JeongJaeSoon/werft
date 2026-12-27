import type { GitHubApi } from "../action/ports/github-api.ts";
import type {
  GitHubHistoryCommit,
  GitHubTreeFile,
} from "../action/ports/github-history.ts";
import {
  isLockfile,
  type LockedVersion,
  mergeLockedVersions,
  versionsInLockfile,
} from "./lockfiles.ts";

export type DefaultBranchVersion = LockedVersion;

export type LockfileRepository = Pick<
  GitHubApi,
  "getRepository" | "getBranchHead" | "readBlob" | "history"
>;

export type DefaultBranchVersionsDeps = {
  /** Null when no App can read the repository. */
  open(repositoryId: string): Promise<LockfileRepository | null>;
  /** Whether an agent ever pushed to the branch or merged into it. */
  agentPushed(githubRepositoryId: number, branch: string): Promise<boolean>;
  logger: { warn(message: string, fields: Record<string, unknown>): void };
};

/** The most lockfiles read of one repository, those nearest the root first. */
const LOCKFILES = 30;
const LOCKFILE_BYTES = 20 * 1024 * 1024;
/** The most commits in the wait that are looked through. */
const COMMITS = 1000;
/** The most of them that changed one lockfile. */
const LOCKFILE_COMMITS = 20;

/** What Werft writes in the commits of its agents. */
const AGENT_TRAILER = /^Agent-Session:/m;

/**
 * The versions the lockfiles on the repositories' default branches hold,
 * read from GitHub now. A lockfile an agent changed in the last `days` counts
 * only when a person merged that change themselves, and one whose changes
 * GitHub cannot account for does not count. Null when no repository could be
 * read.
 */
export async function defaultBranchVersions(
  deps: DefaultBranchVersionsDeps,
  { repositoryIds, days }: { repositoryIds: readonly string[]; days: number },
): Promise<DefaultBranchVersion[] | null> {
  const read = await Promise.all(
    repositoryIds.map(async (repositoryId) => {
      try {
        const repository = await deps.open(repositoryId);
        return repository === null
          ? []
          : await versionsOf(deps, repository, days);
      } catch (error) {
        deps.logger.warn("Lockfiles of a default branch not read", {
          repository_id: repositoryId,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    }),
  );
  const found = read.filter((versions) => versions !== null);
  return found.length === 0 && read.length > 0
    ? null
    : mergeLockedVersions(found.flat());
}

async function versionsOf(
  deps: DefaultBranchVersionsDeps,
  repository: LockfileRepository,
  days: number,
): Promise<LockedVersion[]> {
  const { id, defaultBranch } = await repository.getRepository();
  const { history } = repository;
  const { commitSha: head } = await repository.getBranchHead(defaultBranch);
  const lockfiles = (await history.files(head))
    .filter(
      ({ path, size }) =>
        isLockfile(path) && size !== null && size <= LOCKFILE_BYTES,
    )
    .sort((a, b) => a.path.split("/").length - b.path.split("/").length)
    .slice(0, LOCKFILES);
  if (lockfiles.length === 0) return [];

  const before = await history.headBefore(defaultBranch, days);
  if (before === null) return [];
  let old = new Map<string, string>();
  let since: Set<string> | null = null;
  if (before !== "unmoved") {
    const { commitSha } = before;
    const [files, commits] = await Promise.all([
      history.files(commitSha),
      history.commitsBetween(commitSha, head, COMMITS),
    ]);
    old = new Map(files.map(({ path, sha }) => [path, sha]));
    since = commits;
  }

  /** Whether an agent's commit in it came in other than by a person's merge. */
  async function broughtByPerson(
    commit: GitHubHistoryCommit,
  ): Promise<boolean> {
    const pulls = await history.pullRequestsOfCommit(commit.sha);
    const into = pulls.filter(
      ({ merged, base }) => merged && base === defaultBranch,
    );
    if (into.length === 0) {
      return (
        pulls.length === 0 &&
        commit.byPeople &&
        !AGENT_TRAILER.test(commit.message) &&
        !(await deps.agentPushed(id, defaultBranch))
      );
    }
    const agents = await Promise.all(
      pulls.map(
        async ({ head, headRepositoryId }) =>
          headRepositoryId === null ||
          (await deps.agentPushed(headRepositoryId, head)),
      ),
    );
    if (!AGENT_TRAILER.test(commit.message) && !agents.includes(true)) {
      return true;
    }
    const merges = await Promise.all(
      into.map(({ number }) => history.mergedByPerson(number)),
    );
    return merges.every(Boolean);
  }

  async function counts({ path, sha }: GitHubTreeFile): Promise<boolean> {
    if (before === "unmoved" || old.get(path) === sha) return true;
    if (since === null) return false;
    const range = since;
    const changes = (await history.commitsTouching(head, path)).filter(
      (commit) => range.has(commit.sha),
    );
    // None in the range though the file differs: GitHub did not say how.
    if (changes.length === 0 || changes.length > LOCKFILE_COMMITS) return false;
    return (await Promise.all(changes.map(broughtByPerson))).every(Boolean);
  }

  const read = await Promise.all(
    lockfiles.map(async (file) => {
      if (!(await counts(file))) return [];
      const text = new TextDecoder().decode(
        await repository.readBlob(file.sha),
      );
      try {
        return versionsInLockfile(file.path, text);
      } catch {
        deps.logger.warn("A lockfile of a default branch does not parse", {
          path: file.path,
        });
        return [];
      }
    }),
  );
  return read.flat();
}
