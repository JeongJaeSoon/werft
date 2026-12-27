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

/**
 * Who shares a channel as far as what was last heard of it still tells: null
 * once that is older than SLACK_CHANNEL_INTERNAL_FRESH_MS, or was never heard.
 */
export function sharingHeard(
  heard: { externalShared: boolean; heardAt: Date | null },
  now: number,
): SlackChannelSharing | null {
  if (
    heard.heardAt === null ||
    now - heard.heardAt.getTime() > SLACK_CHANNEL_INTERNAL_FRESH_MS
  ) {
    return null;
  }
  return heard.externalShared ? "external" : "internal";
}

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
 * not say, a channel last heard shared stays so, and what is turned on for it
 * is null, as any other channel is: not known, and never to be read as
 * internal.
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
  return async ({ externalShared, sharingObservedAt, ...channel }, use) => {
    const sharing =
      sharingHeard(
        {
          externalShared: externalShared === true,
          heardAt: sharingObservedAt ?? null,
        },
        (deps.now ?? Date.now)(),
      ) ??
      (await deps.sharing
        .sharingOf(channel.workspaceId, channel.agentId, channel.channelId)
        .catch(() => null));
    if (sharing === "internal") return sharing;
    // Read after Slack answered: its answer may turn the switches off.
    const refusal = sharedChannelRefusal(use, {
      sharing,
      ...(await deps.switchesOf(channel)),
    });
    if (refusal === null) return "internal";
    return refusal !== "unconfirmed" && externalShared ? "external" : sharing;
  };
}
