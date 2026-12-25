import type { ChannelReadAudience } from "@werft-ai/platform";
import type { SlackChannelGuests } from "./slack-channel-guests.ts";
import type { SlackBotApi } from "./slack-config-api.ts";

/**
 * How long a read waits for who is in the answer's channel to be read from
 * Slack. Not known by then, there may be a guest.
 */
const GUESTS_WAIT_MS = 5_000;

/** `ChannelReadAudience` over Slack and what the stores keep of it. */
export function createChannelReadAudience(deps: {
  guests: Pick<SlackChannelGuests, "guestsWithin">;
  slack: Pick<SlackBotApi, "channelPlace">;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
}): ChannelReadAudience {
  return {
    outsidersIn: (channel) => deps.guests.guestsWithin(channel, GUESTS_WAIT_MS),
    async publicChannel({ workspaceId, agentId, channelId }) {
      const token = await deps.botToken(workspaceId, agentId);
      const place =
        token === null
          ? undefined
          : await deps.slack
              .channelPlace?.(token, channelId)
              .catch(() => undefined);
      return place?.kind === "public_channel"
        ? { sharing: place.sharing }
        : null;
    },
  };
}
