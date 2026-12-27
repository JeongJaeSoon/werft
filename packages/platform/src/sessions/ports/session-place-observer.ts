/**
 * A session, or one about to be made under an agent's conversation: it has
 * no thread of its own yet, only the channel its conversation is in.
 */
export type SessionPlaceOf =
  | { sessionId: string }
  | { agentId: string; parentConversationId: string };

/**
 * Asks Slack again whether another organization shares the channels a
 * session's answers land in, and records the answer on their bindings; one
 * Slack does not give unconfirms the channel. Every turn a session takes asks
 * here, whatever surface it came from, and `SessionToolsGate` asks again for
 * a word grown old.
 */
export interface SessionPlaceObserver {
  observe(
    of: SessionPlaceOf,
    input: {
      /** Channels this input's own surface already asked about. */
      asked: readonly string[];
      /**
       * Only a channel whose word, shared or not, is older than it holds or
       * was never heard; else every channel not lately told shared.
       */
      staleOnly: boolean;
    },
  ): Promise<void>;
}
