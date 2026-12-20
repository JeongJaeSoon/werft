/** The longest context a new topic session starts from. */
export const CONVERSATION_TURN_FRESH_TEXT_MAX = 32_000;
/**
 * How much a topic session may have been sent and said, in UTF-8 bytes, before
 * its next turn starts anew: four times the context assembler's cap.
 */
export const CONVERSATION_TOPIC_SESSION_MAX_BYTES = 4 * 24_576;

/**
 * How far `text` is past what a new topic session may start from; 0 or less
 * when it fits. Its length is held to what a turn carries, and its first
 * request, which carries it escaped, to half a session's bound.
 */
export function conversationFreshTextExcess(text: string): number {
  const escaped = new TextEncoder().encode(JSON.stringify(text)).length;
  return Math.max(
    text.length - CONVERSATION_TURN_FRESH_TEXT_MAX,
    escaped - CONVERSATION_TOPIC_SESSION_MAX_BYTES / 2,
  );
}
