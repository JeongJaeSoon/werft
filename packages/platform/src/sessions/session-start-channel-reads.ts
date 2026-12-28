import type { SlackStartChannel } from "@werft-ai/contracts";
import type {
  Caller,
  ChannelNameGate,
  ConversationChannels,
  SearchedChannels,
} from "../access-control/index.ts";
import { withOwnAccounts } from "./own-accounts-read.ts";
import type {
  SearchedStartChannels,
  SessionStartChannels,
  StartChannelAnswer,
  StartPlace,
} from "./ports/session-start-channels.ts";
import type { TurnRecord } from "./ports/session-unit-of-work.ts";

/** Whose channel names a caller is told, judged as a session's channel is. */
export function channelNameGate(namer: SessionStartChannels): ChannelNameGate {
  const { startChannelsOf } = startChannelReads(namer);
  return async (caller, agentId, channelIds) => {
    const channels = await startChannelsOf(
      caller,
      channelIds.map((channelId) => ({ agentId, channelId })),
    );
    return new Set(channelIds.filter((_, index) => channels[index]?.name));
  };
}

/**
 * The channels of conversations as a caller may see them, judged as a
 * session's channel is; null for one Slack could not say anything of.
 */
export function conversationChannels(
  namer: SessionStartChannels,
): ConversationChannels {
  const { answersOf } = startChannelReads(namer);
  return async (caller, places) =>
    (await answersOf(caller, places)).map((answer) =>
      answer?.unconfirmed ? null : answer,
    );
}

/** As `conversationChannels`, for the many channels a search goes through. */
export function searchedChannels(
  namer: SearchedStartChannels,
): SearchedChannels {
  return async (caller, places) => {
    const viewer = {
      workspaceId: caller.ownerId,
      viewerUserId: nameViewerOf(caller),
    };
    return (await namer.namedInSearch(viewer, places)).map((answer) =>
      answer.unconfirmed ? null : answer,
    );
  };
}

// A key is no member of any channel, whoever made it.
const nameViewerOf = ({ actor }: Caller): string | null =>
  actor?.apiKeyId ? null : (actor?.userId ?? null);

/** Names the Slack channels a read started in, for the caller. */
export function startChannelReads(namer: SessionStartChannels | undefined) {
  async function startChannelsOf(
    actor: Caller,
    places: readonly (StartPlace | null | undefined)[],
  ): Promise<(SlackStartChannel | null)[]> {
    return (await answersOf(actor, places)).map(
      (answer) =>
        answer && { name: answer.name, is_private: answer.is_private },
    );
  }

  // One ask per place.
  async function answersOf(
    actor: Caller,
    places: readonly (StartPlace | null | undefined)[],
  ): Promise<(StartChannelAnswer | null)[]> {
    if (namer === undefined) return places.map(() => null);
    const viewerUserId = nameViewerOf(actor);
    const asked = new Map<string, Promise<StartChannelAnswer | null>>();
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
            .catch(() => ({
              name: null,
              is_private: true,
              unconfirmed: true as const,
            }));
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

  // The names of the bots that asked, one ask per bot; one that cannot be
  // read leaves its turn without a name.
  async function botNamesOf(actor: Caller, turns: readonly TurnRecord[]) {
    const asked = new Map<string, Promise<string | null>>();
    return Promise.all(
      turns.map(({ slackBot }) => {
        if (!slackBot || namer === undefined) return null;
        const key = `${slackBot.agentId}/${slackBot.userId}`;
        const answer =
          asked.get(key) ??
          namer
            .botName({ workspaceId: actor.ownerId, ...slackBot })
            .catch(() => null);
        asked.set(key, answer);
        return answer;
      }),
    );
  }

  /**
   * The turns as shown: the channel and the bot of each named, and why it
   * left the asker's own accounts unused told to them alone.
   */
  async function shownTurnsOf<T extends TurnRecord>(
    actor: Caller,
    turns: readonly T[],
  ) {
    const [channels, bots] = await Promise.all([
      startChannelsOf(
        actor,
        turns.map((turn) => turn.slackPlace),
      ),
      botNamesOf(actor, turns),
    ]);
    return turns.map((record, index) => {
      const {
        slackPlace: _place,
        slackBot: _bot,
        ...turn
      } = withOwnAccounts(record, actor);
      const name = bots[index];
      return {
        ...turn,
        slack_channel: channels[index] ?? null,
        ...(turn.requester && name
          ? { requester: { ...turn.requester, name } }
          : {}),
      };
    });
  }

  return { answersOf, startChannelsOf, startChannelOf, shownTurnsOf };
}
