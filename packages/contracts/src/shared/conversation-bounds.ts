const utf8 = new TextEncoder();

/** The longest context a new topic session starts from. */
export const CONVERSATION_TURN_FRESH_TEXT_MAX = 32_000;
/**
 * How much a topic session may have been sent and said, in UTF-8 bytes, before
 * its next turn starts anew: four times the context assembler's cap.
 */
export const CONVERSATION_TOPIC_SESSION_MAX_BYTES = 4 * 24_576;

/**
 * How far past what a topic session may start from this text is: its length,
 * or its bytes as a request carries it, escaped, past half a session's bound,
 * since it goes beside the engine's own parts. Zero or less, it fits.
 */
export function conversationFreshTextExcess(text: string): number {
  return Math.max(
    text.length - CONVERSATION_TURN_FRESH_TEXT_MAX,
    utf8.encode(JSON.stringify(text)).length -
      CONVERSATION_TOPIC_SESSION_MAX_BYTES / 2,
  );
}

/** An agent's instructions as a new topic session reads them first. */
export function conversationInstructions(agentsMd: string): string {
  return `Your instructions as this agent (who you are, your role and tone, the work you take on and what you must not do):\n\n${agentsMd}`;
}
