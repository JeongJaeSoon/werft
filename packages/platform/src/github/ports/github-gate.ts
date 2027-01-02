import type {
  AgentGitHub,
  AgentGitHubSettingsRow,
  EffectiveGitHubPolicy,
  GitHubAppRole,
  GitHubCeiling,
  GitHubPolicyReceiptFields,
  GitHubPurpose,
  GitHubRefusal,
  GitHubReviewEvent,
  ReceiptActor,
  RepositoryCeiling,
} from "@werft-ai/contracts";
import type { RepositoryReadKind } from "@werft-ai/contracts/repository-reads";
import { OutsideError } from "@werft-ai/runtime-core";
import {
  ForgeCredentialError,
  type GitCredential,
  type RepoRef,
  unansweredStatus,
} from "../../action/ports/forge.ts";
import type {
  GitHubApi,
  GitHubRateLimit,
} from "../../action/ports/github-api.ts";
import type { AgentPushedBranches } from "./agent-pushed-branches.ts";
import type { GitHubMentionApi } from "./github-mention-api.ts";

export type GitHubPermissions = Readonly<Record<string, "read" | "write">>;

/** One piece of a session's GitHub work, as a caller asks the gate for it. */
export type GitHubWork = {
  sessionId: string;
  purpose: GitHubPurpose;
  /**
   * Absent: the session's own repository, read off the session row. Another
   * one only as its release lists it.
   */
  repositoryId?: string;
  /**
   * actions_read and pull_request_read only: the repository a model named,
   * as `owner/name` in lowercase. The gate maps it to a catalog repository
   * the session may work on, and refuses it otherwise.
   */
  repositoryName?: string;
  /** dispatch only: a branch name, never `refs/...`. */
  workflow?: { file: string; ref: string };
  /** rerun only: the gate finds its workflow and ref in github_workflow_dispatches. */
  runId?: number;
  /**
   * A pull_request that closes the session's own: the URL of the one closed.
   * In any repository the gate lets only a pull request the platform opened
   * for the session through (`ownPullRequest`).
   */
  pullRequestUrl?: string;
  /** A pull_request that closes one the session may not have opened. */
  closesOther?: true;
  /** merge only: the pull request's number, and the commit it merges. */
  merges?: { number: number; sha: string };
  /**
   * A workspace owner closes the pull request from the console, with a
   * reason: an owner's end of the session does not refuse it. A stop does.
   */
  adminClose?: true;
  /** review only: what a refusal's receipt names. */
  review?: { number: number; commitId: string; event: GitHubReviewEvent };
  /**
   * Who the receipts name. Absent: the human who started the session (a
   * clone has no caller). Null: no one (the push executor).
   */
  actor?: ReceiptActor | null;
  /** An agent's GitHub tool call: its request id, for the receipts. */
  requestId?: string | null;
  /**
   * A read its caller does without where the agent's switch for it is off:
   * nobody asked for it by name, so that refusal leaves no receipt.
   */
  optional?: true;
};

/** A failed call to GitHub, by whether asking again can mend it. */
export type GitHubFailure =
  | { kind: "rate_limited"; retryAt: Date | null }
  | { kind: "transient" }
  | { kind: "permanent"; reasonCode: "github_refused" | "github_api_base" };

/**
 * A failed call to GitHub. Carries GitHub's status and request id. What GitHub
 * said may echo what the request sent (dispatch inputs), so it goes back to the
 * one who sent it and into no log or receipt.
 */
export class GitHubCallError extends OutsideError {
  override readonly name = "GitHubCallError";
  constructor(
    readonly what: string,
    readonly status: number | null,
    readonly requestId: string | null,
    /** What the failed response said of the rate limit, when it said it. */
    readonly rateLimit: GitHubRateLimit | null = null,
    /** GitHub's rate limit refused it: when it lets the next request through. */
    readonly retryAt: Date | null = null,
    /** Its turn came after the time it had to be sent by: GitHub got nothing. */
    readonly unsent = false,
    said: string | null = null,
  ) {
    super(
      "github",
      `GitHub ${what} failed${status === null ? "" : ` (${status})`}`,
    );
    this.#said = said;
  }

