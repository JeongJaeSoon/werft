import type {
  ChannelReadTool,
  ConversationDecision,
  ConversationId,
  ConversationReadTool,
  ConversationRuntimeId,
  ConversationTopicId,
  ConversationTurnDecision,
  ConversationTurnId,
  ConversationTurnLeaseId,
  RetiredConversationReadTool,
  SCHEDULED_WORK_TOOL,
  TALK_RECORD_TOOL,
} from "@werft-ai/contracts";
import type { CONVERSATION_WAIT_TOOL } from "@werft-ai/contracts/conversation-waits";
import type { FOLLOW_UP_TOOL } from "@werft-ai/contracts/follow-ups";
import type {
  ConversationRepositoryReadTool,
  RepositoryReadLocation,
  RepositoryReadOutcome,
} from "@werft-ai/contracts/repository-reads";
import type {
  EveryTurnToolName,
  STOP_WORK_TOOL,
} from "../../extensions/index.ts";
import type { GivingToolName } from "../../handoffs/index.ts";
import type { ConversationRuntimeTokenCaller } from "../../ports/conversation-turn-queue.ts";
import type { SessionViewer } from "../../sessions/ports/session-share-store.ts";
import type { SourceKey, SourcePlace } from "../index.ts";
import type { RoutineDraftSource } from "../routine-proposal-rules.ts";
import type { WrittenPost } from "../text-authors.ts";

/** Where a turn's conversation is, as its read tools see it. */
export type ConversationToolPlace =
  | {
      kind: "channel";
      teamId: string;
      channelId: string;
      /** Not known to be public: a kind no binding names is held private. */
      private: boolean;
    }
  | {
      kind: "dm";
      personUserId: string;
      /** The DM in Slack, once Slack has placed the topic there. */
      channel?: { teamId: string; channelId: string };
    }
  /** Read by whoever is inside the agent while that team manages it. */
  | { kind: "team"; managingTeamId: string };

/** The turn a read tool call is for, as the server holds it, never as asked. */
export type ConversationToolTurn = {
  turnId: ConversationTurnId;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  /** The turn's requester, the server's value (turn-requester kinds). */
  requester: { kind: string; id: string };
  installationId: string | null;
  place: ConversationToolPlace;
  /**
   * The topic's Slack thread; null for a web topic Slack has not placed, and
   * for a DM's own talk, which is in none.
   */
  thread: SourcePlace | null;
  /** A channel introduction's turn: it may introduce or stay quiet, no more. */
  introduction?: true;
  /**
   * The agent's own turn that something a Werft user asked for woke: it may
   * open a task, or hand to one, as that request going on.
   */
  woken?: true;
  /**
   * A look-around run's turn that reads one channel, from `since` on: it may
   * read that channel and report of it, no more.
   */
  channelReport?: { channelId: string; since: Date };
};

/** Where a turn is and whose it is, all that a channel read is judged by. */
export type ChannelReader = Pick<
  ConversationToolTurn,
  | "workspaceId"
  | "agentId"
  | "conversationId"
  | "requester"
  | "installationId"
  | "place"
>;

export type ConversationToolAdmission =
  | { outcome: "admitted"; turn: ConversationToolTurn }
  | { outcome: "unknown_turn" }
  // Another lease holds the turn, or it is not leased now.
  | { outcome: "not_holder" }
  | { outcome: "lease_expired" }
  // Counted all the same: the turn ends on the server's limit.
  | { outcome: "tool_call_limit" }
  | { outcome: "thread_read_limit" };

/**
 * The agent's live binding of a turn's channel, as Slack was last heard on
 * whether another organization shares it.
 */
export type ConversationChannelBinding = {
  /** The channel as Slack names it. */
  channelId: string;
  externalShared: boolean;
  /** When Slack last said so; null when it never did. */
  sharingObservedAt: Date | null;
};

/** An ended turn of the conversation, as read_turns lists it. */
export type ConversationTurnRecord = {
  turnId: ConversationTurnId;
  topicId: ConversationTopicId | null;
  endedAt: Date;
  decision: ConversationTurnDecision | null;
  reason: string | null;
  /** The agent's answer, read again where its pointer points; null for none. */
  answer: string | null;
  /** Slack took the answer: its thread shows it. */
  posted: boolean;
  /** What the turn came from, direct and inherited. */
  sources: SourceKey[];
};

/** A task of the conversation that has not ended. */
export type ConversationOpenTask = {
  sessionId: string;
  /** Its open thread in the turn's channel or DM; null for none there. */
  threadTs: string | null;
  /** Told of other channels: a guest does not see it. */
  closedToGuests: boolean;
};

