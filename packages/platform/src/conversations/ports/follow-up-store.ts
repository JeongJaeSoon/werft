import type {
  BindingListen,
  ConversationCallKey,
  ConversationId,
  ConversationKind,
  ConversationRuntimeId,
  ConversationTopicId,
  ConversationTurnId,
  ConversationTurnLeaseId,
  SessionId,
  SlackChannelSharing,
  SlackUserKind,
  UserId,
} from "@werft-ai/contracts";
import type {
  FollowUpChainHold,
  FollowUpEndReason,
  FollowUpHoldReason,
  FollowUpState,
} from "@werft-ai/contracts/follow-ups";
import type { Principal } from "../../access-control/index.ts";
import type { ConversationViewer } from "../../access-control/ports/conversation-access.ts";
import type { ConversationRuntimeTokenCaller } from "../../ports/conversation-turn-queue.ts";
import type { HeardChannel } from "../../surface/index.ts";
import type { ChannelMembership } from "../../surface/ports/channel-member-checkable.ts";
import type { FollowUpTry } from "../follow-up-rules.ts";

/** The person who asked first along a chain of woken turns. */
export type FollowUpAskedBy = { kind: "user" | "slack_user"; id: string };

/**
 * Whom a turn sets and cancels for. One they asked for before they linked
 * their account is theirs too, by the Slack account the turn heard.
 */
export type FollowUpTurnAsker = {
  askedBy: FollowUpAskedBy;
  turnId: ConversationTurnId;
};

/** Times are epoch ms on the database's clock. */
export type FollowUpRecord = {
  id: string;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  armedTurnId: ConversationTurnId;
  askedBy: FollowUpAskedBy;
  sourceTs: string;
  dueAt: number;
  /** Kept only while open: pending or held. */
  note: string | null;
  state: FollowUpState;
  endReason: FollowUpEndReason | null;
  endedByUserId: UserId | null;
  wokenTurnId: ConversationTurnId | null;
  createdAt: number;
  endedAt: number | null;
  /** When it was held; null unless it is held now. */
  heldAt: number | null;
};

export type FollowUpArmInput = {
  id: string;
  workspaceId: string;
  /** The turn that sets it: its thread is the follow-up's. */
  armedTurnId: ConversationTurnId;
  askedBy: FollowUpAskedBy;
  sourceTs: string;
  afterMinutes: number;
  note: string;
  /** Kept for a person from the start, for this reason, and never due; null to wake. */
  hold: FollowUpChainHold | null;
  /** The lease the setting turn's runtime asks under. */
  holder: {
    runtimeId: ConversationRuntimeId;
    leaseId: ConversationTurnLeaseId;
  } & ConversationRuntimeTokenCaller;
};

/** What a turn that sets a follow-up is, as the server keeps it. */
export type FollowUpArming = {
  /** Who asked first along the chain of the follow-up that woke it; null for a turn none woke. */
  wokenFor: FollowUpAskedBy | null;
  /**
   * The post the follow-up rests on: a person's mention the turn answers,
   * or for a woken turn the post its follow-up rested on. Null for neither.
   */
  sourceTs: string | null;
  /** Who the person who called it is to the workspace, as their call was judged; null when not kept. */
  authorKind: SlackUserKind | null;
};

export type FollowUpArm =
  | {
      outcome: "armed";
      followUp: FollowUpRecord;
      /** The note of the one it replaced in its thread, if one was open. */
      replacedNote: string | null;
    }
  | { outcome: "unknown_turn" }
  // The turn ended, or the lease is no longer the holder's.
  | { outcome: "not_holder" }
  // Slack deleted the post it rests on, or one the turn read.
  | { outcome: "source_deleted" }
  // The agent is not in the channel now.
  | { outcome: "unbound" }
  // No Date holds the asked time.
  | { outcome: "bad_time" }
  // A person cancelled the follow-up that woke the setting turn.
  | { outcome: "cancelled_by_person" }
  // The thread's open one was asked for by someone else, and is left as it is.
  | { outcome: "set_by_another" };

export type FollowUpCancelInput = {
  workspaceId: string;
  target:
    | { id: string }
    // The thread's own, when `asker` asked for it.
    | {
        agentId: string;
        topicId: ConversationTopicId;
        asker: FollowUpTurnAsker;
      };
  /** A person cancelling from a press with no Werft user names none. */
  by: { kind: "person"; userId: UserId | null } | { kind: "agent" };
};

export type FollowUpCancel = {
  followUp: FollowUpRecord;
  /**
   * What became of the turn it had woken: `none` when no try of it was in
   * its thread's line; `stopped`, one waiting there was ended unrun;
   * `already_started`, a runtime holds it, and it runs to its end.
   */
  turn: "none" | "stopped" | "already_started";
};

