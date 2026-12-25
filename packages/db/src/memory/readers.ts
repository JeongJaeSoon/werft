import type { MemoryAudience } from "@werft-ai/platform";
import type { Database } from "../queries.ts";

/** Who reads a channel or a DM; whose DM it is, the session's side says. */
export type SlackAudience =
  | { kind: "dm" }
  | Extract<
      MemoryAudience,
      { kind: "workspace" | "channel" | "shared_channel" | "unknown" }
    >;

/**
 * What says, now, who reads each Slack channel the answers land in: a
 * session's, or with no session those of a conversation's turn.
 */
export interface MemoryReaders {
  audiences: (
    db: Database,
    of: {
      sessionId: string | null;
      agentId: string;
      parentConversationId: string | null;
    },
  ) => Promise<SlackAudience[]>;
}
