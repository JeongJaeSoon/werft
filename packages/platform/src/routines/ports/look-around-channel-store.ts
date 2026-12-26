import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnDecision,
  ConversationTurnId,
  ConversationTurnState,
  LookAroundChannelSkip,
} from "@werft-ai/contracts";
import type { FollowUpTurnWrite } from "../../conversations/ports/follow-up-store.ts";
import type { WatchedChannelSource } from "../look-around-channels.ts";

/**
 * Where a look-around run's reading of one channel stands: `queued` for its
 * turn, `turn_queued` once that is written, then `read`, or `skipped` with
 * why. A run opens its session once every channel is one of the last two.
 */
export const LOOK_AROUND_CHANNEL_STATES = [
  "queued",
  "turn_queued",
  "read",
  "skipped",
] as const;
export type LookAroundChannelState =
  (typeof LOOK_AROUND_CHANNEL_STATES)[number];

/** What may be worth a task, in the turn's own words, and the posts it rests on. */
export type ChannelFinding = { text: string; posts: string[] };

/** A channel of one run, as its row stood when read. Times are epoch ms. */
export type LookAroundChannel = {
  runId: string;
  sourceId: string;
  channelId: string;
  /** As Slack named it when it was read; null before that. */
  name: string | null;
  state: LookAroundChannelState;
  reason: LookAroundChannelSkip | null;
  /** How many turns were written for it. */
  attempt: number;
  turnId: ConversationTurnId | null;
  /** How many posts were read. */
  posts: number;
  /** Empty until it is read, and again once the run's session has them. */
  findings: ChannelFinding[];
  createdAt: number;
  /** When its state last changed. */
  changedAt: number;
};

/** The channels of look-around runs, each step held to the row as it was read. */
export interface LookAroundChannelStore {
  /**
   * The run's channels in the order of `watched`, each written once. A
   * finding that rests on a post deleted since, or hidden, is left out.
   */
  channels(
    run: { id: string; workspaceId: string; teamId: string },
    watched: readonly WatchedChannelSource[],
  ): Promise<LookAroundChannel[]>;
  /**
   * Writes the channel's turn `running` in a topic of its own with its
   * permit, the agent its requester, and moves the row to `turn_queued` at
   * the next try, together or not at all. `moved`: the row is not as read, or
   * the agent is stopped.
   */
  wakeAtomic(input: {
    channel: LookAroundChannel;
    workspaceId: string;
    agentId: string;
    installationId: string;
    /** The conversation of the routine's own channel, where the turn runs. */
    conversationId: ConversationId;
    turn: FollowUpTurnWrite;
  }): Promise<
    | { outcome: "issued"; expiresAt: Date; topicId: ConversationTopicId }
    | { outcome: "moved" }
  >;
  /**
   * How its turn stands, and what it read of a channel and may still use;
   * null for a turn not found.
   */
  turnOf(turnId: ConversationTurnId): Promise<{
    state: ConversationTurnState;
    decision: ConversationTurnDecision | null;
    read: { name: string | null; posts: number } | null;
  } | null>;
  /** Back to `queued` for its next try. */
  requeue(channel: LookAroundChannel): Promise<void>;
  /** Read, or skipped with why, and then none of its findings kept. */
  finish(
    channel: LookAroundChannel,
    to:
      | { state: "read"; name: string | null; posts: number }
      | { state: "skipped"; reason: LookAroundChannelSkip },
  ): Promise<void>;
}