/** Why a follow-up could not wake. */
export type FollowUpDropReason = Exclude<
  FollowUpEndReason,
  "cancelled_by_person" | "cancelled_by_agent" | FollowUpHoldReason
>;

/** A reason no turn wakes that is read outside the store. */
export type FollowUpBlock = Extract<
  FollowUpDropReason,
  "agent_stopped" | "no_admin" | "budget_refused" | "provider_refused"
>;

/**
 * What a woken turn is written and queued from: a follow-up, or as one a
 * wait armed in a thread (its own id, and due now).
 */
export type WakingInThread = Pick<
  FollowUpRecord,
  | "id"
  | "workspaceId"
  | "agentId"
  | "conversationId"
  | "topicId"
  | "askedBy"
  | "dueAt"
>;

/** A pending follow-up whose time has come, and where its turn would go. */
export type DueFollowUp = DueInThread & { followUp: FollowUpRecord };

export type DueInThread = {
  followUp: WakingInThread;
  /** The turn carries on what a person asked for, up to the whole budget. */
  asked?: true;
  /** Null for a conversation that is no channel's. */
  channelId: string | null;
  /** The channel's live binding of the agent; null with none. */
  binding:
    | ({ installationId: string; private: boolean } & Pick<
        HeardChannel,
        "externalShared" | "sharingObservedAt"
      >)
    | null;
};

/** A follow-up's latest try in its thread's line, and its turn. */
export type FollowUpTryRead = FollowUpTry & { turnId: ConversationTurnId };

/** The woken turn's permit, as a conversation turn's is written. */
export type FollowUpTurnWrite = {
  turnId: ConversationTurnId;
  tokenHash: Uint8Array;
  releaseId: string | null;
  connectionId: string;
  path: string;
  model: string;
  maxTokens: number;
  maxRequestBytes: number;
  callKey: ConversationCallKey;
  ttlMs: number;
};

export type FollowUpWakeInput = {
  id: string;
  workspaceId: string;
  /**
   * The try this wake would be, one past the latest the caller read in the
   * thread's line. Where the line has come to it since, another pass queued
   * it, and this one judges nothing.
   */
  attempt: number;
  block: FollowUpBlock | null;
  /**
   * Whether the person who asked is in the channel now, when the caller
   * asked: a private channel's follow-up wakes on `member` alone.
   */
  asker: ChannelMembership | null;
  /** Whether another organization shares the channel now; null: not known. */
  sharing: SlackChannelSharing | null;
  /** Past the grace of its time: nothing runs late, and no wait goes on. */
  late: boolean;
  /** Judges and writes nothing. */
  dryRun: boolean;
  /** The turn to write when it wakes; null from a caller that writes none. */
  turn: FollowUpTurnWrite | null;
  /**
   * How long a turn written and not yet queued is its writer's: past it the
   * writer is gone, and the turn is taken over under the new permit.
   */
  claimMs: number;
};

/** Where the grey line of a follow-up goes: its thread. */
export type FollowUpLine = {
  installationId: string;
  channelId: string;
  threadTs: string;
};

export type FollowUpWake =
  // Not pending, not due, or another workspace's.
  | { outcome: "gone" }
  // `connection`: its provider refuses it now. `writer`: another pass has it.
  | {
      outcome: "wait";
      on: "arming_turn" | "sharing" | "asker" | "connection" | "writer";
    }
  // With `dryRun`, as it would be dropped. `line` with `server_down` alone.
  | {
      outcome: "dropped";
      reason: FollowUpDropReason;
      line: FollowUpLine | null;
    }
  // Its chain of woken turns waits for a person, or its thread's work was
  // stopped, which its thread hears nothing of: open still, and wakes no
  // turn. With `dryRun`, as it would be held.
  | { outcome: "held"; reason: FollowUpChainHold; line: FollowUpLine | null }
  | { outcome: "held"; reason: "work_stopped"; line: null }
  // Every condition held and nothing was to be written.
  | { outcome: "would_wake" }
  // The turn and its permit are written, or a turn its writer left unqueued
  // was taken over: `turnId` is the one to queue. `listen`: the channel's,
  // read with its binding as the turn was written.
  | {
      outcome: "issued";
      turnId: ConversationTurnId;
      expiresAt: Date;
      place: ConversationKind;
      listen: BindingListen;
    };

/** A follow-up as the console lists it, with where it is. */
export type FollowUpListed = FollowUpRecord & {
  thread: { teamId: string; channelId: string; ts: string } | null;
  /** The newest session of its thread; null when it has none. */
  sessionId: SessionId | null;
  /**
   * Open, while a person's stop or refusal holds the work of its thread: it
   * wakes no turn, and is told with their next words once it is due.
   */
  workStopped: boolean;
};