  readonly #said: string | null;
  /** GitHub's own words, which no log that writes the error out may hold. */
  get said(): string | null {
    return this.#said;
  }
}

/** How a merge that was sent ended: however reading it fails, it may be done. */
export const MERGE_RESULT_READ = "pull request merge result";

/** Whether a write that failed with `error` may still have been done. */
export const leftUnanswered = (error: unknown): boolean =>
  error instanceof ForgeCredentialError
    ? error.unanswered
    : error instanceof GitHubCallError &&
      (error.what === MERGE_RESULT_READ ||
        (!error.unsent && unansweredStatus(error.status)));

/**
 * What a granted piece of work may call: one repository, one connection,
 * one credential the gate issued. Nothing here issues a credential.
 */
export interface GitHubGrant {
  readonly role: GitHubAppRole;
  readonly repo: RepoRef;
  readonly permissions: GitHubPermissions;
  /** For git over HTTP (clone, push). */
  readonly gitCredential: GitCredential;
  readonly api: GitHubApi;
  /** The rate-limit unit `api` spends from: the connection's `quotaKey`. */
  unit(): Promise<string>;
  /** dispatch and rerun: the allow-list entry that matched. */
  readonly allowedBy: AgentGitHub["actions_allow"][number] | null;
  /**
   * dispatch and rerun: when the run must have been sent by, in epoch
   * milliseconds. Later its branch may take a push again.
   */
  readonly sendBefore?: number;
  /**
   * Which side has `workflows` off, when it is off: the agent's GitHub
   * settings, the workspace ceiling, or both. Only a push names it, so the
   * thread can say who turns it on.
   */
  readonly workflowsOff?: "agent" | "ceiling" | "both";
  /**
   * A push with `workflows` on whose installation has not granted it: the
   * token holds contents alone, and the App is what lacks Workflows.
   */
  readonly workflowsUngranted?: true;
  /**
   * A push of an agent whose pull request merging is off, or of a session
   * that never merges: it brings no open pull request's commits into the
   * branch that one merges into.
   */
  readonly mergeOff?: true;
  /** `mergeOff`, for the session's sake: no switch turns it on. */
  readonly neverMerges?: true;
  /** `mergeOff`, for the turn's sake: a person's own word may merge. */
  readonly unasked?: true;
  /** What the receipts of the work name. */
  readonly context: GitHubWorkContext;
}

/** A grant whose `api` is only what the holder calls. */
export type GrantWith<Api> = Omit<GitHubGrant, "api"> & {
  readonly api: Api;
};

export type GitHubWorkContext = {
  ownerId: string;
  sessionId: string;
  agentId: string | null;
  agentReleaseId: string | null;
  repositoryId: string;
  /** The policy that allowed it, for the receipts of the work. */
  policy: GitHubPolicyReceiptFields;
};

export const AGENT_DELETED_REFUSAL =
  "The agent was deleted, so its sessions can no longer write to GitHub";

export const SESSION_STOPPED_REFUSAL =
  "The session is stopped, so this was not done on GitHub. If it is still needed once the session can be used again, ask for it again";

/** The refusals whose message says what happened and who can do it instead. */
const REFUSAL_MESSAGES: Partial<Record<GitHubRefusal, string>> = {
  agent_deleted: AGENT_DELETED_REFUSAL,
  session_stopped: SESSION_STOPPED_REFUSAL,
  pushed_ref_refused:
    "An agent has pushed a branch or a tag of this name or merged into it, so an agent starts no workflow on it; if the run is needed, ask a person to start it on GitHub",
  not_own_pull_request:
    "This session did not open the pull request, so this call does not close it. `close_other_pull_request` closes it when a person asked for that",
  mention_not_permitted:
    "Whoever wrote the comment on GitHub may not have this done: it takes write access to the repository, a GitHub account linked in Werft and the use of this agent. Say so in your answer, and do not try again",
  mention_late:
    "The comment on GitHub that asks for this was written over an hour ago, and the pull request has commits since then that you did not push for it, or may have. Nothing was merged. Say in your answer that it was not merged because of new commits, and that they can call you again if it is still to be merged; do not try again",
  mention_base_changed:
    "The pull request is to be merged into another branch than when the comment on GitHub that asks for this was read, or which one it was then is not known, as of a pull request the comment is not on. Nothing was merged. Say in your answer that it was not merged because the branch it goes into may have changed, and that they can call you again in a comment on that pull request if it is still to be merged; do not try again",
  answers_comment_only:
    "A comment on GitHub asked for this turn, and `answer_comment` is the only tool that comments on GitHub in it",
};

