import { SLACK_CHANNEL_INTERNAL_FRESH_MS } from "@werft-ai/contracts";
import type {
  ChannelSharingReadable,
  SessionPlaceObserver,
  SessionPlaceOf,
  SurfaceExternalShares,
} from "@werft-ai/platform";
import { SLACK_AUDIENCE_CACHE_TTL_MS } from "./slack-audience.ts";

/** A channel a session's answers land in, as its binding last heard. */
export type SlackPlaceChannel = {
  workspaceId: string;
  agentId: string;
  channelId: string | null;
  surfaceKind: string | null;
  externalShared: boolean;
  externalSharedAt: Date | null;
};

/**
 * Asks Slack about the channels a session's answers land in, with the
 * agent's own app: for every turn the session takes, whatever surface it came
 * from, and for the MCP egress once a word that a channel is not shared has
 * grown old. A share is kept as long as the audience keeps one; a channel
 * Slack does not answer about is unconfirmed, so its MCP calls are refused
 * until it does.
 */
export function createSlackSessionPlaceObserver(deps: {
  channels(of: SessionPlaceOf): Promise<SlackPlaceChannel[]>;
  sharing: ChannelSharingReadable;
  bindings: Pick<SurfaceExternalShares, "unconfirmExternalShared">;
  now?: () => number;
}): SessionPlaceObserver {
  const now = deps.now ?? Date.now;
  return {
    async observe(of, input) {
      const skip = new Set(input.asked);
      const seen = new Set<string>();
      for (const channel of await deps.channels(of)) {
        const { channelId, agentId } = channel;
        if (channelId === null || channel.surfaceKind === "dm") continue;
        if (skip.has(channelId) || seen.has(`${agentId}:${channelId}`)) {
          continue;
        }
        seen.add(`${agentId}:${channelId}`);
        const age =
          channel.externalSharedAt === null
            ? null
            : now() - channel.externalSharedAt.getTime();
        if (age !== null && channel.externalShared) {
          if (input.staleOnly || age < SLACK_AUDIENCE_CACHE_TTL_MS) continue;
        }
        if (
          input.staleOnly &&
          (age === null || age <= SLACK_CHANNEL_INTERNAL_FRESH_MS)
        ) {
          continue;
        }
        const askedAt = new Date(now());
        const sharing = await deps.sharing
          .sharingOf(channel.workspaceId, agentId, channelId)
          .catch(() => null);
        if (sharing === null) {
          await deps.bindings.unconfirmExternalShared(
            agentId,
            channelId,
            askedAt,
          );
        }
      }
    },
  };
}
