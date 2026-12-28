import type {
  ConversationTopicId,
  ConversationTurnId,
  SlackUserKind,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type {
  DueInThread,
  FollowUpArmInput,
  FollowUpWake,
  FollowUpWakeInput,
} from "../../conversations/ports/follow-up-store.ts";
import type { LinkedSurfaceAccount } from "../../surface/ports/linked-surface-people.ts";
import type { PullRequestWaitKind, WaitBaseline } from "../wait-github-read.ts";

/** What a turn that waits is, as the server keeps it. */
export type ConversationWaitArming = {
  /** Who asked first for the wait that woke it; null for a turn none woke. */
  wokenFor: FollowUpArmInput["askedBy"] | null;
  /**
   * The post the wait rests on: the mention the turn answers, or the one the
   * wait that woke it rests on. Null for neither.
   */
  sourceTs: string | null;
  /** Who the person who called it is to the workspace; null when not kept. */
  authorKind: SlackUserKind | null;
};

export type ConversationWaitTarget =
  | {
      kind: PullRequestWaitKind;
      repositoryId: string;
      pullRequestNumber: number;
    }
  /** A person's reply in the thread the wait is armed in. */
  | { kind: "slack_reply" };

export type ConversationWaitArm =
  | { outcome: "armed"; expiresAt: Date }
  | {
      outcome: "refused";
      reason:
        | "tool_not_allowed"
        | "audience_unconfirmed"
        | "cancelled_by_person"
        | "past_end"
        | "task_follows_reviews";
    }
  // The turn ended, or the lease is no longer the holder's.
  | { outcome: "unknown_turn" | "not_holder" };

/** An open wait armed in a thread that something may be done with now. */
export type DueThreadWait = DueInThread & {
  waitId: WaitId;
  /** Null for a wait for a reply. */
  repositoryId: string | null;
  /** What the turn it wakes starts with. */
  text: string;
};

/** The first post by a person in the thread of a wait for a reply. */
export type ThreadReplySeen = {
  waitId: WaitId;
  workspaceId: WorkspaceId;
  /** The post's row in the Slack inbox. */
  replyId: string;
  author: LinkedSurfaceAccount;
};

/**
 * What a reply came to: `later`, it may still become a turn of its own;
 * `not_a_person`, a guest's or another organization's; `already_a_turn`, so
 * the wait ended with no turn more; `taken`, the wait wakes the agent for it;
 * `gone`, the wait went on without it.
 */
export type ThreadReplyTaken =
  | "later"
  | "not_a_person"
  | "already_a_turn"
  | "taken"
  | "gone";

/** What judging one did: `settled`, moved on with no turn to queue. */
export type ThreadWaitJudged =
  | Exclude<FollowUpWake, { outcome: "dropped" | "held" }>
  | { outcome: "settled"; as: "waiting" | "held" | "ended" };

/** The waits armed in threads, as the pass that wakes them has them. */
export interface ThreadWaitWakeStore {
  /**
   * The waits for a reply that have one, by whoever `author.kind` says; the
   * oldest first, after `after` when a page before ended on it. The database
   * alone is read.
   */
  replies(limit: number, after?: ThreadReplySeen): Promise<ThreadReplySeen[]>;
  /** Records the reply for its wait, by a person of the kind given. */
  takeReply(
    reply: ThreadReplySeen,
    author: SlackUserKind,
  ): Promise<ThreadReplyTaken>;
  /** Up to `limit` of them, the oldest first, after `after` when a page before ended on it. */
  due(limit: number, after?: DueThreadWait): Promise<DueThreadWait[]>;
  /**
   * Judges the wait under its locks and writes what follows, in one
   * transaction: the woken turn with its permit and the event delivered to
   * it, or the wait held, ended or back to waiting with what its thread is
   * told. `repositoryStands`: whether the agent may use its repository now.
   */
  judge(
    input: Omit<
      FollowUpWakeInput,
      "id" | "attempt" | "late" | "dryRun" | "claimMs"
    > & {
      waitId: WaitId;
      repositoryStands: boolean;
    },
  ): Promise<ThreadWaitJudged>;
}

/** Waits as the conversation turn that arms them has them. */
export interface ConversationWaitStore {
  /**
   * Whether the person who asked may have the agent go on for them now: a
   * member in good standing who may use the agent, and for a repository, one
   * its limits leave them in this channel.
   */
  askerReaches(input: {
    workspaceId: string;
    agentId: string;
    channelId: string;
    userId: string;
    repositoryId: string | null;
  }): Promise<boolean>;
  /** Null when the workspace has no such turn. */
  armingOf(input: {
    workspaceId: string;
    turnId: ConversationTurnId;
  }): Promise<ConversationWaitArming | null>;
  /**
   * Arms the wait in the turn's thread, which is told of it: one the thread
   * has for the same thing changes. Refused where the post it rests on was
   * deleted or the agent left the channel meanwhile.
   */
  arm(
    input: Pick<
      FollowUpArmInput,
      "workspaceId" | "armedTurnId" | "askedBy" | "sourceTs" | "holder" | "note"
    > & {
      id: WaitId;
      target: ConversationWaitTarget;
      /** Of a pull request. A reply is one posted after the arming. */
      baseline: WaitBaseline;
      againInMs: number;
      /** Not read of a turn a wait woke: the end date it has stays. */
      until: Date | null;
    },
  ): Promise<ConversationWaitArm>;
  /** Ends the thread's open wait for it, as the agent; how many there were. */
  cancel(input: {
    workspaceId: string;
    topicId: ConversationTopicId;
    target: ConversationWaitTarget;
  }): Promise<number>;
  /** Tells the person in the turn's DM, once, where a wait can be asked for. */
  tellNoWaitInDm(turnId: ConversationTurnId): Promise<void>;
}
