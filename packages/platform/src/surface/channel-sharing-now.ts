import {
  SLACK_CHANNEL_INTERNAL_FRESH_MS,
  type SlackChannelSharing,
} from "@werft-ai/contracts";
import {
  type ChannelSwitches,
  type SharedChannelSwitches,
  type SharedChannelUse,
  sharedChannelRefusal,
} from "../access-control/index.ts";
import type { ChannelSharingReadable } from "./ports/channel-kind-readable.ts";
import type { SurfaceBindingRecord } from "./ports/surface-binding-store.ts";

/** An agent's channel, with what its binding last heard of who shares it. */
export type HeardChannel = Pick<
  SurfaceBindingRecord,
  "agentId" | "externalShared" | "sharingObservedAt"
> & { workspaceId: string; channelId: string };

/** What the workspace and the channel itself turned on for shared channels. */
export type SharedChannelSwitchReader = (channel: {
  workspaceId: string;
  agentId: string;
  channelId: string;
}) => Promise<{
  workspace: SharedChannelSwitches;
  channel: ChannelSwitches;
}>;

/**
 * Whether sharing with another organization keeps an agent from `use` in a
 * channel, as of now: "internal" when it does not, because no one shares the
 * channel or because `use` is turned on for it while shared
 * (`sharedChannelRefusal`). Who shares it is the binding's word while that is
 * fresh, else Slack's, which `sharing` keeps on the binding. When Slack would
 * not say, a channel last heard shared stays so; any other is null: not known,
 * and never to be read as internal.
 */
export type ChannelSharingNow = (
  channel: HeardChannel,
  use: SharedChannelUse,
) => Promise<SlackChannelSharing | null>;

export type ChannelSharingNowDeps = {
  sharing: ChannelSharingReadable;
  switchesOf: SharedChannelSwitchReader;
  now?: () => number;
};

export function channelSharingNow(
  deps: ChannelSharingNowDeps,
): ChannelSharingNow {
  async function heardNow({
    externalShared,
    sharingObservedAt,
    ...channel
  }: HeardChannel): Promise<SlackChannelSharing | null> {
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
  }
  return async (channel, use) => {
    const sharing = await heardNow(channel);
    if (sharing === "internal") return sharing;
    // Read after Slack answered: its answer may turn the switches off.
    const refusal = sharedChannelRefusal(use, {
      sharing,
      ...(await deps.switchesOf(channel)),
    });
    return refusal === null ? "internal" : sharing;
  };
}