export const githubRefusalMessage = (reason: GitHubRefusal): string =>
  REFUSAL_MESSAGES[reason] ?? `GitHub work refused: ${reason}`;

/** A stopped session's write answers as its push does. */
export const githubRefusalCode = (
  reason: string | null | undefined,
): "SESSION_STOPPED" | "GITHUB_REFUSED" =>
  reason === "session_stopped" ? "SESSION_STOPPED" : "GITHUB_REFUSED";

/** A refusal before any GitHub call; its receipt is already written. */
export class GitHubGateError extends Error {
  override readonly name = "GitHubGateError";
  constructor(
    readonly reasonCode: GitHubRefusal,
    readonly receiptId: string | null,
    /** `merge_off` only: which side has merging off. */
    readonly offIn?: "agent" | "ceiling" | "both",
    /** `session_stopped` only: an emergency stop holds the session. */
    readonly emergencyStopped = false,
  ) {
    super(githubRefusalMessage(reasonCode));
  }
}

/**
 * The repository has a GitHub App behind it, but no credential could
 * be issued (no App registered, GitHub failing). The adapter logged why.
 */
export class GitHubUnavailableError extends Error {
  override readonly name = "GitHubUnavailableError";
  constructor(
    message: string,
    readonly receiptId: string | null = null,
  ) {
    super(message);
  }
}

/** One installation's token, cut to the repositories of the session it covers. */
export type GitHubSessionGrant = {
  readonly repositoryIds: readonly string[];
  readonly permissions: GitHubPermissions;
  readonly credential: GitCredential;
};

export type PrivateRepositories = {
  readonly names: readonly string[];
  readonly every: boolean;
};

export interface GitHubGate {
  /**
   * Null when the session's repository is not on GitHub (another host, a
   * bearer token, a public repository): the caller keeps the catalog's
   * credential.
   * Refuses with GitHubGateError before any GitHub call.
   */
  grant(work: GitHubWork): Promise<GitHubGrant | null>;
  /**
   * The catalog ids of the repositories besides its own the session may
   * work on now, in its release's order; absent, none.
   */
  additionalRepositories?(sessionId: string): Promise<string[]>;
  /**
   * Those of the repositories the session may work on, its own among them,
   * that GitHub says are private, as `<host>/<owner>/<name>`, and whether that
   * is `every` one, which it is not of none. GitHub is asked again once its
   * answer is `VISIBILITY_KNOWN_MS` old, however often this is. One it does not
   * say so of in time is left out: whoever asks takes that one for public.
   * With `toAttach`, those it may still attach are among them too.
   */
  privateRepositories?(
    sessionId: string,
    options?: { toAttach: boolean },
  ): Promise<PrivateRepositories>;
  /**
   * The read-only token the session's own requests to a GitHub API carry,
   * api.github.com unless `at` names an Enterprise Server's: for the
   * installation of `wanted` when the session may work on it, else of the
   * first repository an App reaches, its own first. It covers every
   * repository of the session under that installation, and reads issues
   * where the App may. Null when no App of that API serves the session's
   * repositories. Unreadable settings are
   * refused with GitHubGateError and no receipt. Choosing and asking an App
   * leave a failed receipt as `grant` does: an ambiguous or removed App is
   * the GitHubGateError of its reason, an App no connection reaches and a
   * failed token request are ForgeCredentialError (the cause is not named),
   * GitHub refusing the permissions is app_permission_missing. A connection
   * that issues no session token is GitHubUnavailableError, with no receipt.
   */
  sessionGrant?(
    sessionId: string,
    wanted: RepoRef | null,
    at?: { host: string; port: number },
  ): Promise<GitHubSessionGrant | null>;
}

