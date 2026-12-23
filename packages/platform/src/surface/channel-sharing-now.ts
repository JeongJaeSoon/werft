import {
  SLACK_CHANNEL_INTERNAL_FRESH_MS,
  type SlackChannelSharing,
} from "@werft-ai/contracts";
import type { ChannelSharingReadable } from "./ports/channel-kind-readable.ts";
import type { SurfaceBindingRecord } from "./ports/surface-binding-store.ts";

/** An agent's channel, with what its binding last heard of who shares it. */
export type HeardChannel = Pick<
  SurfaceBindingRecord,
  "agentId" | "externalShared" | "sharingObservedAt"
> & { workspaceId: string; channelId: string };

/**
 * Whether another organization shares a channel, as of now: the binding's
 * word while it is fresh, else Slack's, which `sharing` keeps on the binding.
 * When Slack would not say, a channel last heard shared stays so; any other is
 * null: not known, and never to be read as internal.
 */
export type ChannelSharingNow = (
  channel: HeardChannel,
) => Promise<SlackChannelSharing | null>;

export function channelSharingNow(deps: {
  sharing: ChannelSharingReadable;
  now?: () => number;
}): ChannelSharingNow {
  return async ({ externalShared, sharingObservedAt, ...channel }) => {
    const heard = externalShared ? "external" : null;
    if (
      sharingObservedAt &&
      (deps.now ?? Date.now)() - sharingObservedAt.getTime() <=
        SLACK_CHANNEL_INTERNAL_FRESH_MS
    ) {
      return heard ?? "internal";
    }
    const said = await deps.sharing
      .sharingOf(channel.workspaceId, channel.agentId, channel.channelId)
      .catch(() => null);
    return said ?? heard;
  };
}
