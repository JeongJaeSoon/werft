const utf8 = new TextEncoder();
// As a request body carries it: quoted and escaped.
const requestBytes = (text: string) => utf8.encode(JSON.stringify(text)).length;

/** The longest context a new topic session starts from, its instructions apart. */
export const CONVERSATION_TURN_FRESH_TEXT_MAX = 32_000;
/**
 * How much a topic session may have been sent and said, in UTF-8 bytes, before
 * its next turn starts anew, its instructions apart: four times the context
 * assembler's cap. A request of its turn may be as large.
 */
export const CONVERSATION_TOPIC_SESSION_MAX_BYTES = 4 * 24_576;
// What one model call of a conversation's turn may use at most. The engine's
// own request (its system prompt, with no tools) is about 16 KiB before the
// input. What its agent's instructions add is allowed as a runtime takes the
// turn (createTopicSessionChecks).
export const TURN_MAX_TOKENS = 4_096;
export const TURN_MAX_REQUEST_BYTES = CONVERSATION_TOPIC_SESSION_MAX_BYTES;
/**
 * The most an agent's instructions add to each of those bounds, in UTF-8
 * bytes as a request carries them: 40,000 Korean or Japanese characters.
 */
export const CONVERSATION_INSTRUCTIONS_MAX_BYTES = 3 * 40_000;

/**
 * What an agent's instructions add to a conversation turn's bounds: their own
 * bytes as a request carries them, so they take no room from the conversation.
 * Zero for none, and for ones past what may be added.
 */
export function conversationInstructionsRoom(agentsMd: string): number {
  const bytes = requestBytes(agentsMd) - 2;
  return bytes <= CONVERSATION_INSTRUCTIONS_MAX_BYTES ? bytes : 0;
}

/**
 * How far past what a topic session may start from this text is, given the
 * `room` its instructions add: its length, or its bytes as a request carries
 * it, escaped, past half a session's bound, since it goes beside the engine's
 * own parts. Zero or less, it fits.
 */
export function conversationFreshTextExcess(text: string, room = 0): number {
  return Math.max(
    text.length - CONVERSATION_TURN_FRESH_TEXT_MAX - room,
    requestBytes(text) - CONVERSATION_TOPIC_SESSION_MAX_BYTES / 2 - room,
  );
}

/** An agent's instructions as a new topic session reads them first. */
export function conversationInstructions(agentsMd: string): string {
  return `Your instructions as this agent (who you are, your role and tone, the work you take on and what you must not do):\n\n${agentsMd}`;
}