/** What the gate reads of a session at every grant. */
export type GitHubSessionContext = {
  pushStopped?: boolean;
  /** A post the session was working from is gone; refused as `deleted` is. */
  sourceDeleted?: boolean;
  /**
   * An emergency stop (its agent's, a channel's or the workspace's) holds the
   * session, or its execution was revoked: nothing of it is written, whoever
   * asks. Reads are judged as before.
   */
  writesStopped?: boolean;
  /** What stops the writes is an emergency stop that holds now. */
  emergencyStopped?: boolean;
  /**
   * An owner ended the session: nothing of it is written but what
   * `GitHubWork.adminClose` lets through.
   */
  adminEnded?: boolean;
  /** It updates packages for a routine, or goes on from one that does. */
  neverMerges?: boolean;
  /** No person asked for the turn it runs: it merges nothing in it. */
  unasked?: boolean;
  /**
   * The turn it runs goes on for a comment on GitHub: GitHub's number of who
   * wrote it, and whether they are linked and may use the agent now. A merge
   * or a close is theirs, whoever first asked for the session's work. `into`:
   * the pull request it is on and the branch that was to be merged into as it
   * was read, the one merge it may ask for (null: not known). `late`:
   * it was written over an hour ago, and merges at most the pull request it is
   * on, as that was when it was read (null: not known) or with no more than
   * its own turns pushed since.
   */
  mention?: {
    authorId: number;
    permitted: boolean;
    into: { repositoryId: string; number: number; base: string } | null;
    late?: {
      read: { repositoryId: string; number: number; headSha: string } | null;
      /** What its turns pushed in the repository, and GitHub took. */
      pushes: readonly { ref: string; from: string; to: string }[];
    };
  };
  ownerId: string;
  sessionId: string;
  repositoryId: string | null;
  /** Null: none given at creation, so the release's list applies whole. */
  attachedRepositoryIds: string[] | null;
  /** The URL and branch the session pinned at creation. */
  repository: { url: string; branch: string } | null;
  /** The human who started the session, for the receipts of clone. */
  startedBy: string | null;
  agent: {
    id: string;
    workspaceId: string;
    githubEnabled: boolean;
    /** Whatever would write to GitHub is refused; reads are judged as before. */
    deleted?: boolean;
  } | null;
  release: { id: string } | null;
  /** What judges the session's GitHub work: read nothing else for it. */
  policy: EffectiveGitHubPolicy;
  /** The agent workspace's ceiling; GITHUB_CEILING_DEFAULT without a settings row. */
  ceiling: GitHubCeiling;
  /** The session workspace's repositories; null allows none. */
  repositoryCeiling: RepositoryCeiling | null;
  /** `github_workspace_settings.revision`; 0 without a row. */
  ceilingRevision: number;
};

export type GitHubDispatchRecord = {
  runId: number;
  repositoryId: string;
  workflow: string;
  ref: string;
};

/**
 * What a token is cached for. A release's read of its instruction file and
 * an agent's conversation read never hand their token to a session's clone,
 * so each first issue for a use leaves its own `mint_github_token` receipt.
 */
export type GitHubTokenUse =
  | "session"
  | "release_instructions"
  | "conversation_read"
  | "config_read"
  | "environment_read"
  | "lockfile_read"
  | "pull_request_checks_read"
  | "dependabot_alerts_read"
  | "visibility_read"
  | "mention";

/** A new release reading its repository's instruction file. */
export type GitHubReleaseRead = {
  /** The release's workspace, where the receipt is written. */
  ownerId: string;
  agentId: string;
  repositoryId: string;
  actor: ReceiptActor | null;
};

/** The contents:read access a release read gets; it can only read. */
export const RELEASE_INSTRUCTIONS_PERMISSIONS: GitHubPermissions =
  Object.freeze({ contents: "read" });

export interface GitHubReleaseReadGate {
  /**
   * The repository and an API holding a `RELEASE_INSTRUCTIONS_PERMISSIONS`
   * token, or null when the repository is not on GitHub or no App is
   * registered for it. Throws GitHubUnavailableError when an App is but
   * cannot be used, and what GitHub throws.
   */
  releaseRead(
    read: GitHubReleaseRead,
  ): Promise<{ repo: RepoRef; api: GitHubApi } | null>;
}