/** The task of a turn's own thread. */
export type ConversationThreadTask = {
  sessionId: string;
  /**
   * Null when it has none, its title came from a deleted message, or it was
   * told of channels other than its own.
   */
  title: string | null;
  /** What the title was made from: a reader of it holds these too. */
  titleSources: SourceKey[];
  status: string;
  /** Ended, or on its way there: nothing is handed to it. */
  ended: boolean;
};

/** A topic's turn and every source it held, its tools' reads with them. */
export type ConversationTopicTurn = {
  turnId: ConversationTurnId;
  ended: boolean;
  sources: SourceKey[];
  /** More than the set holds: what the turn held is not known whole. */
  overflow: boolean;
  /** A tool of it read what only an internal channel's turn is given. */
  readInternal: boolean;
  /** It held the agent's notes of its DM, or what it held was not kept. */
  toldNotes: boolean;
  /** `find_work` told it of the agent's work. */
  toldWork: boolean;
};

/**
 * Whose words a turn answers, its requester aside: the writers of the posts in
 * its text, or whom it was woken for. `none`: no one's, as of an introduction
 * or a run, or its requester's alone. `members`: people of the workspace, each
 * of whom may use the agent now. `others`: one of them is not, or that could
 * not be told. The requester is asked about with them: one who may no longer
 * use the agent makes it `others` too.
 */
export type ConversationTurnAskers =
  | { kind: "none" }
  | { kind: "members"; userIds: readonly string[] }
  | { kind: "others" };

/**
 * The server's side of a conversation turn's read tools: the turn a call is
 * for, its counts, and what the tools read of the database.
 */
