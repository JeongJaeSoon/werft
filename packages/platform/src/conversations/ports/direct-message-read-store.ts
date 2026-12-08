import type {
  ConversationId,
  ConversationRollout,
  ConversationTopicId,
  DmMessage,
  DmTopicItem,
  ReadDmTopicResponse,
} from "@werft-ai/contracts";
import type { SourcePlace } from "../source-sets.ts";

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
  }): Promise<{
    agentId: string;
    /** The topic's chat thread, which its Slack messages are read from. */
    thread: SourcePlace | null;
    /**
     * The topic's own row is a DM conversation's: its thread is the app's
     * one-to-one DM with the person, which Slack placed there.
     */
    dm: boolean;
    topic: ReadDmTopicResponse["topic"];
    messages: DmMessage[];
    nextCursor: string | null;
  } | null>;
  /** The live agent's conversation rollout; null when there is none. */
  rollout(input: {
    workspaceId: string;
    agentId: string;
  }): Promise<ConversationRollout | null>;
}