/**
 * One row of a list that holds more than one kind, newest first: `at`, the
 * time it was made, as text that sorts as the times do, and the cursor of the
 * page after it.
 */
export type PageRow<T> = { at: string; cursor: string; row: T };

/** Agents' follow-ups in the conversations the viewer may see. */
export type FollowUpsSeen = {
  workspaceId: string;
  agentIds: readonly string[];
  viewer: ConversationViewer;
  /** Only those this person asked for; anyone's when left out. */
  askedBy?: string | undefined;
  /** Only those whose thread's newest session this is; any when left out. */
  sessionId?: SessionId | undefined;
};

export type FollowUpPageInput = FollowUpsSeen & {
  /** `pending`: the open ones, pending and held. */
  state: "pending" | "ended" | null;
  cursor: string | undefined;
  limit: number;
};

export type FollowUpAudit = { principal: Principal; receiptId: string };

/**
 * The follow-ups an agent's turns set, one open per thread: pending, or held
 * for a person. A row ends once and keeps no note after. Whether the caller
 * may set or cancel one is judged before these are called.
 */
export interface FollowUpStore {
  /** The turn of `workspaceId` that would set a follow-up; null for none. */
  armingOf(input: {
    workspaceId: string;
    turnId: ConversationTurnId;
  }): Promise<FollowUpArming | null>;
  /**
   * Sets a follow-up in the thread of `armedTurnId`, read in `workspaceId`,
   * due `afterMinutes` from the database's now (raised to the earliest).
   * One open there already that the same person asked for is `replaced`: two
   * sets of theirs at once each succeed, one after the other. Another
   * person's is left as it is, and nothing is set. A turn woken by a follow-up a
   * person cancelled sets none: the person's cancel ends the chain. The
   * turn, its lease, the posts it rests on and the channel's binding are
   * read again in the write's transaction, and nothing is written when one
   * no longer stands.
   */
  armAtomic(input: FollowUpArmInput): Promise<FollowUpArm>;
  /**
   * Ends the open follow-up the target names as `cancelled`, once, and
   * its try waiting in the thread's line with it; null when none is open
   * there, as when it ended already.
   */
  cancelAtomic(input: FollowUpCancelInput): Promise<FollowUpCancel | null>;
  /** Whether one is open in the thread, whoever asked for it. */
  openIn(thread: {
    agentId: string;
    topicId: ConversationTopicId;
  }): Promise<boolean>;
  /**
   * Up to `limit` pending follow-ups whose time has come, the earliest
   * first, after `after` when a page before ended on it.
   */
  due(
    limit: number,
    after?: Pick<FollowUpRecord, "id" | "dueAt">,
  ): Promise<DueFollowUp[]>;
  /** The follow-up's latest try in its thread's line; null with none queued. */
  tryOf(id: string): Promise<FollowUpTryRead | null>;
  /**
   * Judges every condition a due follow-up wakes on, under its row's lock,
   * and writes what follows: the woken turn and its permit, or the
   * follow-up `dropped` or `held` with why. The turn is the agent's own, of root
   * none, holding what the arming turn read; it is not queued here.
   */
  wakeAtomic(input: FollowUpWakeInput): Promise<FollowUpWake>;
  /**
   * Ends a pending follow-up `woken` by the try that ran, once: false when
   * it is no longer pending.
   */
  wokenAtomic(input: {
    id: string;
    turnId: ConversationTurnId;
  }): Promise<boolean>;
  /**
   * `cancelAtomic` by id for a person in the console, with its receipt in
   * the same transaction: a try waiting in the thread's line is ended with
   * it, and one a runtime holds runs on, the follow-up cancelled all the
   * same. When it had ended already: the row as it is and no receipt. Null
   * when the workspace has no such follow-up.
   */
  cancelAudited(
    input: { workspaceId: string; id: string; userId: UserId | null },
    audit: FollowUpAudit,
  ): Promise<{ followUp: FollowUpListed; receiptId: string | null } | null>;
  /** One follow-up of the workspace; null for any other. */
  find(workspaceId: string, id: string): Promise<FollowUpListed | null>;
  /** The agents with a follow-up this person asked for. */
  agentIdsAskedBy(workspaceId: string, userId: string): Promise<string[]>;
  /** How many of them are open, pending and held, and how many ended. */
  counts(input: FollowUpsSeen): Promise<{ open: number; ended: number }>;
  /**
   * Newest first by when set, then id. A cursor the store did not mint
   * throws InvalidCursorError.
   */
  page(input: FollowUpPageInput): Promise<PageRow<FollowUpListed>[]>;
}
