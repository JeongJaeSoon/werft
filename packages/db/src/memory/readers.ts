import type { UserLocale } from "@werft-ai/contracts";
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

export type SlackChannelAt = { slackTeamId: string; channelId: string };

/** What the memory files ask of the agent's channels, and tell them. */
export interface MemoryChannels {
  /** Who reads the channel, as last heard from Slack. */
  audience(
    db: Database,
    agentId: string,
    at: SlackChannelAt,
  ): Promise<SlackAudience>;
  /**
   * How the agent is in the channel now; null where it is not in it. `silent`
   * is why it posts nothing there: its posting is turned off, as last heard of
   * who shares the channel, or an emergency stop holds there, over the agent
   * or over the workspace.
   */
  placeOf(
    db: Database,
    agentId: string,
    at: SlackChannelAt,
  ): Promise<{
    installationId: string;
    silent: "posting_off" | "stopped" | null;
  } | null>;
  /** Who moves files, and the language the agent's channels are told of it in. */
  mover(
    db: Database,
    of: { agentId: string; userId: string },
  ): Promise<{ name: string | null; locale: UserLocale }>;
  /**
   * One line at the top of a channel the agent is in; none for one it left.
   * `words.members` goes instead of `words.plain` only where, as it is sent,
   * everyone who reads the channel is known to be of the company.
   */
  tell(
    tx: Database,
    notice: SlackChannelAt & {
      /** One line of each id goes to a channel. */
      id: string;
      agentId: string;
      locale: UserLocale;
      words: { plain: string; members: string | null };
      /** Those that count the channel as told, set right if it is not. */
      receiptIds: string[];
    },
  ): Promise<void>;
}
