/**
 * Asks Slack again whether another organization shares the channels a
 * session's answers land in, and records the answer on their bindings; one
 * Slack does not give unconfirms the channel. Every turn a session takes asks
 * here, whatever surface it came from, and the workspace MCP egress asks
 * again for a word grown old.
 */
/**
 * A session, or one about to be made under an agent's conversation: it has
 * no thread of its own yet, only the channel its conversation is in.
 */
export type SessionPlaceOf =
  | { sessionId: string }
  | { agentId: string; parentConversationId: string };

export interface SessionPlaceObserver {
  observe(
    of: SessionPlaceOf,
    input: {
      /** Channels this input's own surface already asked about. */
      asked: readonly string[];
      /**
       * Only a channel told it is not shared longer ago than its word holds;
       * else every channel not known shared.
       */
      staleOnly: boolean;
    },
  ): Promise<void>;
}
