import type {
  SlackChannelSharing,
  SurfaceChannelKind,
} from "@werft-ai/contracts";

/**
 * What the channel provider says a channel of the agent's install is. Throws
 * a SessionServiceError the route answers with.
 */
export interface ChannelKindReadable {
  kindOf(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<SurfaceChannelKind>;
}

/**
 * Whether Slack says now that a channel of the agent's install is archived.
 * Rejects when it does not say: an unread channel is not an archived one.
 */
export type ChannelArchivedReadable = (
  workspaceId: string,
  agentId: string,
  channelId: string,
) => Promise<boolean>;

/**
 * Whether another organization shares a channel of the agent's install;
 * null when the channel provider could not tell. Never throws for that.
 */
export interface ChannelSharingReadable {
  sharingOf(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<SlackChannelSharing | null>;
}

/**
 * Whether anyone in a channel of the agent's install is a guest or of another
 * organization. `unknown` whenever that cannot be told, and a caller takes it
 * as `present`. May wait a few seconds on the channel provider.
 */
export interface ChannelGuestsReadable {
  guestsIn(
    workspaceId: string,
    agentId: string,
    channelId: string,
  ): Promise<"absent" | "present" | "unknown">;
}
