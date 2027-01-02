import type {
  ConversationId,
  ConversationInputId,
  ConversationTopicId,
  ConversationTurnId,
  SessionId,
  TopicSummaryId,
} from "@werft-ai/contracts";
import type { SourceKey, SourcePlace } from "../source-sets.ts";

/**
 * What the turn that gave an answer held beside its message, which the answer
 * may say again though its own sources do not name it.
 */
export type AnswerHeld = {
  sources: SourceKey[];
  /** The agent's notes were among it, or what it held is not known. */
  notes: boolean;
};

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
    /** The turn that gave it. */
    turnId?: ConversationTurnId;
    text: string;
    sources: SourceKey[];
    posts: SourcePlace[];
    /** Made, in part or whole, from what another channel says. */
    elsewhere: boolean;
    held: AnswerHeld;
  } | null;
  /**
   * It was answered, by an answer whose sources are too many to be told, or of a
   * turn that had heard of work one not known to be a member called for.
   */
  answerUntold?: boolean;
};

/** A thread of a talk's conversation, as the agent is told of it. */
export type TalkThread = {
  topicId: ConversationTopicId;
  /** The session that does its work. */
  sessionId: SessionId;
  title: string | null;
  status: string;
  /** The start of what its work last came to. */
  result: string | null;
  /** What a result came from that is there, and may not be told. */
  untold?: SourceKey[];
  at: Date;
  /** What both came from. */
  sources: SourceKey[];
  /** What the title alone tells of, once the result is left out. */
  titleSources: SourceKey[];
  /** A person gave it its name: else its name was made of what it says. */
  namedByPerson?: boolean;
  /** What its work says stays its person's. */
  staysPrivate: boolean;
  /**
   * One not known to be a member called for work in it, or for work that it
   * heard of elsewhere. Absent where nobody did.
   */
  unknownCaller?: "called" | "heard";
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
  /**
   * Whether a model may be given the talk now: false once its agent, or the
   * workspace, is stopped, its one-to-one conversations are off, or an owner
   * hid it.
   */
  mayRead(topicId: ConversationTopicId): Promise<boolean>;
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