/**
 * Reading a repository's `.werft/config.yaml` for the workspace: no session,
 * no agent and no person asks, so the repository's author App reads with
 * contents:read and nothing else.
 */
export type GitHubConfigRead = {
  workspaceId: string;
  repositoryId: string;
};

export interface GitHubConfigReadGate {
  /** No registered author App means no grant. */
  configRead(
    read: GitHubConfigRead,
  ): Promise<Pick<GitHubApi, "getBranchHead" | "readTree" | "readBlob"> | null>;
}

/** What reading a default branch's lockfiles, and who merged them, takes. */
export const LOCKFILE_READ_PERMISSIONS: GitHubPermissions = Object.freeze({
  contents: "read",
  pull_requests: "read",
});

export interface GitHubEnvironmentReadGate {
  /**
   * What fetching a repository to prepare it takes: a token of contents:read
   * on that repository alone, asked for as a config read is. Null where no
   * author App reads it.
   */
  environmentRead(read: GitHubConfigRead): Promise<GitCredential | null>;
}

export interface GitHubLockfileReadGate {
  /**
   * An API holding a `LOCKFILE_READ_PERMISSIONS` token, asked for as a config
   * read is: by the repository's author App. No registered one means no grant.
   */
  lockfileRead(
    read: GitHubConfigRead,
  ): Promise<Pick<
    GitHubApi,
    "getRepository" | "getBranchHead" | "readBlob" | "history"
  > | null>;
}

/** What reading how a pull request's checks stand takes. */
export const PULL_REQUEST_CHECKS_READ_PERMISSIONS: GitHubPermissions =
  Object.freeze({ actions: "read", checks: "read", pull_requests: "read" });

export interface GitHubPullRequestChecksReadGate {
  /**
   * An API holding a `PULL_REQUEST_CHECKS_READ_PERMISSIONS` token, asked for
   * as a config read is: by the repository's author App.
   */
  pullRequestChecksRead(
    read: GitHubConfigRead,
  ): Promise<Pick<GitHubApi, "getPullRequest" | "getCommitCi"> | null>;
}

/** What reading a repository's Dependabot alerts and their pull requests takes. */
export const DEPENDABOT_ALERTS_READ_PERMISSIONS: GitHubPermissions =
  Object.freeze({ pull_requests: "read", vulnerability_alerts: "read" });

export interface GitHubDependabotAlertsReadGate {
  /**
   * An API holding a `DEPENDABOT_ALERTS_READ_PERMISSIONS` token, asked for as
   * a config read is: by the repository's author App. Null where none is
   * installed on the repository. Throws GitHubPermissionError where the
   * installation has not granted reading them: Apps made before the manifest
   * asked for it have not.
   */
  dependabotAlertsRead(
    read: GitHubConfigRead,
  ): Promise<Pick<GitHubApi, "getDependabotAlerts"> | null>;
}

/**
 * What reading the texts that call the App takes, and answering them where
 * they are. It writes no contents: a merge or a push is a session's.
 */
export const MENTION_PERMISSIONS: GitHubPermissions = Object.freeze({
  actions: "read",
  checks: "read",
  contents: "read",
  issues: "write",
  pull_requests: "write",
});

export interface GitHubMentionGate {
  /**
   * An API holding a `MENTION_PERMISSIONS` token, asked for as a config read
   * is: by the repository's author App. `beforeWrite` as for
   * `GitHubConnection.writeApi`. Null where no App registered in Werft
   * serves the repository on github.com.
   */
  mentionWork(
    at: GitHubConfigRead,
    beforeWrite: () => Promise<void>,
  ): Promise<{
    api: GitHubMentionApi;
    repo: RepoRef;
    connectionId: string;
  } | null>;
}

/** The reads a conversation turn's token is granted for. */
export type GitHubConversationReadKind =
  | RepositoryReadKind
  // A look-around proposal's issue or pull request, open or not: the agent's
  // own read, as its run's are.
  | "issue";

