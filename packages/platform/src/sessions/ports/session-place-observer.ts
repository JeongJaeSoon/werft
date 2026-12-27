import type { SessionPlaceOf } from "../../access-control/index.ts";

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
