import type {
  ApiErrorCode,
  PullRequest,
  PullRequestReceiptResult,
  PullRequestRefusal,
  PullRequestTemplateRecord,
  ReceiptActor,
} from "@werft-ai/contracts";

/** What an older image answered for a release with GitHub settings. */
export const GITHUB_SETTINGS_UNSUPPORTED: {
  code: ApiErrorCode;
  message: string;
} = {
  code: "GITHUB_REFUSED",
  message: "The agent has GitHub settings this server cannot apply yet",
};

/** What every refused pull request operation answers, and its receipt records. */
export const PULL_REQUEST_REFUSAL_ERRORS: Record<
  PullRequestRefusal,
  { code: ApiErrorCode; message: string }
> = {
  missing_scope: {
    code: "FORBIDDEN",
    message: "This credential does not hold sessions:approve",
  },
  unverified_principal: {
    code: "FORBIDDEN",
    message:
      "A pull request needs a verified human credential: an API key or a signed-in user",
  },
  not_found: { code: "NOT_FOUND", message: "Resource not found" },
  no_repository: {
    code: "BAD_REQUEST",
    message:
      "The session has no repository of its own; name one with repository_id",
  },
  not_pushed: {
    code: "PUSH_NOT_PUSHED",
    message:
      "This session has not pushed that branch; push it with git push first",
  },
  catalog_changed: {
    code: "CATALOG_MISMATCH",
    message: "The repository is no longer registered as it was",
  },
  no_forge: {
    code: "FORBIDDEN",
    message:
      "The repository has no GitHub credential to open pull requests with",
  },
  no_pull_request: {
    code: "PULL_REQUEST_MISSING",
    message:
      "The repository has no pull request of that number that this call can act on",
  },
  forge_failed: {
    code: "BACKEND_UNAVAILABLE",
    message: "The repository host did not take the call",
  },
  github_settings_unsupported: GITHUB_SETTINGS_UNSUPPORTED,
  github_refused: {
    code: "GITHUB_REFUSED",
    message: "The GitHub gate refused the pull request",
  },
  pull_request_merged: {
    code: "PULL_REQUEST_MERGED",
    message: "The pull request was merged; it cannot be closed or reopened",
  },
  pull_request_differs: {
    code: "REVISION_CONFLICT",
    message:
      "The pull request of that number has another title, or was opened by someone else, than the call says; it was neither closed nor merged",
  },
  pull_request_busy: {
    code: "REVISION_CONFLICT",
    message:
      "Another task is at work on this pull request now; it was not taken over",
  },
  merge_blocked: {
    code: "PULL_REQUEST_MERGE_BLOCKED",
    message:
      "The pull request was not merged now; `held_by` says whether GitHub or Werft stopped it, and `reason` says why",
  },
  pull_request_closed: {
    code: "PULL_REQUEST_CLOSED",
    message: "The pull request was closed without being merged",
  },
  head_moved: {
    code: "REVISION_CONFLICT",
    message:
      "The branch now holds another commit than the one this session pushed or the call names",
  },
  base_not_found: {
    code: "NOT_FOUND",
    message:
      "The repository has no branch named `base`; no pull request was opened or changed",
  },
  base_differs: {
    code: "REVISION_CONFLICT",
    message:
      "The branch's pull request is open into another branch than `base`; it was not changed",
  },
  body_part_unclear: {
    code: "REVISION_CONFLICT",
    message:
      "On GitHub, a code block, a comment or an HTML element in that part of the body has no end, or ends outside the part, so changing the part could take out other text; nothing was changed. Ask for it to be closed there, or give the whole text as `body`",
  },
  body_full: {
    code: "REVISION_CONFLICT",
    message:
      "With that part the body would be longer than GitHub takes, so nothing was changed. Give a shorter part, or the whole text as `body`",
  },
  secret_found: {
    code: "BAD_REQUEST",
    message:
      "The text holds what looks like a secret (`places` says where, never the value), so nothing was written on GitHub; take it out, or write a placeholder as `<your-token>`, and call again",
  },
  secret_check_unfinished: {
    code: "BACKEND_UNAVAILABLE",
    message:
      "The text could not be checked for secrets to the end, so nothing was written on GitHub; call again",
  },
};

