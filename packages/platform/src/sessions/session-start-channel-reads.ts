import type { ListTurnsResponse, SlackStartChannel } from "@werft-ai/contracts";
import type { Caller } from "../access-control/index.ts";
import type {
  SessionStartChannels,
  StartPlace,
} from "./ports/session-start-channels.ts";
import type { TurnRecord } from "./ports/session-unit-of-work.ts";

/** Names the Slack channels a read started in, for the caller. */
export function startChannelReads(namer: SessionStartChannels | undefined) {
  // One ask per place. A key is no member of any channel, whoever made it.
  async function startChannelsOf(
    actor: Caller,
    places: readonly (StartPlace | null | undefined)[],
  ): Promise<(SlackStartChannel | null)[]> {
    if (namer === undefined) return places.map(() => null);
    const viewerUserId = actor.actor?.apiKeyId
      ? null
      : (actor.actor?.userId ?? null);
    const asked = new Map<string, Promise<SlackStartChannel | null>>();
    return Promise.all(
      places.map((place) => {
        if (!place) return null;
        const key = `${place.agentId}/${place.channelId}`;
        let answer = asked.get(key);
        if (answer === undefined) {
          answer = namer
            .named({
              workspaceId: actor.ownerId,
              agentId: place.agentId,
              channelId: place.channelId,
              viewerUserId,
            })
            .catch(() => ({ name: null, is_private: true }));
          asked.set(key, answer);
        }
        return answer;
      }),
    );
  }

  async function startChannelOf(
    actor: Caller,
    place: StartPlace | null | undefined,
  ): Promise<SlackStartChannel | null> {
    return (await startChannelsOf(actor, [place]))[0] ?? null;
  }

  async function turnsPageOf(
    actor: Caller,
    page: { items: TurnRecord[]; next_cursor: string | null },
  ): Promise<ListTurnsResponse> {
    const channels = await startChannelsOf(
      actor,
      page.items.map((item) => item.slackPlace),
    );
    return {
      items: page.items.map(({ slackPlace: _place, ...item }, index) => ({
        ...item,
        slack_channel: channels[index] ?? null,
      })),
      next_cursor: page.next_cursor,
    };
  }

  return { startChannelsOf, startChannelOf, turnsPageOf };
}