export interface ConversationReadToolStore {
  /** The turn as its tools are judged by, leased or not; null for none. */
  toolTurn(turnId: ConversationTurnId): Promise<ConversationToolTurn | null>;
  /** Whose words the turn answers, as they stand now. */
  askersOf(turn: ConversationToolTurn): Promise<ConversationTurnAskers>;
  /** Whether the turn's own thread holds a task, whoever sees it. */
  threadHoldsTask(turn: ConversationToolTurn): Promise<boolean>;
  /**
   * The turn, when `runtimeId` holds it under `leaseId` and the caller's
   * token (`holdsLease`), and the lease is not over; counts the call, and a
   * thread read, on the turn's permit.
   */
  admit(
    input: {
      turnId: ConversationTurnId;
      leaseId: ConversationTurnLeaseId;
      runtimeId: ConversationRuntimeId;
      /**
       * A read tool, a repository or channel read tool, a decision tool, the
       * follow-up tool, the wait tool, the scheduled work tool, one every turn
       * has, one that hands work on or the one that reads a DM's record: each
       * counts the same. Only the names of a read tool, the scheduled work tool
       * and the one that finds the agent's other work are kept as what the turn
       * read.
       */
      tool:
        | ConversationReadTool
        | RetiredConversationReadTool
        | ConversationRepositoryReadTool
        | ChannelReadTool
        | EveryTurnToolName
        | ConversationTurnDecision
        | typeof FOLLOW_UP_TOOL
        | typeof CONVERSATION_WAIT_TOOL
        | typeof SCHEDULED_WORK_TOOL
        | typeof STOP_WORK_TOOL
        | GivingToolName
        | typeof TALK_RECORD_TOOL;
      /**
       * A thread read of part of one post: no thread read is counted for it,
       * and it leaves the turn CONVERSATION_THREAD_PART_CALLS_LEFT calls.
       */
      part?: true;
      now: Date;
    } & ConversationRuntimeTokenCaller,
  ): Promise<ConversationToolAdmission>;
  /**
   * The binding of a channel turn's channel as it stands now, read for every
   * repository read. Null when the agent is not bound there: the binding is
   * not ready (it left, or the channel is gone), revoked, off or stopped,
   * the bot is not known to be in the channel, or the turn's install is not
   * verified now.
   */
  channelBinding(
    turn: ChannelReader,
  ): Promise<ConversationChannelBinding | null>;
  /**
   * Keeps a place a running turn read in a repository, before what was read
   * is handed on; `turn_ended` keeps none.
   */
  recordRepositoryRead(
    turnId: ConversationTurnId,
    place: RepositoryReadLocation,
  ): Promise<"recorded" | "turn_ended">;
  /**
   * Whether what the turn answers was asked at the top of its channel, not
   * inside a thread; of an answer to a question back, the request it goes on.
   */
  askedAtTop(turnId: ConversationTurnId): Promise<boolean>;
  /** Counts one repository read, every agent's alike, for the metrics. */
  tallyRepositoryRead(
    tool: ConversationRepositoryReadTool,
    outcome: RepositoryReadOutcome,
  ): Promise<void>;
  /**
   * Writes the turn's decision, once it was admitted and allowed: the first
   * one, while the turn runs. A message the turn read that was deleted voids it
   * (locked and checked just before the write).
   */
  recordDecision(
    input: {
      turnId: ConversationTurnId;
      /** Held still, under the caller's token, checked again as the decision is written. */
      leaseId: ConversationTurnLeaseId;
      runtimeId: ConversationRuntimeId;
      decision: ConversationDecision;
      /** A look-around draft's places, as the agent's own: kept, not the named ones. */
      sources?: RoutineDraftSource[] | undefined;
    } & ConversationRuntimeTokenCaller,
  ): Promise<
    | { outcome: "recorded"; state: "decided" | "voided_by_delete" }
    | { outcome: "turn_not_held" }
  >;
  /** Slack answered 429: the turn reads no thread again. */
  closeThreadReads(turnId: ConversationTurnId): Promise<void>;
  /** GitHub refused a repository read for its rate limit: none again. */
  closeRepositoryReads(turnId: ConversationTurnId): Promise<void>;
  /** Whether closeRepositoryReads was called for the turn. */
  repositoryReadsClosed(turnId: ConversationTurnId): Promise<boolean>;
  /**
   * Adds what a tool read to the turn's direct sources, with who wrote each
   * post it read in Slack; false when the turn is no longer running, and
   * keeps none. `written` is empty for what Werft kept already, whose
   * authors were kept with it. `cut`: it came from more than `keys`.
   * `answersOf` are the turns whose answers it read: what those, and whoever
   * wrote the posts, were told of a package update is told to this one too.
   */
  addDirectSources(
    turnId: ConversationTurnId,
    keys: readonly SourceKey[],
    written: readonly WrittenPost[],
    cut?: boolean,
    answersOf?: readonly ConversationTurnId[],
  ): Promise<boolean>;
  /**
   * Keeps that the turn is given these posts of the agent's, words these
   * sessions or turns wrote, or told of these routines, before it is: it has
   * heard what they have, and holds what they do of a package update. The
   * posts themselves are not kept. False when it is no longer running.
   */
  keepUpdatesTold(
    turnId: ConversationTurnId,
    from: {
      posts?: readonly PostPlace[];
      routineIds?: readonly string[];
      sessionIds?: readonly string[];
      turnIds?: readonly string[];
    },
  ): Promise<boolean>;
  /** Whether the turn's sources overflowed. */
  readTooMuch(turnId: ConversationTurnId): Promise<boolean>;
  /**
   * Keeps that a tool read what only an internal channel's turn is given,
   * before it is handed on; false when the turn is no longer running.
   */
  markInternalRead(turnId: ConversationTurnId): Promise<boolean>;
  /**
   * Keeps that a DM's turn read what may say the agent's notes of it again,
   * before it is handed on (`TalkTold.notes`).
   */
  markNotesRead(turnId: ConversationTurnId): Promise<void>;
  /**
   * The places among `places` no agent reads any more: Slack or an owner
   * deleted the post, or an owner hid the thread it is in.
   */
  withheldAmong(
    workspaceId: string,
    places: readonly PostPlace[],
  ): Promise<SourcePlace[]>;
  /**
   * The conversation's ended turns, newest first, or with `topicOnly` those of
   * the turn's own topic. A turn a deleted message went into, or whose sources
   * overflowed, is left out.
   */
  endedTurns(input: {
    turn: ConversationToolTurn;
    topicOnly: boolean;
    limit: number;
  }): Promise<ConversationTurnRecord[]>;
  /**
   * The conversation's tasks that have not ended, newest first, that `viewer`
   * sees; with no viewer, only those shared with the workspace or behind the
   * conversation's own private channel. A DM turn of the DM's own person also
   * lists their standalone sessions of the agent; a channel turn never does,
   * nor a session that left its thread, whoever the viewer is.
   */
  openTasks(input: {
    turn: ConversationToolTurn;
    /** This one alone, if it is among them. */
    sessionId?: string;
    viewer: SessionViewer | null;
    /** Those who each see it too; absent, none is asked about. */
    askers?: readonly SessionViewer[];
    limit: number;
  }): Promise<ConversationOpenTask[]>;
  /**
   * How the session, begun in the turn's conversation, stands to the turn.
   * Null unless it began there and `viewer` sees it as openTasks judges it,
   * ended or not.
   */
  beganHere(input: {
    turn: ConversationToolTurn;
    sessionId: string;
    viewer: SessionViewer | null;
    askers?: readonly SessionViewer[];
  }): Promise<{
    /** The turn's own thread began it, or is where it is worked on. */
    sameThread: boolean;
    ended: boolean;
  } | null>;
  /** Those of them that are of the turn's own thread and go on. */
  goesOnHere(input: {
    turn: ConversationToolTurn;
    viewer: SessionViewer | null;
    askers?: readonly SessionViewer[];
  }): Promise<{ id: string; startedAt: Date }[]>;
  /**
   * Whether the turn's message is the next one of the same person in the
   * thread after they were asked whether to stop that session.
   */
  askedToStop(turn: ConversationToolTurn, sessionId: string): Promise<boolean>;
  /** Keeps that the turn asks it. False, and nothing kept, once it ended. */
  keepStopAsked(
    turnId: ConversationTurnId,
    sessionId: string,
  ): Promise<boolean>;
  /**
   * The task of the turn's own topic thread, ended or not, that `viewer`
   * sees as openTasks judges it: the session of the thread's link of the
   * turn's install, agent and workspace, the open link first, else the
   * newest. Null when the thread has none, that link is revoked, its session
   * left the thread, or the viewer does not see it.
   */
  threadTask(input: {
    turn: ConversationToolTurn;
    viewer: SessionViewer | null;
    /** As openTasks has them. */
    askers?: readonly SessionViewer[];
  }): Promise<ConversationThreadTask | null>;
  /**
   * The tasks of the turn's conversation and thread that one of `people` does
   * not see, as openTasks has them see it; with none, those not shared as it
   * says. Of the conversation's, only those that have not ended or changed
   * since `since`.
   */
  unseenTasks(input: {
    turn: ConversationToolTurn;
    people: readonly SessionViewer[];
    since: Date;
  }): Promise<{ sessionId: string; createdAt: Date }[]>;
  /**
   * The topic's newest turn but `turnId`: the one its live session last
   * ran, whichever API process served that turn's tools.
   */
  previousTurn(input: {
    workspaceId: string;
    topicId: ConversationTopicId;
    turnId: ConversationTurnId;
  }): Promise<ConversationTopicTurn | null>;
  /**
   * The read tools an earlier try of the turn's input used, by name, in the
   * order it first used them: those of the latest earlier try that used any,
   * however that try ended. Empty for a first try, and when none read.
   */
  earlierReads(turnId: ConversationTurnId): Promise<string[]>;
}

