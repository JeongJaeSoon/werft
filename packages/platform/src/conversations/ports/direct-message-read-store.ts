import type {
  ConversationId,
  ConversationRollout,
  ConversationTopicId,
  DmConversationMessage,
  DmHiddenTopic,
  DmMessage,
  DmTopicItem,
  ReadDmTopicResponse,
} from "@werft-ai/contracts";
import type { SourcePlace } from "../source-sets.ts";

/** Where a topic's Slack messages are read from. */
export interface DirectMessageTopicPlace {
  agentId: string;
  /** The topic's chat thread; null when it has none. */
  thread: SourcePlace | null;
  /**
   * The topic's own row is a DM conversation's: its thread is the app's
   * one-to-one DM with the person, which Slack placed there.
   */
  dm: boolean;
}

/**
 * A DM's topics and messages as Werft's rows hold them; never Slack's text.
 * Every read names the conversation it may read, and reads nothing outside it.
 * A cursor it did not mint throws InvalidCursorError.
 */
export interface DirectMessageReadStore {
  /** The person's DM conversation with the agent; null when there is none. Writes nothing. */
  dmConversation(input: {
    workspaceId: string;
    agentId: string;
    personUserId: string;
  }): Promise<ConversationId | null>;
  /** The conversation's topics, newest start first, then id. */
  topics(input: {
    workspaceId: string;
    conversationId: ConversationId;
    cursor: string | undefined;
    limit: number;
  }): Promise<{ items: DmTopicItem[]; nextCursor: string | null }>;
  /**
   * One topic of the conversation and the newest `limit` of its messages
   * before the cursor, oldest first, each with `not_started` null; null when
   * the topic is not the conversation's.
   */
  topic(input: {
    workspaceId: string;
    conversationId: ConversationId;
    topicId: ConversationTopicId;
    cursor: string | undefined;
    limit: number;
  }): Promise<
    | (DirectMessageTopicPlace & {
        topic: ReadDmTopicResponse["topic"];
        messages: DmMessage[];
        nextCursor: string | null;
      })
    | null
  >;
  /**
   * The newest `limit` messages of all the conversation's topics before the
   * cursor, oldest first, each with `not_started` null. `places` names the
   * topics they are in. A cursor is only a point in time, so one minted for
   * another conversation reads this one's messages before that point.
   */
  messages(input: {
    workspaceId: string;
    conversationId: ConversationId;
    cursor: string | undefined;
    limit: number;
  }): Promise<{
    places: Map<ConversationTopicId, DirectMessageTopicPlace>;
    messages: DmConversationMessage[];
    nextCursor: string | null;
    /** The conversation's topics an admin hid, on every page. */
    hiddenTopics: DmHiddenTopic[];
    /** A turn of the conversation waits or runs. */
    open: boolean;
  }>;
  /** The live agent's conversation rollout; null when there is none. */
  rollout(input: {
    workspaceId: string;
    agentId: string;
  }): Promise<ConversationRollout | null>;
}
