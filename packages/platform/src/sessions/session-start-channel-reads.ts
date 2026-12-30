import type { SlackStartChannel } from "@werft-ai/contracts";
import type {
  Caller,
  ChannelNameGate,
  ConversationChannels,
  SearchedChannels,
} from "../access-control/index.ts";
import {
  type ChatNamer,
  readableChatText,
  withoutChannelLabels,
} from "../titles/index.ts";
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
  const gate: ChannelNameGate = async (caller, agentId, channelIds) => {
    const channels = await startChannelsOf(
      caller,
      channelIds.map((channelId) => ({ agentId, channelId })),
    );
    return new Set(channelIds.filter((_, index) => channels[index]?.name));
  };
  gate.forOneRead = () =>
    channelNameGate({
      botName: namer.botName,
      ...(namer.forOneRead?.() ?? namer),
    });
  return gate;
}

/**
 * The channels of conversations as a caller may see them, judged as a
 * session's channel is; null for one Slack could not say anything of.
 */
export function conversationChannels(
  namer: SessionStartChannels,
): ConversationChannels {
  const { answersOf } = startChannelReads(namer);
  return async (caller, places, waitMs) =>
    (await answersOf(caller, places, waitMs)).map((answer) =>
      answer?.unconfirmed ? null : answer,
    );
}

/** `work`, given up on after `ms`; it goes on, for the next who asks. */
function within<T>(work: Promise<T>, ms: number): Promise<T> {
  const late = Promise.withResolvers<never>();
  const timer = setTimeout(() => late.reject(new Error("late")), ms);
  return Promise.race([work, late.promise]).finally(() => clearTimeout(timer));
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
    waitMs?: number,
  ): Promise<(StartChannelAnswer | null)[]> {
    if (namer === undefined) return places.map(() => null);
    const viewerUserId = nameViewerOf(actor);
    const read = namer.forOneRead?.() ?? namer;
    const asked = new Map<string, Promise<StartChannelAnswer | null>>();
    return Promise.all(
      places.map((place) => {
        if (!place) return null;
        const key = `${place.agentId}/${place.channelId}`;
        let answer = asked.get(key);
        if (answer === undefined) {
          const named = read.named({
            workspaceId: actor.ownerId,
            agentId: place.agentId,
            channelId: place.channelId,
            viewerUserId,
          });
          answer = (waitMs === undefined ? named : within(named, waitMs)).catch(
            () => ({
              name: null,
              is_private: true,
              unconfirmed: true as const,
            }),
          );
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

  /** The names an agent's Slack texts are read with, each asked once. */
  function textNamer(
    workspaceId: string,
    agentId: string,
    viewerUserId: string | null,
  ): ChatNamer {
    const once = (ask: (id: string) => Promise<string | null>) => {
      const asked = new Map<string, Promise<string | null>>();
      return (id: string) => {
        const answer = asked.get(id) ?? ask(id).catch(() => null);
        asked.set(id, answer);
        return answer;
      };
    };
    return {
      person: once(
        async (userId) =>
          (await namer?.personName?.({ workspaceId, agentId, userId })) ?? null,
      ),
      channel: once(
        async (channelId) =>
          (
            await namer?.named({
              workspaceId,
              agentId,
              channelId,
              viewerUserId,
            })
          )?.name ?? null,
      ),
    };
  }

  /**
   * What people wrote in Slack, as they read it there. A name the caller is
   * not told stays its id, with no label, for the screen to put in words. A
   * turn that runs a Slack message again has no message of its own there; any
   * other may quote one, and keeps all but the labels.
   */
  async function wordsOf(actor: Caller, turns: readonly TurnRecord[]) {
    const namers = new Map<string, ChatNamer>();
    return Promise.all(
      turns.map(async (turn) => {
        const { message, person_message, brief } = turn;
        const agentId = turn.slackPlace?.agentId ?? turn.agentId;
        let read = async (text: string) => withoutChannelLabels(text);
        if (agentId && (turn.slackPlace || turn.channel === "slack")) {
          const names =
            namers.get(agentId) ??
            textNamer(actor.ownerId, agentId, nameViewerOf(actor));
          namers.set(agentId, names);
          read = (text) =>
            readableChatText(text, names, (sign, id) => `<${sign}${id}>`);
        }
        return {
          message: await read(message),
          ...(person_message == null
            ? {}
            : { person_message: await read(person_message) }),
          ...(brief === undefined
            ? {}
            : {
                brief: {
                  goal: await read(brief.goal),
                  done_when:
                    brief.done_when === null
                      ? null
                      : await read(brief.done_when),
                },
              }),
        };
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
    const [channels, bots, words] = await Promise.all([
      startChannelsOf(
        actor,
        turns.map((turn) => turn.slackPlace),
      ),
      botNamesOf(actor, turns),
      wordsOf(actor, turns),
    ]);
    return turns.map((record, index) => {
      const {
        agentId: _agent,
        slackPlace: _place,
        slackBot: _bot,
        ...turn
      } = withOwnAccounts(record, actor);
      const name = bots[index];
      return {
        ...turn,
        ...words[index],
        slack_channel: channels[index] ?? null,
        ...(turn.requester && name
          ? { requester: { ...turn.requester, name } }
          : {}),
      };
    });
  }

  return {
    answersOf,
    startChannelsOf,
    startChannelOf,
    shownTurnsOf,
    textNamer,
  };
}
