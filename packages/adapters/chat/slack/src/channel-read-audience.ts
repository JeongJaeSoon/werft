import type { ChannelReadAudience } from "@werft-ai/platform";
import type { SlackChannelGuests } from "./slack-channel-guests.ts";
import type { SlackBotApi } from "./slack-config-api.ts";

/**
 * How long a read waits for who is in the answer's channel to be read from
 * Slack, asking again this often. Not known by then, there may be a guest.
 */
const GUESTS_WAIT_MS = 5_000;
const GUESTS_ASK_MS = 250;

/** `ChannelReadAudience` over Slack and what the stores keep of it. */
export function createChannelReadAudience(deps: {
  guests: Pick<SlackChannelGuests, "guests">;
  slack: Pick<SlackBotApi, "channelPlace">;
  botToken(workspaceId: string, agentId: string): Promise<string | null>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): ChannelReadAudience {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? Bun.sleep;
  return {
    async outsidersIn(channel) {
      const until = now() + GUESTS_WAIT_MS;
      for (;;) {
        const answer = await deps.guests.guests(channel);
        if (answer !== "unknown" || now() >= until) return answer;
        await sleep(GUESTS_ASK_MS);
      }
    },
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
