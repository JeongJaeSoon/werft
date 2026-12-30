import type {
  AnswerChannelsRead,
  CHANNEL_READ_WITHHELD_VALUES,
  ChannelReadMethod,
  ChannelReadRefusal,
  ConversationId,
  ConversationTurnId,
  UserLocale,
} from "@werft-ai/contracts";
import type { ConversationViewer } from "../../access-control/ports/conversation-access.ts";
import type { ConversationToolTurn } from "./conversation-read-tool-store.ts";

/** A channel the agent's own Slack app is connected to, as its rows say. */
export type AgentChannel = {
  installationId: string;
  teamId: string;
  channelId: string;
  /** Null for a channel the agent never had a conversation in. */
  conversationId: ConversationId | null;
  /** Not known to be public: a kind no one heard is held private. */
  private: boolean;
  /** In the channel, approved, and the channel not archived. */
  joined: boolean;
  /** Turned on there and listening, whatever it listens to. */
  on: boolean;
  externalShared: boolean;
  /** When Slack last said so; null when it never did. */
  sharingObservedAt: Date | null;
  /** The viewer may see the agent's conversation there. */
  seen: boolean;
};

/** A read of another channel as a turn keeps it: never what a post said. */
export type TurnChannelRead = {
  /** Null for a refusal that says nothing of which channel. */
  channel: { teamId: string; id: string; name: string | null } | null;
  method: ChannelReadMethod;
  since: Date | null;
  until: Date | null;
  posts: number;
  refused: ChannelReadRefusal | null;
};

/** Why what a turn read is not used after all. */
export type ChannelReadWithheld = (typeof CHANNEL_READ_WITHHELD_VALUES)[number];

/** A channel whose posts a turn holds. */
export type HeldChannelRead = {
  channelId: string;
  /** As Slack named it when it was read. */
  channelName: string | null;
  method: ChannelReadMethod;
  /** When the turn first read it so, and how long ago by the store's clock. */
  readAt: Date;
  ageMs: number;
};

export interface ChannelReadStore {
  /**
   * The channel as the turn's agent is connected to it, by the turn's own
   * install, or for a web turn by the agent's; null when it is not. No row
   * is made by asking. `viewer` null: a turn no person asked for.
   */
  agentChannel(input: {
    turn: Pick<
      ConversationToolTurn,
      "workspaceId" | "agentId" | "installationId"
    >;
    channelId: string;
    viewer: ConversationViewer | null;
  }): Promise<AgentChannel | null>;
  /** The chat's team the turn's agent is installed in; null when it is not. */
  teamOf(
    turn: Pick<
      ConversationToolTurn,
      "workspaceId" | "agentId" | "installationId"
    >,
  ): Promise<string | null>;
  /** How far back, and how many posts, a channel is read unless asked for more. */
  historyOf(workspaceId: string): Promise<{ days: number; posts: number }>;
  /**
   * What the turn may search with: whether its workspace and its agent have
   * search on, the pass its person's call brought, sealed and kept only while
   * the turn runs, and whether Slack refused it a search for its rate.
   */
  searchOf(turn: Pick<ConversationToolTurn, "turnId">): Promise<{
    on: boolean;
    pass: string | null;
    rateLimited: boolean;
  }>;
  /**
   * Keeps a read before what was read is handed on. A further page of the
   * same channel widens its period and adds its posts. `turn_ended`: nothing
   * is kept, and the read is not handed on.
   */
  record(
    turnId: ConversationTurnId,
    read: TurnChannelRead,
  ): Promise<"recorded" | "turn_ended">;
  /**
   * The channels whose posts the turn holds, how it came by them and how long
   * ago it first did; why they are not used, once withhold ran.
   */
  channelsRead(
    turnId: ConversationTurnId,
  ): Promise<HeldChannelRead[] | ChannelReadWithheld>;
  /**
   * What the turn was told of the agent's other work: the channels it was said
   * in, null when they are not all known. Null for none told.
   */
  worksRead(
    turnId: ConversationTurnId,
  ): Promise<{ channels: string[] | null } | null>;
  /**
   * The same of the package updates closed to guests that the turn, or an
   * earlier one of its topic, was told of. Null for none told.
   */
  updatesTold(
    turnId: ConversationTurnId,
  ): Promise<{ channels: string[] | null } | null>;
  /** What a search found for the turn that armed what woke this one. */
  foundBefore(turnId: ConversationTurnId): Promise<AnswerChannelsRead | null>;
  /**
   * Marks what the turn read as not used, for `why`. `said` takes the place
   * of the words and the reason of one that decided already, and no proposal
   * of it is started.
   */
  withhold(
    turnId: ConversationTurnId,
    why: ChannelReadWithheld,
    said: { text: string; reason: string },
  ): Promise<void>;
  /** The turn as a tool call of it is judged by; null once it is gone. */
  turnOf(turnId: ConversationTurnId): Promise<ConversationToolTurn | null>;
  /** The language the turn's thread is told things in. */
  localeOf(turnId: ConversationTurnId): Promise<UserLocale>;
}
