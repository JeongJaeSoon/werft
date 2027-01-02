import type { PullRequestMergeMethod } from "@werft-ai/contracts";
import { OutsideError } from "@werft-ai/runtime-core";

// The repository host behind a catalog repository, as the API talks to it:
// the credential the egress proxy logs in with, and the host's own API.
// Repositories authenticate through a GitHub App installation.

/** A repository on its forge: the `<owner>/<name>` of the catalog URL. */
export type RepoRef = {
  owner: string;
  name: string;
  /**
   * GitHub's own number of it, where the catalog holds one: a name can pass
   * to another repository, and a credential is for this one only.
   */
  githubId?: number;
};

/** A Basic login for git over HTTP, scoped to one repository and access. */
export type GitCredential = {
  username: string;
  password: string;
  /** Expiration reported by the GitHub App installation. */
  expiresAt?: Date;
};

export type ForgeRepository = {
  id: number;
  defaultBranch: string;
  private: boolean;
  /** How much disk GitHub uses for its history; absent when it did not say. */
  sizeKilobytes?: number;
  /** What its settings allow; absent when GitHub did not say. */
  mergeMethods?: readonly PullRequestMergeMethod[];
};

/** A pull request as the forge reports it; `head` and `base` are branch names. */
export type ForgePullRequest = {
  number: number;
  url: string;
  state: "open" | "closed";
  head: string;
  /** The commit the head branch points at when the forge answered. */
  headSha: string;
  base: string;
  /** GitHub's own times, as it reports them; null while open or unmerged. */
  mergedAt: string | null;
  closedAt: string | null;
  /** The forge's own number of the repository, when its answer has it. */
  githubRepositoryId?: number;
};

/** One pull request read by number, with the figures its list entry lacks. */
export type ForgePullRequestDetail = ForgePullRequest & {
  title: string;
  /** As GitHub holds it; "" when it has none. */
  body: string;
  /** The login of who opened it; null when GitHub names nobody. */
  openedBy?: string | null;
  mergeCommitSha: string | null;
  /** GitHub's `mergeable_state`; absent or null reads as not mergeable. */
  mergeableState?: string | null;
  /** GitHub's `mergeable`; null while it has not computed the answer. */
  mergeable?: boolean | null;
  draft?: boolean | null;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  commits: number | null;
};

export type ForgeComment = {
  id: number;
  url: string;
  /** False when a comment carrying the marker was edited instead. */
  created: boolean;
};

/**
 * A forge call that failed. The message names what failed and the status,
 * never a token, JWT, key or the forge's response body.
 */
export class ForgeCredentialError extends OutsideError {
  override readonly name = "ForgeCredentialError";

  constructor(
    message: string,
    /** The gate's failed receipt, when the gate left one. */
    readonly receiptId: string | null = null,
    /** Asking again may mend it: no answer, a 5xx or a rate limit. */
    readonly retryable = false,
    /** GitHub answered that no App may read the repository: asking again
     * changes nothing until a person gives the access back. */
    readonly noAccess = false,
    /** A write GitHub did not answer (`unansweredStatus`): it may have been
     * done. */
    readonly unanswered = false,
  ) {
    super("github", message);
  }
}

/** GitHub holds another repository under the name than the one registered. */
export class RepositoryReplacedError extends ForgeCredentialError {
  constructor(
    /** `repoKeyOf` of each. */
    readonly repositories: readonly string[],
    receiptId: string | null = null,
    /** Registered with a GitHub App of its own, which no agent's settings replace. */
    readonly ownApp = false,
  ) {
    super(
      `${repositories.join(", ")} on GitHub is not the repository that was registered: it was deleted, renamed or moved, and the name now belongs to another one. ${
        ownApp
          ? "It is registered with a GitHub App of its own: to use the new one, a workspace owner registers it again as a new entry with a settings file, and a person who manages the agent turns that one on in the agent's GitHub settings"
          : "A person who manages the agent opens the agent's GitHub settings, which say what has the name now, to use that one or to take the name this one has now"
      }`,
      receiptId,
      false,
      true,
    );
  }
}

/** Whether a failed write's status leaves open that the forge did it: none
 * came, it was only accepted, or the forge failed after it took it. */
export const unansweredStatus = (status: number | null | undefined): boolean =>
  status == null || status === 202 || status === 408 || status >= 500;

/** GitHub names are case-insensitive, so a map over repositories keys on this. */
export const repoKeyOf = (repo: RepoRef): string =>
  `${repo.owner}/${repo.name}`.toLowerCase();

/** Whether a repository URL is on github.com, not an Enterprise Server. */
export function isGitHubCom(url: string): boolean {
  try {
    return new URL(url).hostname.toLowerCase() === "github.com";
  } catch {
    return false;
  }
}

/**
 * `https://github.com/<owner>/<name>(.git)` → `{ owner, name }`; the same path
 * on a GHES host. Null for any other path shape.
 */
export function repoRefOf(url: string): RepoRef | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const match = /^\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(
    path,
  );
  if (!match?.[1] || !match[2] || match[2] === "." || match[2] === "..") {
    return null;
  }
  return { owner: match[1], name: match[2] };
}

/** `repoRefOf` a catalog repository, with GitHub's number of it. */
export function catalogRepoRef(entry: {
  url: string;
  githubId?: number | undefined;
}): RepoRef | null {
  const repo = repoRefOf(entry.url);
  return repo === null || entry.githubId === undefined
    ? repo
    : { ...repo, githubId: entry.githubId };
}