/** One message of a thread, its author judged where it may be heard. */
/** Where a post is, with the thread it is in when that is known. */
export type PostPlace = SourcePlace & { threadTs?: string | undefined };

export type ConversationThreadMessage = {
  ts: string;
  /** Its thread's ts, where Slack said it. */
  threadTs?: string | undefined;
  author:
    | { kind: "person"; slackUserId: string }
    /** Its Slack bot id and its own user, as far as Slack gave them. */
    | {
        kind: "bot";
        botId: string | null;
        slackUserId?: string | undefined;
      };
  text: string;
};

export type ConversationThreadRead =
  | {
      outcome: "read";
      messages: ConversationThreadMessage[];
      /** Left out: a guest's, a stranger's, or one whose author was not confirmed. */
      withheld: number;
      /** Set when the range goes on past this page: pass it as `cursor`. */
      next?: string;
    }
  | { outcome: "external_shared" }
  | {
      outcome: "rate_limited";
      /** What the chat asked to wait; absent when it named no wait. */
      retryAfterMs?: number;
    }
  /** `noAccess`: the agent's app can no longer read the channel. */
  | { outcome: "unavailable"; noAccess?: true };

/** Reads one Slack thread with the agent's bot token. */
export interface ConversationThreadReader {
  read(input: {
    workspaceId: string;
    agentId: string;
    thread: SourcePlace;
    limit: number;
    /** Only the posts from this ts on; the thread's first post comes too. */
    oldest?: string;
    /** Only the posts up to this ts, itself included. */
    latest?: string;
    /** A read's `next`, with the same range: the page after it. */
    cursor?: string;
    /**
     * Werft's own rows hold the thread to be the app's one-to-one DM with a
     * person, which no other organization shares: whether one does is not
     * asked of the chat. Absent, it is asked.
     */
    dm?: boolean;
    /**
     * A later page of one request whose first page asked the channel's
     * sharing a moment ago: not asked again. A read on its own asks it.
     */
    continued?: true;
  }): Promise<ConversationThreadRead>;
}
