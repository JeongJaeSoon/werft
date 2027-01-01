import type {
  GitHubApi,
  GitHubRepositoryPermission,
} from "../../action/ports/github-api.ts";

/**
 * Where a person wrote on GitHub: an issue's or a pull request's own text, a
 * comment on it as a whole, or one on a line of its diff.
 */
export const GITHUB_WORDS_SOURCES = ["item", "comment", "line"] as const;
export type GitHubWordsSource = (typeof GITHUB_WORDS_SOURCES)[number];

export type GitHubAuthor = {
  /** GitHub's own number of the account, which a rename keeps. */
  id: number;
  login: string;
  isBot: boolean;
};

/** The GitHub App a person's text was written through. */
export type GitHubViaApp = { id: number | null; clientId: string | null };

/** One text on an issue or a pull request, with what it says. */
export type GitHubWords = {
  source: GitHubWordsSource;
  /** The comment's id; 0 for an item's own text. */
  id: number;
  /** The issue's or pull request's number. */
  number: number;
  onPullRequest: boolean;
  /** An item's title; null for a comment. */
  title: string | null;
  body: string;
  /** Null when GitHub no longer has the account. */
  author: GitHubAuthor | null;
  /** Whether the App this grant is of wrote it. */
  byThisApp: boolean;
  /** Null when GitHub names no App: it does not for each kind of token. */
  viaApp: GitHubViaApp | null;
  /** The first comment of the thread a comment on a line answers in. */
  replyTo: number | null;
  /** The file and line a comment on a line is about. */
  at: { path: string; line: number | null } | null;
  /** What `listItemEdits` names it by. */
  nodeId: string;
  createdAt: Date;
  updatedAt: Date;
};

/** What answering a mention reads and writes on GitHub. */
export interface GitHubMentionReads {
  /**
   * One page (from 1) of what was written or changed in the repository since
   * `since`, the oldest change first, and whether GitHub may hold more.
   */
  listChangedWords(
    source: GitHubWordsSource,
    since: Date,
    page: number,
  ): Promise<{ words: GitHubWords[]; more: boolean }>;
  /** The text as it is now; null when it is gone. */
  readWords(
    source: GitHubWordsSource,
    at: { number: number; id: number },
  ): Promise<GitHubWords | null>;
  /**
   * The newest comments of one kind on an issue or pull request, oldest
   * first, and whether there are older ones that are not among them.
   */
  listNewestWords(
    source: "comment" | "line",
    number: number,
  ): Promise<{ words: GitHubWords[]; older: boolean }>;
  /** The first comments on lines a review holds, and whether it has more. */
  listReviewWords(
    number: number,
    reviewId: number,
  ): Promise<{ words: GitHubWords[]; more: boolean }>;
  /** The first lines of the pull request's commits, oldest first. */
  listCommitTitles(
    number: number,
  ): Promise<{ commits: { sha: string; title: string }[]; more: boolean }>;
  /**
   * The commits `head` has and `base` has not, each with what it was built
   * on, in git's order. Null for more than `atMost`, or where some are missing.
   */
  parentsSince(
    base: string,
    head: string,
    atMost: number,
  ): Promise<ReadonlyMap<string, readonly string[]> | null>;
  /**
   * What the account with GitHub's number `accountId` may do in the
   * repository now, whatever it is called by now.
   */
  permissionOfAccount(accountId: number): Promise<GitHubRepositoryPermission>;
  /** Marks the text as seen. Marking it twice is one mark. */
  markSeen(
    source: GitHubWordsSource,
    at: { number: number; id: number },
  ): Promise<void>;
}

export type GitHubMentionApi = GitHubApi & GitHubMentionReads;