export type PullRequestOperation =
  | "open_pull_request"
  | "update_pull_request"
  | "comment_pull_request"
  | "close_pull_request"
  | "merge_pull_request";

/** The commit a pull request stands on, for its body's tail. */
export type PullRequestSource = {
  sessionId: string;
  repositoryId: string;
  commit: string;
  /** The turn whose push it was; null when that is not on record. */
  turnSequence: number | null;
};

export type PullRequestReceipt = {
  ownerId: string;
  sessionId: string;
  actor: ReceiptActor;
  /** The agent's GitHub tool call it was written for; absent otherwise. */
  requestId?: string | null;
  operation: PullRequestOperation;
  result: PullRequestReceiptResult & { refusal: PullRequestRefusal | null };
};

export interface PullRequestStore {
  /** The agent of a preview session; null for any other session. */
  previewAgent(ownerId: string, sessionId: string): Promise<string | null>;
  /** Whether the owner's session is frozen: its requester was disabled. */
  isFrozenSession(ownerId: string, sessionId: string): Promise<boolean>;
  /** The session's own repository, or null: also when it is not the owner's. */
  repositoryOf(ownerId: string, sessionId: string): Promise<string | null>;
  /**
   * The session's newest push of `branch` that sent `commit`, unless GitHub
   * turned it down; `"another"` when it sent only other commits there, and
   * null when it sent nothing there.
   */
  findPush(
    sessionId: string,
    repositoryId: string,
    branch: string,
    commit: string,
  ): Promise<{ turnSequence: number | null } | "another" | null>;
  /** The session's pull requests, newest first. */
  listPullRequests(ownerId: string, sessionId: string): Promise<PullRequest[]>;
  findPullRequest(
    ownerId: string,
    sessionId: string,
    repositoryId: string,
    number: number,
  ): Promise<PullRequest | null>;
  /**
   * Writes the receipt and returns its id: `failed` with the refusal's
   * error when `result.refusal` is set, `succeeded` otherwise.
   */
  recordReceipt(input: PullRequestReceipt): Promise<string>;
  /**
   * The receipt of a close, reopen or merge GitHub took, and in the same
   * transaction the session's outcome for `url` made due for the
   * refresher's next read: it no longer reads one closed over 30 days ago.
   */
  recordStateChange(
    input: PullRequestReceipt & {
      url: string;
      // Written now, for a list read before the refresher's next pass.
      outcome?: "closed" | "merged";
    },
  ): Promise<string>;
  /**
   * Notes on the push of `commit` to `head` that GitHub is about to be asked
   * to open its pull request: until `savePullRequest` or `endOpening`, GitHub
   * is asked later whether it did (push-looks.ts).
   */
  beginOpening(at: {
    sessionId: string;
    repositoryId: string;
    head: string;
    commit: string;
  }): Promise<void>;
  /** GitHub said, or was never asked: there is nothing to look for. */
  endOpening(at: {
    sessionId: string;
    repositoryId: string;
    head: string;
  }): Promise<void>;
  /**
   * Records the pull request of a branch the session pushed, with its
   * `open_pull_request` receipt. When the session has it already, keeps that
   * one and the receipt says `created: false`. The first write writes its
   * `github_pull_request` outcome in the same transaction; `created: false`
   * (the forge answered one it did not make) marks that outcome adopted, and
   * one created is the session's work from then on (`github_work`).
   */
  savePullRequest(
    input: Omit<PullRequestReceipt, "operation" | "result"> & {
      repositoryId: string;
      number: number;
      url: string;
      // The title the platform sent; null for one it did not create.
      title: string | null;
      head: string;
      base: string;
      created: boolean;
      // GitHub's own number of the repository, where its answer has it.
      githubRepositoryId?: number | undefined;
      // Whether the session goes on with what comes in for it.
      follow?: boolean;
      // The turn it is the work of; absent: the one that runs.
      turnSequence?: number | null;
      // Which template the body was laid out on; absent: none was read.
      template?: PullRequestTemplateRecord | null | undefined;
    },
  ): Promise<{ pullRequest: PullRequest; created: boolean; receiptId: string }>;
}
