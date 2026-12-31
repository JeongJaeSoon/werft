import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  LookAroundUnpostedReason,
  LookAroundWithdrawnReason,
  ReadConversationTurnResponse,
  SessionId,
  TaskProposalId,
  TaskProposalStartResult,
  TaskProposalState,
  UserId,
} from "@werft-ai/contracts";
import type { RepositoryReadLocation } from "@werft-ai/contracts/repository-reads";
import type { OwnedName } from "../../access-control/index.ts";
import type { ConversationViewer } from "../../access-control/ports/conversation-access.ts";
import type { DecisionEntry } from "../../access-control/ports/decision-log.ts";
import type { ConversationTaskDraft } from "../conversation-tasks.ts";
import type { StoredSourceSet } from "../source-sets.ts";
import type {
  OpenTaskWork,
  RecordedTaskProposal,
  TaskProposalSkip,
} from "../task-proposal-rules.ts";

/**
 * Tasks an agent proposed in a Slack thread on its own, one row each, moved
 * out of `open`: to `started` by the person who starts it, `expired` once its
 * time is up, `withdrawn` once its source message is deleted. A started one
 * whose task was refused goes back to `open`. Times are the database's clock.
 */
export interface TaskProposalStore {
  /**
   * Opens a proposal of an agent's own turn, with its sources as Slack refs
   * (the message it is made from and the turn's sources, never text), and
   * engages that message as `proactive` pointing at the turn, together or
   * not at all. Under the thread's lock it reads the thread's proposals and
   * open work and asks `skip`; anything but null opens nothing.
   */
  openAtomic(input: TaskProposalOpenInput): Promise<TaskProposalOpen>;
  /**
   * Moves an open proposal before its expiry to `started`, `starter` its
   * requester, once: a second press, at once or later, gets `already_started`
   * and opens nothing. Whether `starter` may be a requester at all is judged
   * before this is called.
   */
  startAtomic(input: {
    proposalId: TaskProposalId;
    agentId: string;
    starter: UserId;
    /** The reply it is started with, in its thread; none for a press. */
    replyTs?: string;
  }): Promise<TaskProposalStart>;
  /**
   * Moves up to `limit` open proposals at or past their expiry to `expired`,
   * the earliest expiry first, and says which, in that order.
   */
  expireDue(input: {
    limit: number;
    /** Lists what it would expire, and writes nothing. */
    dryRun: boolean;
  }): Promise<{
    expired: ClosedTaskProposal[];
  }>;
  /**
   * Moves the open proposals that have the deleted message among their
   * sources to `withdrawn`, and says which.
   */
  withdrawOfSource(input: {
    workspaceId: string;
    teamId: string;
    channelId: string;
    ts: string;
  }): Promise<{ withdrawn: ClosedTaskProposal[] }>;
  /**
   * Withdraws the agent's look-around proposal for its target, if it is
   * still open; whether it did.
   */
  withdrawForTarget(input: {
    proposalId: TaskProposalId;
    agentId: string;
    reason: LookAroundWithdrawnReason;
  }): Promise<boolean>;
  /**
   * What a press on the proposal's [Start] reads of it, its thread and its
   * turn, in whatever state it is; null when the agent has no such proposal.
   */
  startable(input: {
    proposalId: TaskProposalId;
    agentId: string;
  }): Promise<StartableTaskProposal | null>;
  /**
   * Notes a press of an open look-around proposal's [Start]: however the
   * press ends, the proposal does not count as ignored.
   */
  notePress(input: {
    proposalId: TaskProposalId;
    agentId: string;
  }): Promise<void>;
  /** Whether the agent has no such proposal, as after a delete of its records. */
  gone(input: {
    proposalId: TaskProposalId;
    agentId: string;
  }): Promise<boolean>;
  /**
   * Moves an open proposal to `expired` on a press of its [Start] where the
   * channel listens to nothing; true when this press moved it.
   */
  expireOnPress(input: {
    proposalId: TaskProposalId;
    agentId: string;
  }): Promise<boolean>;
  /**
   * Moves a proposal `starter` started, with no session, back to `open`, and
   * keeps `denial` on the audit log in the same write; true when this call
   * moved it.
   */
  reopen(input: {
    proposalId: TaskProposalId;
    agentId: string;
    starter: UserId;
    denial: DecisionEntry;
  }): Promise<boolean>;
  /**
   * Writes the session a started proposal opened, once: true when this call
   * wrote it, false when the proposal is not started or holds one already.
   */
  recordSession(input: {
    proposalId: TaskProposalId;
    agentId: string;
    sessionId: SessionId;
  }): Promise<boolean>;
  /**
   * Takes the turn to put up the post a look-around proposal's task works
   * under: false when another press holds it, a post is kept already, or
   * `starter` has not started it. A turn never given back ends by itself.
   */
  claimStartPost(input: {
    proposalId: TaskProposalId;
    agentId: string;
    starter: UserId;
  }): Promise<boolean>;
  /**
   * Gives the turn back and keeps the post it put up, once: the post kept,
   * whichever press put one up first; null when there is none (`ts` null:
   * Slack took none) or `starter` has not started it.
   */
  recordStartPost(input: {
    proposalId: TaskProposalId;
    agentId: string;
    starter: UserId;
    ts: string | null;
  }): Promise<string | null>;
  /**
   * Takes the proposal off `userId`'s own list, once however often asked:
   * false, writing nothing, when it is not one `openPage` would give them
   * apart from their own skip.
   */
  skip(input: {
    workspaceId: string;
    userId: string;
    viewer: ConversationViewer;
    proposalId: TaskProposalId;
  }): Promise<boolean>;
  /**
   * The agents `openPage` could give `userId` a proposal of, to decide the
   * viewer it is asked with.
   */
  openAgentIds(input: {
    workspaceId: string;
    userId: string;
    unposted?: boolean;
  }): Promise<string[]>;
  /**
   * The workspace's proposals open and not yet past their expiry, of the
   * agents `userId` is inside and the conversations the viewer may see, not
   * skipped by them, the oldest opened first; a look-around one only once its
   * card is in Slack. `cursor` is a page's `nextCursor`; `agentId` and
   * `routineId` keep theirs alone. `unposted` gives in their place the
   * look-around ones that never went up in Slack, none of them to be started,
   * until their time is up or a later run proposed the same thing.
   */
  openPage(input: {
    workspaceId: string;
    userId: string;
    viewer: ConversationViewer;
    unposted?: boolean;
    agentId?: string;
    routineId?: string;
    cursor?: string;
    limit: number;
  }): Promise<{ items: OpenTaskProposal[]; nextCursor: string | null }>;
}

