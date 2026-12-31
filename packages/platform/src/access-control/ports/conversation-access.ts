import type { BindingListen, ConversationId } from "@werft-ai/contracts";
import type {
  GuestDoor,
  PrivateChannelPlace,
} from "../../sessions/ports/session-share-store.ts";

/** Where a conversation is, and whose agent it belongs to. */
export type ConversationPlaceFacts = { agentId: string } & (
  | { kind: "channel"; channelId: string; private: boolean }
  | { kind: "dm"; personUserId: string }
  /** `open`: its team is the one that manages the agent now. */
  | { kind: "team"; open: boolean }
);

export type ConversationListening = BindingListen;

/**
 * Whose conversations a read across them may give, decided before the read:
 * their own DMs, the public channels of the agents they may use, and the
 * private channels they are in now. The store narrows its query by it, so a
 * row, a count and a cursor all leave the rest out alike. Every part empty
 * sees none. A session made in a conversation passes the same door
 * (SessionViewer).
 */
export type ConversationViewer = {
  /** Whose DMs; null for no one's, as a key has it. */
  userId: string | null;
  /** The agents asked about that the person may use. */
  agentIds: readonly string[];
  /** The conversations of private channels the person is in now. */
  presentIn: readonly string[];
  guest?: GuestDoor;
};

/**
 * What a conversation decision reads, each part from the store that owns it.
 * Read for every decision, never cached across requests.
 */
export interface ConversationAccess {
  /** Null when the conversation is not in this workspace. */
  placeOf(
    workspaceId: string,
    conversationId: ConversationId,
  ): Promise<ConversationPlaceFacts | null>;
  /**
   * Every private channel's conversation of the agents, whether or not a
   * session was ever opened in it.
   */
  privatePlaces(
    workspaceId: string,
    agentIds: readonly string[],
  ): Promise<PrivateChannelPlace[]>;
  /** The same for public channels, asked for a guest alone. */
  publicPlaces(
    workspaceId: string,
    agentIds: readonly string[],
  ): Promise<PrivateChannelPlace[]>;
  /** The user's active Slack link in the team of the agent's live install. */
  slackLinked(
    workspaceId: string,
    agentId: string,
    userId: string,
  ): Promise<boolean>;
  /** As `ChannelMemberCheckable`: false whenever it cannot be told. */
  isMember(input: {
    workspaceId: string;
    agentId: string;
    channelId: string;
    userId: string;
  }): Promise<boolean>;
  archived(
    workspaceId: string,
    conversationId: ConversationId,
  ): Promise<boolean>;
  listening(
    workspaceId: string,
    conversationId: ConversationId,
  ): Promise<ConversationListening>;
}
