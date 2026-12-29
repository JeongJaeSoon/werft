import type {
  ConversationRuntimeId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type { TurnProgress } from "../conversation-read-tools.ts";
import type { SourceKey } from "../source-sets.ts";

/**
 * What a topic's live session is known to hold, as of the topic's turn last
 * handed out. Ids, places and digests alone: never a message's text.
 */
export type TopicSessionEntry = {
  topicId: ConversationTopicId;
  /** The topic's turn last handed out. */
  turnId: ConversationTurnId;
  /** The runtime it went to, which holds the session. */
  runtimeId: ConversationRuntimeId;
  handedOutAt: Date;
  /** Every source the session may hold. */
  keys: readonly SourceKey[];
  /** The digest of what has to be the same for the session to go on. */
  basis: string;
  /**
   * The digest of the instructions the session holds; "" for none. Unsure
   * when the session may be one its runtime started anew without them.
   */
  instructions: { digest: string; sure: boolean };
  /** The session may hold what only an internal channel's turn is given. */
  internal: boolean;
  /** The session was told of the agent's work beyond its thread. */
  toldWork: boolean;
  /** The session may hold answers of its agent that its thread was not shown. */
  unposted: boolean;
  /** The tasks no turn of the session could read; it may hold any other. */
  unseen: TurnProgress["unseen"];
  /** When the session's first turn was handed out. */
  since: Date;
};

/**
 * For each topic, what its live session holds. A topic whose session cannot
 * go on, whatever comes next, has no entry.
 */
export interface TopicSessionLedger {
  /**
   * The topic's entry, with when its turn was reported completed: null while
   * it is out, and once it ended any other way.
   */
  read(
    topicId: ConversationTopicId,
  ): Promise<(TopicSessionEntry & { endedAt: Date | null }) | null>;
  /** Keeps the entry in place of the topic's earlier one. */
  write(entry: TopicSessionEntry): Promise<void>;
  forget(topicId: ConversationTopicId): Promise<void>;
  /**
   * How a turn handed out ended. A ledger that reads that where the report
   * was recorded leaves this out.
   */
  ended?(turnId: ConversationTurnId, completed: boolean, at: Date): void;
  /**
   * Forgets the entries whose turn ended by `before`, and those handed out by
   * then whose turn never was reported. Answers how many.
   */
  forgetIdle(before: Date): Promise<number>;
}
