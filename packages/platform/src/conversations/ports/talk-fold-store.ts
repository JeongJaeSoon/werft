import type {
  ConversationId,
  ConversationInputId,
  ConversationTopicId,
  TopicSummaryId,
} from "@werft-ai/contracts";
import type { SourceKey, SourcePlace } from "../source-sets.ts";

/** One message of a talk and what the agent answered it. */
export type TalkMessage = {
  id: ConversationInputId;
  at: Date;
  /** What the person wrote; null when it was not kept or could not be read. */
  said: string | null;
  /** Its post in Slack; null for one Slack does not hold. */
  post: SourcePlace | null;
  /** The Slack thread that post is in; null at the DM's top. */
  threadTs: string | null;
  /** Written on the web, so its text is kept here. */
  web: boolean;
  /** The threads it went to. */
  threads: ConversationTopicId[];
  answer: {
    text: string;
    sources: SourceKey[];
    posts: SourcePlace[];
    /** Made, in part or whole, from what another channel says. */
    elsewhere: boolean;
  } | null;
};

/** A thread of a talk's conversation, as the agent is told of it. */
export type TalkThread = {
  topicId: ConversationTopicId;
  title: string | null;
  status: string;
  /** The start of what its work last came to. */
  result: string | null;
  at: Date;
  /** What both came from. */
  sources: SourceKey[];
  /** What the title alone tells of, once the result is left out. */
  titleSources: SourceKey[];
};

/** A stretch of a talk in the agent's own words. */
export type TalkStretch = { id: TopicSummaryId; text: string; fromAt: Date };

/** The talk a folding holds. */
export type HeldTalk = {
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
};

export interface TalkFoldStore {
  /** Null when the topic is no talk, or another folding holds it. */
  claim(
    topicId: ConversationTopicId,
    leaseMs: number,
  ): Promise<HeldTalk | null>;
  release(topicId: ConversationTopicId): Promise<void>;
  /** The oldest messages in no stretch, and whether there are more; when it read them. */
  read(
    topicId: ConversationTopicId,
    limit: number,
  ): Promise<{
    stretches: TalkStretch[];
    messages: TalkMessage[];
    more: boolean;
    readAt: string;
  }>;
  /**
   * Writes the stretch of `messages`: false when one of them was deleted or
   * edited since `readAt`, went to a thread hidden since, or is in a stretch
   * already, or the talk is no longer one.
   */
  add(
    topicId: ConversationTopicId,
    stretch: {
      text: string;
      messages: readonly TalkMessage[];
      readAt: string;
    },
  ): Promise<boolean>;
  /** Makes the stretches one; false when one of them is gone. */
  merge(
    topicId: ConversationTopicId,
    stretch: { text: string; of: readonly TopicSummaryId[] },
  ): Promise<boolean>;
}
