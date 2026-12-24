import { SLACK_CHANNEL_INTERNAL_FRESH_MS } from "@werft-ai/contracts";
import type {
  ChannelSharingReadable,
  SessionPlaceObserver,
  SessionPlaceOf,
  SessionPlaceReaders,
  SurfaceExternalShares,
} from "@werft-ai/platform";
import { SLACK_AUDIENCE_CACHE_TTL_MS } from "./slack-audience.ts";
import type { SlackChannelGuests } from "./slack-channel-guests.ts";
import { SLACK_HTTP_TIMEOUT_MS } from "./slack-config-api.ts";

/** A channel a session's answers land in, as its binding last heard. */
export type SlackPlaceChannel = {
  workspaceId: string;
  agentId: string;
  installationId: string | null;
  teamId: string | null;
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
 * until it does. A turn taken also has the channels' guests looked up behind
 * it; `settle` waits for them, before the turn is handed what only the
 * company may read.
 */
export function createSlackSessionPlaceObserver(deps: {
  channels(of: SessionPlaceOf): Promise<SlackPlaceChannel[]>;
  sharing: ChannelSharingReadable;
  bindings: Pick<SurfaceExternalShares, "unconfirmExternalShared">;
  guests: Pick<SlackChannelGuests, "guestsWithin">;
  now?: () => number;
}): SessionPlaceObserver & SessionPlaceReaders {
  const now = deps.now ?? Date.now;
  async function lookUpGuests(of: SessionPlaceOf): Promise<void> {
    await Promise.all(
      (await deps.channels(of)).map(async (channel) => {
        const { channelId, installationId, teamId } = channel;
        // A DM has its one person, and a shared channel is known outside.
        if (channel.surfaceKind === "dm" || channel.externalShared) return;
        if (channelId === null || installationId === null || teamId === null) {
          return;
        }
        await deps.guests.guestsWithin(
          { ...channel, channelId, installationId, teamId },
          SLACK_HTTP_TIMEOUT_MS,
        );
      }),
    );
  }
  const place: SessionPlaceObserver & SessionPlaceReaders = {
    async settle(of) {
      const settled = place
        .observe(of, { asked: [], staleOnly: true })
        .then(() => lookUpGuests(of))
        // Not read is not known, which closes the place on its own.
        .catch(() => undefined);
      const late = Promise.withResolvers<void>();
      const timer = setTimeout(late.resolve, SLACK_HTTP_TIMEOUT_MS);
      await Promise.race([settled, late.promise]);
      clearTimeout(timer);
    },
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
      if (!input.staleOnly) void lookUpGuests(of).catch(() => undefined);
    },
  };
  return place;
}
