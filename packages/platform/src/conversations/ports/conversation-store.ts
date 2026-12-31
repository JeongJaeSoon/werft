import type {
  ConversationChannelState,
  ConversationId,
  ConversationRollout,
  ConversationTopicId,
} from "@werft-ai/contracts";

/**
 * What decides whether an agent's channel holds unmentioned messages in the
 * judgment buffer, besides the binding: the agent's switch and state, and
 * the channel's state as its conversation noted it (`active` with none).
 */
export type JudgmentBufferPlace = {
  rollout: ConversationRollout;
  agentActive: boolean;
  /** Which stop paused it: another value once it is on and paused again. */
  agentStop?: string;
  /** Not active because it was deleted. */
  agentDeleted?: boolean;
  channelState: ConversationChannelState;
  /** The agent's whole workspace is emergency-stopped. */
  workspaceStopped?: boolean;
  /** The switch is the `shadow` an older version kept a first day in. */
  shadowListening?: boolean;
  /** Its first day has not begun: it hears mentions alone until then. */
  awaitsInvite?: boolean;
};

/**
 * An unbound thread's replies are judged while the agent took part in it this
 * lately.
 */
export const ENGAGED_THREAD_WINDOW_MS = 14 * 24 * 60 * 60_000;

/** Reads `JudgmentBufferPlace` for the receive path. */
export interface JudgmentBufferStore {
  place(key: ChannelConversationKey): Promise<JudgmentBufferPlace>;
  /**
   * Whether the agent's engagement records hold a message of the thread
   * before the post `ts`, the last within `ENGAGED_THREAD_WINDOW_MS`.
   */
  engagedThread(
    key: ChannelConversationKey & { threadTs: string; ts: string },
  ): Promise<boolean>;
}

/** What names one main conversation of one agent. */
export type ConversationKey =
  | {
      kind: "channel";
      workspaceId: string;
      agentId: string;
      /** Slack team id. */
      teamId: string;
      channelId: string;
    }
  | {
      kind: "dm";
      workspaceId: string;
      agentId: string;
      /** A Werft user id, not a Slack one. */
      personUserId: string;
    }
  | {
      kind: "team";
      workspaceId: string;
      agentId: string;
      /** The team that manages the agent, or did when this was their talk. */
      managingTeamId: string;
    };

export type Conversation = ConversationKey & { id: ConversationId };

/** A chat thread: its team, its channel, and its root message's ts. */
export type ThreadAlias = {
  teamId: string;
  channelId: string;
  threadTs: string;
};

export type ConversationTopic = {
  id: ConversationTopicId;
  conversationId: ConversationId;
  /** Null for a web topic Slack has not placed yet. */
  thread: ThreadAlias | null;
};

/** An agent's channel conversation, by the channel Slack names. */
export type ChannelConversationKey = Extract<
  ConversationKey,
  { kind: "channel" }
>;

/**
 * Main conversations and their topics. Each find-or-create gives every caller
 * one row however many race for it.
 */
export interface ConversationStore {
  /** A channel conversation makes its channel context too. */
  findOrCreateConversation(key: ConversationKey): Promise<Conversation>;
  /**
   * The topic of a Slack thread in `conversationId`. Throws when the
   * conversation is missing, when a channel conversation is asked for a
   * thread of another channel, or when the thread is already another
   * conversation's topic.
   */
  findOrCreateThreadTopic(
    conversationId: ConversationId,
    thread: ThreadAlias,
  ): Promise<ConversationTopic>;
  /**
   * The conversation's own talk, where a message in no thread goes. `place`
   * is the Slack channel it was just seen in, which the talk then answers in.
   */
  findOrCreateFloorTopic(
    conversationId: ConversationId,
    place: Omit<ThreadAlias, "threadTs"> | null,
  ): Promise<ConversationTopicId>;
  /**
   * Notes Slack archiving, unarchiving or deleting the channel at `at`
   * (microseconds since the epoch) on its conversation, when the agent has
   * one there; none is made. An archive or unarchive older than the state
   * already noted changes nothing, nor does anything after `deleted`, which
   * is final. A null `at` cannot be ordered and applies. False when the row
   * did not change.
   */
  recordChannelState(
    key: ChannelConversationKey,
    state: Exclude<ConversationChannelState, "active"> | "unarchived",
    at: number | null,
  ): Promise<boolean>;
  /** The channel's new name from a rename at `at`, by the same rules. */
  recordChannelName(
    key: ChannelConversationKey,
    name: string,
    at: number | null,
  ): Promise<boolean>;
}
