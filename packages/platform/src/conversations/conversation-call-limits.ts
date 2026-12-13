import type { ConversationCallClass } from "@werft-ai/contracts";

/**
 * The keys a conversation call is counted under while it is in progress:
 * a reserved call whose token has not expired, or an in-flight one, its end
 * unknown or not. An unknown call still holds its budget, so it holds its
 * place too, until it is settled or an operator releases it. How many calls
 * an agent has at once is not counted: its turns wait for the conversation
 * runtime's memory, and its judgments in the egress proxy's line and the
 * provider's.
 */
export const CONVERSATION_CALL_LIMIT_VALUES = ["channel", "topic"] as const;
export type ConversationCallLimit =
  (typeof CONVERSATION_CALL_LIMIT_VALUES)[number];

/** At most this many calls in progress at once per key. */
export const CONVERSATION_CALL_LIMITS = {
  // The M1 calls of one channel conversation: its judgments in a line.
  channel: 1,
  // One topic's calls, whatever their class.
  topic: 1,
} as const satisfies Record<ConversationCallLimit, number>;

/** The one class the channel limit counts and applies to. */
export const CHANNEL_LIMITED_CLASS: ConversationCallClass = "m1";

/**
 * The reconciler warns of an agent once this many of its calls are of
 * unknown end. A turn's is released only by a late report, an operator, or
 * the reconciler once its turn ended and an hour passed since it began.
 */
export const CONVERSATION_CALL_UNKNOWN_WARN_AT = 4;