/** An open proposal as a list across agents reads it. */
export type OpenTaskProposal = {
  proposalId: TaskProposalId;
  agentId: string;
  agentName: string;
  /** Its look-around routine, not deleted, and its run; null for a thread's. */
  routine: (OwnedName & { id: string; runId: string | null }) | null;
  /** Its thread's conversation; a look-around's is its channel's. */
  conversationId: ConversationId;
  openedAt: Date;
  expiresAt: Date;
  draft: ConversationTaskDraft;
  /** The proposing turn's answer and its one-line reason. */
  words: string | null;
  reason: string | null;
  /** The Slack channels its look-around run read. */
  lookedAt: { id: string; name: string | null }[];
  /** Why it never went up in Slack; null for one that is open. */
  unpostedReason: LookAroundUnpostedReason | null;
  repositoryReads: NonNullable<
    ReadConversationTurnResponse["repository_reads"]
  >;
  thread: { teamId: string; channelId: string; threadTs: string } | null;
};

/** A proposal as a press of its [Start] finds it. */
export type StartableTaskProposal = Omit<
  StartedTaskProposal,
  "conversationId"
> & {
  /** The channel's conversation its task opens in; a look-around's too. */
  conversationId: ConversationId;
  /**
   * A look-around run's proposal: its card's post, the post its task works
   * under once a press on a card in a run's list put one up, whether its
   * time is up, what it was withdrawn for, and whether its run watched a
   * channel other than its routine's or is purged. Null for a conversation's.
   */
  lookAround: {
    cardTs: string;
    startPostTs: string | null;
    pastExpiry: boolean;
    withdrawnReason: LookAroundWithdrawnReason | null;
    /** No guest may start it, nor see the task it opens. */
    closedToGuests: boolean;
    /** Its run's records were cleaned up, what it was made from with them. */
    runPurged: boolean;
    /**
     * The channels its run read, or was told of a package update from, by id;
     * null when those are not all known.
     */
    channels: readonly string[] | null;
    /** What the turns that read its run's channels read; null for nothing. */
    read: StoredSourceSet | null;
  } | null;
  agentId: string;
  /** What its card told the thread, which its task is named from. */
  offered: string;
  state: TaskProposalState;
  /** Set once started; the session stays null until it is opened. */
  startedByUserId: string | null;
  startedSessionId: string | null;
  /** The reply it was started with, in its thread; null for a press's. */
  startReplyTs: string | null;
  /**
   * The session another proposal of its turn, one of the tasks a channel
   * introduction offers, was started in; null while none was. A task started
   * after it is added to that session rather than opened in a session of its
   * own, as the thread holds only one.
   */
  siblingSessionId: string | null;
  /** The message it is made from, in the topic's thread. */
  sourceTs: string;
  /** Its turn's sources, which its task's first turn carries on. */
  sources: StoredSourceSet | null;
  sourcesOverflow: boolean;
  /** The repository places its turn read, the first read first; never text. */
  repositoryReads: RepositoryReadLocation[];
  /** Its turn's release, or the agent's active one; null for neither. */
  releaseId: string | null;
  thread: {
    installationId: string;
    /** The channel's ready binding; null when there is none. */
    surfaceBindingId: string | null;
    teamId: string;
    channelId: string;
    threadTs: string;
  };
  /** A private channel's task is its members'. */
  shareScope: "private_channel" | null;
};

