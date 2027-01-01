import type { AgentUsageScope } from "@werft-ai/contracts";
import type {
  GitHubAuthor,
  GitHubViaApp,
  GitHubWordsSource,
} from "./github-mention-api.ts";

/**
 * `received`: taken in, nothing decided yet. `waiting`: for the session it
 * goes to, which has a turn to end first. `working`: a turn of a session has
 * it, or something that turn waits for. `settled`: over, for `outcome`.
 */
export const GITHUB_MENTION_STATES = [
  "received",
  "waiting",
  "working",
  "settled",
] as const;
export type GitHubMentionState = (typeof GITHUB_MENTION_STATES)[number];

/** How a mention came out. */
export const GITHUB_MENTION_OUTCOMES = [
  // Nobody is told, and no model was asked.
  "not_writer",
  "not_a_person",
  "edited_by_other",
  "gone",
  "repository_off",
  "session_hidden",
  // Told where it was written, and no model was asked.
  "not_linked",
  "no_agent_use",
  "unknown_agent",
  "which_agent",
  "session_stopped",
  "late",
  // Told why, once for each issue or pull request, by an earlier one.
  "told_before",
  "answered",
  "no_reply",
  "stopped",
  "failed",
] as const;
export type GitHubMentionOutcome = (typeof GITHUB_MENTION_OUTCOMES)[number];

/** Those that tell people why, said once on an issue or pull request. */
export type MentionReasonTold = Extract<
  GitHubMentionOutcome,
  "not_linked" | "no_agent_use"
>;

/** An issue or a pull request, by GitHub's own numbers. */
export type MentionItem = {
  workspaceId: string;
  githubRepositoryId: number;
  repositoryId: string;
  number: number;
};

/** Which text on it. */
export type MentionPlace = MentionItem & {
  source: GitHubWordsSource;
  /** 0 for an item's own text. */
  commentId: number;
};

export type GitHubMention = MentionPlace & {
  id: string;
  state: GitHubMentionState;
  authorId: number;
  authorLogin: string;
  agentId: string | null;
  sessionId: string | null;
  /** The turn that has it, or had it last. */
  turnSequence: number | null;
  /** The comment that told how that turn ended; null until it is told. */
  answerId: number | null;
  asksChange: boolean;
  /** How often working on it failed. */
  attempts: number;
  /** When its writer wrote it, or edited it last. */
  calledAt: Date;
  /** The pull request's head as it was written; null where not known. */
  headSha: string | null;
};

/**
 * When a text called the App, and on what. `base`: the branch the pull request
 * was to be merged into as the text was read; null where not known.
 */
export type MentionCall = {
  at: Date;
  headSha: string | null;
  base: string | null;
};

/** A turn in line for a mention, whose writer is to be asked of anew first. */
export type MentionTurnInLine = {
  mention: GitHubMention;
  sessionId: string;
  turnId: number;
  /** What the comment asked for has not begun. */
  first: boolean;
  /** As `willBegin` was told. */
  heard: string | null;
  queuedAt: Date;
};

/** A repository read for mentions, and from when each list is. */
export type MentionReading = {
  workspaceId: string;
  repositoryId: string;
  /** What was written before is nobody's call. */
  startedAt: Date;
  since: Record<GitHubWordsSource, Date>;
  /** GitHub's webhook tells of what is written, so a read finds the rest. */
  signalled: boolean;
};

/** An agent as a comment may name it. */
export type NamedAgent = {
  id: string;
  name: string;
  scope: AgentUsageScope;
};

export type LinkedWriter = {
  userId: string;
  linkedAccountId: string;
  linkedAccountRevision: number;
};

/** The session that has an issue or pull request as its work. */
export type MentionHolder = {
  sessionId: string;
  agentId: string;
  /** Its part there is not over: it works on it, or follows it. */
  hasPart: boolean;
  /** `busy`: a turn is to end first. `stopped`: a person has to act first. */
  stands: "open" | "busy" | "stopped" | "hidden" | "ended";
};

/**
 * A turn that goes on for an issue or pull request in a session whose part
 * there is over. `waitId`: of the wait that woke it, where one did.
 */
export type MentionTurnLeft = {
  sessionId: string;
  agentId: string;
  sequence: number;
  waitId: string | null;
};