/**
 * Read only, one row per kind. A CI status by pull request number asks a
 * `pull_request` read for its head first: no kind holds two areas' access.
 */
export const CONVERSATION_READ_PERMISSIONS: Readonly<
  Record<GitHubConversationReadKind, GitHubPermissions>
> = Object.freeze({
  tree: Object.freeze({ contents: "read" }),
  file: Object.freeze({ contents: "read" }),
  pull_request: Object.freeze({ pull_requests: "read" }),
  ci_status: Object.freeze({ actions: "read", checks: "read" }),
  ci_log: Object.freeze({ actions: "read" }),
  issue: Object.freeze({ issues: "read" }),
});

/** The kinds that read CI, which the workflows feature opens. */
export const CONVERSATION_CI_READ_KINDS: readonly GitHubConversationReadKind[] =
  ["ci_status", "ci_log"];

/** An agent's own conversation turn reading one of its repositories. */
export type GitHubConversationRead = {
  /** The agent's workspace, where the receipt is written. */
  workspaceId: string;
  agentId: string;
  repositoryId: string;
  kind: GitHubConversationReadKind;
};

/**
 * What the gate judges an agent's read on, with no session: what a session
 * started now would run under. Read again for every read.
 */
export type GitHubAgentContext = {
  githubEnabled: boolean;
  /** The agent's own GitHub settings; null without a row. */
  settings: AgentGitHubSettingsRow | null;
  /** The active release's `policy_pins.github`; undefined without one. */
  releasePin: unknown;
  ceiling: GitHubCeiling;
  /** `github_workspace_settings.revision`; 0 without a row. */
  ceilingRevision: number;
  /** Null allows none. */
  repositoryCeiling: RepositoryCeiling | null;
};

export interface GitHubAgentContextReader {
  /** Null when the workspace has no such agent. */
  agentContext(
    workspaceId: string,
    agentId: string,
  ): Promise<GitHubAgentContext | null>;
}

export interface GitHubConversationReadGate {
  /**
   * The repository and an API holding a read-only token for `kind`, or null
   * when the repository is not on GitHub or no App is registered for it.
   * Refuses with GitHubGateError (no receipt) before asking for a token;
   * throws GitHubUnavailableError when the agent is gone or an App is but
   * cannot be used, and what GitHub throws.
   */
  conversationRead(read: GitHubConversationRead): Promise<{
    repo: RepoRef;
    permissions: GitHubPermissions;
    api: GitHubApi;
    /** The rate-limit unit `api` spends from, as a grant's. */
    unit(): Promise<string>;
  } | null>;
  /**
   * What an agent's turn may read now, judged as `conversationRead` judges
   * it and issuing no token: the agent's repositories inside the workspace's
   * (not whether an App reaches each), and whether a CI read is on. Refuses
   * and throws as `conversationRead` does for the agent.
   */
  conversationRepositories(
    read: Pick<GitHubConversationRead, "workspaceId" | "agentId">,
  ): Promise<{
    repositories: { id: string; repo: RepoRef; branch: string }[];
    ci: boolean;
  }>;
}

export type GitHubGateReceipt = {
  ownerId: string;
  actor: ReceiptActor | null;
  /** The agent's GitHub tool call it was written for; null otherwise. */
  requestId?: string | null;
  operation:
    | "mint_github_token"
    | "dispatch_workflow"
    | "rerun_workflow"
    | "review_pull_request"
    | "merge_pull_request"
    | "answer_comment";
  status: "succeeded" | "failed";
  result: Record<string, unknown>;
  error: { code: "GITHUB_REFUSED"; message: string } | null;
} & (
  | { sessionId: string }
  /** A release or conversation read: no session, so the workspace is the target. */
  | { sessionId: null; workspaceId: string }
);

export interface GitHubGateStore
  extends Pick<AgentPushedBranches, "holdForRun"> {
  context(sessionId: string): Promise<GitHubSessionContext | null>;
  findDispatch(
    repositoryId: string,
    runId: number,
  ): Promise<GitHubDispatchRecord | null>;
  recordReceipt(receipt: GitHubGateReceipt): Promise<string>;
  /**
   * The pull request at `url` recorded for this session: its repository, and
   * whether the platform opened it on GitHub rather than adopting one it
   * found there. Null when the session has none there.
   */
  ownPullRequest(
    sessionId: string,
    url: string,
  ): Promise<{ repositoryId: string; opened: boolean } | null>;
}

