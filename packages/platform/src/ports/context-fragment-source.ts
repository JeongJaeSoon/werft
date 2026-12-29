import type {
  ChannelSummaryLineId,
  ConversationId,
  ConversationInputId,
  ConversationTopicId,
  ConversationTurnId,
  EngagementKind,
  ScopeKey,
  TaskProposalId,
} from "@werft-ai/contracts";
import type {
  ConversationTaskDraft,
  SourceKey,
} from "../conversations/index.ts";
import type { ConversationKey } from "../conversations/ports/conversation-store.ts";
import type {
  AnswerHeld,
  TalkMessage,
  TalkStretch,
  TalkThread,
} from "../conversations/ports/talk-fold-store.ts";
import type { HeardChannel } from "../surface/index.ts";

/**
 * A piece of context, tagged with the scope it was read under (taken from
 * the row it came from, not from the conversation that asked) and the
 * inputs it came from. Never a Slack message's text but a buffered one's.
 */
export type ContextFragment = { scope: ScopeKey; sources: SourceKey[] } & (
  | {
      kind: "channel_summary_line";
      lineId: ChannelSummaryLineId;
      /** Each source's `at` as read, in `sources` order. */
      sourceAt: Date[];
      text: string;
      writtenByAgentId: string;
      writtenAt: Date;
    }
  | {
      kind: "engagement";
      engagementKind: EngagementKind;
      /** What the agent took part through: a session, or a conversation turn. */
      target:
        | { kind: "session"; sessionId: string }
        | { kind: "conversation_turn"; turnId: ConversationTurnId };
      at: Date;
    }
  | {
      /** An answer the agent gave earlier in the topic, by a conversation turn. */
      kind: "conversation_turn";
      turnId: ConversationTurnId;
      answer: string;
      /** Slack took it: the topic's thread shows it. */
      posted: boolean;
      held: AnswerHeld;
      endedAt: Date;
    }
  | {
      /** The agent's proposal open in the topic: what its [Start] starts. */
      kind: "open_proposal";
      proposalId: TaskProposalId;
      /** Null where its instructions are not told: only that one is open. */
      draft: ConversationTaskDraft | null;
      openedAt: Date;
    }
  | {
      kind: "buffered_message";
      inputId: ConversationInputId;
      body: string;
      /** When the body was last edited; unset or null, never. */
      editedAt?: Date | null;
      poster: { kind: string; id: string };
      receivedAt: Date;
    }
  | {
      /** A stretch of the talk's own summary, gone once a message of it is deleted. */
      kind: "talk_summary";
      stretch: TalkStretch;
    }
  | {
      /** A thread of the talk's conversation, and how its work stands. */
      kind: "talk_thread";
      thread: TalkThread;
    }
  | {
      /** A message of the talk in no stretch yet, with its answer. */
      kind: "talk_message";
      message: TalkMessage;
    }
);

/** What a source read for one conversation. */
export type ContextRead = {
  fragments: ContextFragment[];
  /** Left out: their text could not be read again where it points (deleted, no access). */
  unreadable: number;
  /** The version of the channel summary the lines were read at; unset: none. */
  summaryVersion?: number;
};

/**
 * Reads the fragments of one main conversation: its channel's summary
 * lines, the agent's engagement records and its buffered messages, and, for
 * a topic, the answers of that topic's earlier turns and the agent's proposal
 * open there; a message's text and
 * an answer read again from where they point. Of a DM's own talk, instead of
 * its engagements and answers: its summary, its newest messages in none of
 * it, those of Slack without their text, and its threads; with `turnId`, only
 * messages before the one that turn answers. None whose source Slack
 * deleted; none when the agent has no such conversation. Only the context
 * assembler reads through it (G1, checked in tests/architecture.test.ts).
 */
export interface ContextFragmentSource {
  read(
    conversation: ConversationKey,
    options?: { topicId?: ConversationTopicId; turnId?: ConversationTurnId },
  ): Promise<ContextRead>;
  /** The key of the agent's conversation, null when it has none of that id. */
  conversationOf(ref: {
    workspaceId: string;
    agentId: string;
    conversationId: ConversationId;
  }): Promise<ConversationKey | null>;
  /**
   * What the agent's live binding of the channel last heard of who shares
   * it; null when the agent is not bound there now.
   */
  channelHeard(
    channel: Extract<ConversationKey, { kind: "channel" }>,
  ): Promise<Pick<HeardChannel, "externalShared" | "sharingObservedAt"> | null>;
  /**
   * When something the agent said in the conversation was last deleted: its
   * records by an admin, or in Slack an answer or a proposal's card of its, in
   * the topic's channel. Null when never, or no such conversation.
   */
  recordsDeletedAt(ref: {
    workspaceId: string;
    agentId: string;
    conversationId: ConversationId;
    topicId: ConversationTopicId;
  }): Promise<Date | null>;
  /**
   * Whether Slack deleted any of these sources, asked for what a live session
   * holds.
   */
  anyDeleted(
    workspaceId: string,
    sources: readonly SourceKey[],
  ): Promise<boolean>;
}