export type TaskProposalOpenInput = {
  proposalId: TaskProposalId;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  /** The agent's own turn that proposes it: one proposal a turn. */
  turnId: ConversationTurnId;
  /** The message it is made from, in the topic's thread. */
  sourceTs: string;
  draft: ConversationTaskDraft;
  /** How long it stays open; its expiry is its open time plus this. */
  openForMs: number;
  /** `now` is the database's clock in epoch ms, as the rule reads it. */
  skip(thread: {
    now: number;
    proposals: readonly RecordedTaskProposal[];
    openWork: readonly OpenTaskWork[];
  }): TaskProposalSkip | null;
};

export type TaskProposalOpen =
  | { outcome: "opened"; openedAt: Date; expiresAt: Date }
  | { outcome: "skipped"; reason: TaskProposalSkip }
  // The turn has its proposal already.
  | { outcome: "duplicate" }
  // The turn is not the agent's in that topic, or the topic no Slack thread.
  | { outcome: "unknown_turn" };

export type TaskProposalStart =
  | ({ outcome: "started" } & StartedTaskProposal)
  | {
      outcome: Exclude<TaskProposalStartResult, "started" | "refused">;
    };

/** What a started proposal hands its task. */
export type StartedTaskProposal = {
  proposalId: TaskProposalId;
  workspaceId: string;
  // Null for a look-around proposal, which no conversation turn made.
  conversationId: ConversationId | null;
  topicId: ConversationTopicId | null;
  turnId: ConversationTurnId | null;
  draft: ConversationTaskDraft;
};

/** A proposal moved out of `open` with no task, for its message to be set. */
export type ClosedTaskProposal = {
  proposalId: TaskProposalId;
  workspaceId: string;
  agentId: string;
  /** A conversation's proposal's topic and turn; null for a look-around's. */
  topicId: ConversationTopicId | null;
  turnId: ConversationTurnId | null;
  /** The look-around run that proposed it; null for a conversation's. */
  routineRunId: string | null;
};