/** Repositories one token is cut to; all under one installation. */
export type RepoBundle = readonly [RepoRef, ...RepoRef[]];

/** A GitHub connection: one App and its own token cache. */
export interface GitHubConnection {
  installationChanged?(installationId: number, blocked: boolean): void;
  readonly kind: "app";
  /** False for a GHES `api_base`. */
  readonly githubCom: boolean;
  readonly appId: number | null;
  /**
   * A credential for one repository, permission set and use; `fresh` when it was
   * issued now rather than taken from the cache. GitHub refusing the
   * permissions is GitHubPermissionError.
   */
  credential(
    repo: RepoRef,
    permissions: GitHubPermissions,
    use: GitHubTokenUse,
  ): Promise<{ credential: GitCredential; fresh: boolean }>;
  /**
   * A session's token: one credential cut to all of `repos`, which the
   * installation covering the first must cover, and to `permissions`.
   * GitHub then answers 404 for any other repository and 403 for any
   * permission not in it. Cached and refused as `credential` is.
   */
  sessionCredential?(
    repos: RepoBundle,
    permissions: GitHubPermissions,
  ): Promise<{ credential: GitCredential; fresh: boolean }>;
  /**
   * Whether the App is installed on `repo`, asked with its own JWT; null for
   * a PAT. Issues no installation token.
   */
  installed(repo: RepoRef): Promise<boolean | null>;
  /**
   * What the installation on `repo` has granted, asked with the App's JWT;
   * null when it is not installed there. Issues no installation token.
   */
  grantedPermissions?(repo: RepoRef): Promise<GitHubPermissions | null>;
  /**
   * `installed` for many repositories at once, from the App's installations
   * rather than one lookup per repository. Keyed by `repoKeyOf`; a
   * repository GitHub could not tell about maps to null. Rejects when
   * GitHub does not answer at all.
   */
  installedOn(
    repos: readonly RepoRef[],
  ): Promise<ReadonlyMap<string, boolean | null>>;
  /**
   * The GitHub rate-limit unit a request for `repo` spends from:
   * `app:<api_base>:<installation id>`, or `pat:<api_base>:<user id>` for
   * the user `GET /user` names. Throws when that cannot be told now.
   */
  quotaKey(repo: RepoRef): Promise<string>;
  /**
   * `api` for work that writes. `beforeWrite` is asked as the last thing
   * before each request that changes something on GitHub, after its turn among
   * the writes came. What it throws is thrown in place of the request, which
   * is not sent.
   */
  writeApi(
    beforeWrite: () => Promise<void>,
    repo: RepoRef,
    issued: GitCredential,
  ): GitHubApi;
  /** `writeApi`, with what answering a mention reads and writes besides. */
  mentionApi?(
    ...of: Parameters<GitHubConnection["writeApi"]>
  ): GitHubMentionApi;
  api(repo: RepoRef, credential: GitCredential): GitHubApi;
}

/** GitHub refused to issue a token with the permissions asked (422). */
export class GitHubPermissionError extends OutsideError {
  override readonly name = "GitHubPermissionError";
  constructor(message: string) {
    super("github", message);
  }
}

/** A connection registered in the console: a `github_apps` row. */
export type RegisteredGitHubConnection = {
  id: string;
  appId: number;
  connection: GitHubConnection;
};

/**
 * What can serve a catalog repository for a role: its own connection (a
 * catalog App), or the console's connections of that role, of which
 * the repository's pin picks one.
 */
export type GitHubConnectionSource =
  | { kind: "fixed"; connection: GitHubConnection }
  | {
      kind: "registered";
      candidates: readonly RegisteredGitHubConnection[];
    };

/** The connections of a catalog repository for `role`, or null for none. */
export type GitHubConnections = (
  repositoryId: string,
  role: GitHubAppRole,
) => GitHubConnectionSource | null;