/** What became of handing a mention to a session. */
export type MentionHanded =
  | { outcome: "queued"; sequence: number }
  | { outcome: "busy" | "stopped" | "hidden" | "ended" | "not_permitted" };

/** How a turn that goes on for a mention ended. */
export type MentionTurnEnd =
  | { outcome: "running" }
  /** What it waits for has not come yet. */
  | { outcome: "waits" }
  /** Nothing goes on for it. `answered`: the agent wrote an answer. */
  | { outcome: "over"; answered: boolean }
  | {
      outcome: "ended" | "stopped" | "failed" | "refused";
      sequence: number;
      key: number;
      /** The comment the agent answered with in it. */
      posted: number | null;
    };

/**
 * The comment a running turn is to answer. `key`: which of its answers, the
 * same for a turn cut off and run again. `posted`: the comment that is it.
 */
export type MentionAnswering = {
  mention: GitHubMention;
  key: number;
  posted: number | null;
};

/** Which work row a session a mention started gets. */
export type MentionRole = "holder" | "guest" | null;

export interface GitHubMentionStore {
  /**
   * Whether a call may become a turn: not before every control-host is known
   * to be of a release that runs one. Until then `due` gives only calls too
   * old to begin, and `hand` says `busy`.
   */
  begins(): Promise<boolean>;
  /**
   * The agents of each workspace a comment may reach: active, with GitHub on.
   * An emergency-stopped workspace has none.
   */
  callable(
    workspaceId?: string,
  ): Promise<{ workspaceId: string; agents: NamedAgent[] }[]>;
  /** The App of a connection registered in the console. */
  appOf(
    connectionId: string,
  ): Promise<{ workspaceId: string; slug: string } | null>;
  /**
   * The repositories read from now on. One that is not listed is let go, but
   * only where the list is `whole`: what is let go is read from anew later.
   */
  follow(
    repositories: readonly { workspaceId: string; repositoryId: string }[],
    whole: boolean,
  ): Promise<void>;
  /** Those whose read is due, taken for this pass alone. */
  readsDue(limit: number): Promise<MentionReading[]>;
  /** Without `found` the read failed, and what it read is read again. */
  readDone(
    at: { workspaceId: string; repositoryId: string },
    nextReadAt: Date,
    found?: { since: MentionReading["since"]; slug: string },
  ): Promise<void>;
  /** Has the repository read now. False when nothing reads it. */
  signalled(
    workspaceIds: readonly string[],
    githubRepositoryId: number,
  ): Promise<boolean>;
  /** The name the App is called by where mentions are read; else null. */
  calledAt(
    repositoryId: string,
  ): Promise<{ workspaceId: string; slug: string } | null>;
  /** False when the text was taken in before, whoever saw it first. */
  take(
    place: MentionPlace,
    author: GitHubAuthor,
    call: MentionCall,
  ): Promise<boolean>;
  /**
   * Those due, each held for this pass for a while. Of one issue or pull
   * request they come in the order they were written, whatever replica asks:
   * one waits while an earlier one is not decided on. Each is given once
   * before that, for `itsTurn`.
   */
  due(limit: number): Promise<GitHubMention[]>;
  /**
   * Notes what one not decided on asks for, and says whether it may be decided
   * on now: a stop that names an agent waits for no call for another one, nor
   * for any that waits for such a call itself.
   * `named`: the agent it names; `agentId`: the one it would go to now.
   */
  itsTurn(
    mention: GitHubMention,
    asks: { asksStop: boolean; named: string | null; agentId: string | null },
  ): Promise<boolean>;
  /**
   * Those written earlier on the same issue or pull request that wait for a
   * session or are worked on in one, but for a session kept out of sight.
   */
  before(mention: GitHubMention): Promise<GitHubMention[]>;
  /**
   * Those written earlier there that name the agent, and that nothing was
   * decided of: a stop that names it did not wait for them.
   */
  passedBy(mention: GitHubMention, agentId: string): Promise<GitHubMention[]>;
  /**
   * Whether an earlier one there, for `agentId` or with null for any agent,
   * was let go with no word since this one was written.
   */
  calledOff(mention: GitHubMention, agentId: string | null): Promise<boolean>;
  /**
   * A turn is about to be made for it, with the comments after it that
   * `heard` stands for, as its writer may write to the repository.
   */
  willBegin(id: string, heard: string): Promise<void>;
  /**
   * GitHub said just now that its writer may write to the repository, for
   * which a turn in line of `sessionId` was held.
   */
  writerSeen(id: string, sessionId: string): Promise<void>;
  /** The turns in line for a mention whose writer was last seen a while ago. */
  turnsDue(limit: number): Promise<MentionTurnInLine[]>;
  /**
   * Takes the turn out of line, and is done with its mention for `outcome`,
   * or has that decided on anew. False when the turn had started, or ended.
   */
  withdraw(
    turn: Pick<MentionTurnInLine, "mention" | "sessionId" | "turnId">,
    outcome: GitHubMentionOutcome | "again",
  ): Promise<boolean>;
  /** `failed` counts one more try that came to nothing. */
  again(id: string, at: Date, failed?: true): Promise<void>;
  /** Ends it, where it is still as it was read. */
  settle(
    mention: GitHubMention,
    outcome: GitHubMentionOutcome,
    told?: { agentId?: string | null; answerId?: number | null },
  ): Promise<void>;
  /** A turn's end was told, and what it waits for goes on. */
  told(
    mention: GitHubMention,
    turn: { sequence: number; answerId: number },
  ): Promise<void>;
  /** Whether people were told this on the issue or pull request before. */
  toldBefore(item: MentionItem, reason: MentionReasonTold): Promise<boolean>;
  linkedWriter(
    workspaceId: string,
    authorId: number,
  ): Promise<LinkedWriter | null>;
  mayUse(input: {
    workspaceId: string;
    agentId: string;
    userId: string;
  }): Promise<boolean>;
  /** Whether what one App of the workspace writes is written through Werft. */
  writtenThrough(workspaceId: string, app: GitHubViaApp): Promise<boolean>;
  /**
   * The agent a comment of the App's is from, by what it was written for;
   * null for one that names none.
   */
  agentOfAnswer(
    workspaceId: string,
    of: { mentionId: string } | { sessionId: string },
  ): Promise<string | null>;
  /** Who has the issue or pull request now, or had it last. */
  holder(item: MentionItem): Promise<MentionHolder | null>;
  /** The agents called to it beside the one that has it. */
  guests(item: MentionItem): Promise<MentionHolder[]>;
  /**
   * The turns not ended that an earlier comment there asked for or that what
   * was waited for there woke, of the sessions whose part there is over, but
   * for a session kept out of sight.
   */
  turnsLeft(mention: GitHubMention): Promise<MentionTurnLeft[]>;
  /** The agent called there last. */
  lastCalled(item: MentionItem): Promise<string | null>;
  /** Hands it to the session as a turn, where the session may take one now. */
  hand(
    mention: GitHubMention,
    input: { sessionId: string; message: string; asksChange: boolean },
  ): Promise<MentionHanded>;
  waits(
    mention: GitHubMention,
    input: { sessionId: string; agentId: string; asksChange: boolean },
    at: Date,
  ): Promise<void>;
  /**
   * The session the mention started before, found again after a crash. Not
   * `begun` when its first turn was taken out of line.
   */
  startedSession(
    mention: GitHubMention,
  ): Promise<{ sessionId: string; begun: boolean } | null>;
  /** The session has it, and with `role` the issue or pull request too. */
  started(
    mention: GitHubMention,
    input: {
      sessionId: string;
      agentId: string;
      asksChange: boolean;
      role: MentionRole;
      onPullRequest: boolean;
    },
  ): Promise<void>;
  turnEnd(mention: GitHubMention): Promise<MentionTurnEnd>;
  /** Whether a comment asked for the attempt's running turn, also once over. */
  asked(call: { sessionId: string; attemptId: string }): Promise<boolean>;
  /** Null where the attempt's running turn answers no comment, or none now. */
  answering(call: {
    sessionId: string;
    attemptId: string;
  }): Promise<MentionAnswering | null>;
  /** The agent's answer `key` is this comment. */
  posted(id: string, key: number, answerId: number): Promise<void>;
}
