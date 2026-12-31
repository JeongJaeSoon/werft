import { randomUUID } from "node:crypto";
import type {
  AnswerChannelsRead,
  AuthorizationSubject,
  ChannelReadRefusal,
  ConversationTurnId,
  SlackChannelSharing,
  UserLocale,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  conversationViewerFor,
} from "../access-control/index.ts";
import type { ConversationViewer } from "../access-control/ports/conversation-access.ts";
import { withFoundBefore } from "../sessions/index.ts";
import type { ChannelSharingNow } from "../surface/index.ts";
import type { ChannelMembership } from "../surface/ports/channel-member-checkable.ts";
import type { TurnChannelSharingNow } from "./conversation-repository-reads.ts";
import type {
  AgentChannel,
  ChannelReadStore,
  ChannelReadWithheld,
  HeldChannelRead,
} from "./ports/channel-read-store.ts";
import type { ChannelReader } from "./ports/conversation-read-tool-store.ts";

/** The reason kept of a decision whose words were withheld. */
export const CHANNEL_READ_WITHHELD_REASON = "channel_read_withheld";

/** How soon after its first search an answer made from one may still go out. */
export const SEARCH_ANSWER_WITHIN_MS = 10 * 60_000;

/** What is kept and said in place of an answer that does not go out. */
const NOT_POSTED: Record<
  ChannelReadWithheld,
  { reason: string; text: Record<UserLocale, string> }
> = {
  // The answer may no longer tell of the channels it was made from.
  withheld: {
    reason: CHANNEL_READ_WITHHELD_REASON,
    text: {
      ko: "다른 대화에서 읽은 내용을 지금 이 자리에 보여도 되는지 확인하지 못해 답을 올리지 않았습니다. 다시 물어봐 주세요.",
      en: "I did not post this answer: what I read in other conversations could not be confirmed as fine to show here now. Please ask again.",
      ja: "ほかの会話で読んだ内容を今ここで見せてよいか確認できなかったため、回答を投稿しませんでした。もう一度質問してください。",
    },
  },
  answer_late: {
    reason: "channel_search_answer_late",
    text: {
      ko: "답이 늦어져 보내지 않았습니다. 다시 불러 주세요.",
      en: "This answer was delayed, so I did not send it. Please ask again.",
      ja: "回答が遅れたため、送信しませんでした。もう一度呼び出してください。",
    },
  },
};

/** Who reads a channel, and what Slack says of one the agent is not in. */
export interface ChannelReadAudience {
  /**
   * Whether a guest or someone of another organization is in the channel.
   * `unknown` whenever that cannot be told.
   */
  outsidersIn(channel: {
    workspaceId: string;
    agentId: string;
    installationId: string;
    teamId: string;
    channelId: string;
  }): Promise<"absent" | "present" | "unknown">;
  /** A public channel's sharing; null for any the bot is not shown as one. */
  publicChannel(channel: {
    workspaceId: string;
    agentId: string;
    channelId: string;
  }): Promise<{ sharing: SlackChannelSharing } | null>;
}

/**
 * How a turn's reads stand now: whether any was of a channel other than its
 * own, or it holds what a package update closed to guests says, which what is
 * started from the turn is closed to them for, whatever `channels` holds;
 * whether all it read may go where it answers; the channels it read, null when
 * that is not known; and those a search found posts in, for it or for what
 * woke it, null for none.
 */
export type ChannelReadStanding = {
  elsewhere: boolean;
  open: boolean;
  channels: string[] | null;
  found: AnswerChannelsRead | null;
};

const CLOSED: ChannelReadStanding = {
  elsewhere: true,
  open: false,
  channels: null,
  found: null,
};

/** The channels a search found posts in, with when the first was found. */
function foundIn(read: readonly HeldChannelRead[]): AnswerChannelsRead | null {
  const [first, ...rest] = read
    .filter(({ method }) => method === "search")
    .sort((a, b) => a.readAt.getTime() - b.readAt.getTime());
  if (first === undefined) return null;
  return {
    history: [],
    search: [first, ...rest].map(({ channelId, channelName }) => ({
      id: channelId,
      name: channelName,
    })),
    found_at: first.readAt.toISOString(),
  };
}

/** Why a read is not made; the two left out are of one that was. */
export type ChannelReadGateRefusal = Exclude<
  ChannelReadRefusal,
  ChannelReadWithheld
>;

export type ChannelReadJudgment =
  | { outcome: "open"; channel: AgentChannel }
  | {
      outcome: "refused";
      reason: ChannelReadGateRefusal;
      /** The channel, when the refusal may name it. */
      channel: { teamId: string; channelId: string } | null;
    };

const refused = (
  reason: ChannelReadGateRefusal,
  channel: { teamId: string; channelId: string } | null = null,
): ChannelReadJudgment => ({
  outcome: "refused",
  reason,
  channel: channel && { teamId: channel.teamId, channelId: channel.channelId },
});

/**
 * Whether a turn may read a channel, and what it read may still go where the
 * turn answers: one judgement, asked before the read, as the turn decides
 * and before its answer is posted. What was read goes only to people who could
 * read it where it was written; who may see a channel is the policy's answer
 * (`conversation.view`).
 */
export function createChannelReadGate(deps: {
  store: Omit<ChannelReadStore, "record" | "historyOf" | "searchOf">;
  authorization: Pick<
    AuthorizationPolicy,
    "authorize" | "conversationViewerOf"
  >;
  audience: ChannelReadAudience;
  /** Whether another organization shares a channel, as of now. */
  sharingNow: ChannelSharingNow;
  /** The same of the turn's own channel; `unbound` when it is not bound. */
  sharingOf: TurnChannelSharingNow;
}) {
  const subjectOf = (
    turn: Pick<ChannelReader, "workspaceId">,
    userId: string,
  ): AuthorizationSubject => ({
    // The policy reads the person again and holds them to what it finds.
    principal: {
      kind: "user",
      id: userId,
      workspace_id: turn.workspaceId,
      role: "member",
      scopes: [],
    },
    actor_user_id: userId,
    surface: { kind: "api" },
  });

  const viewerOf = (
    turn: Pick<ChannelReader, "workspaceId" | "agentId">,
    userId: string,
  ) =>
    conversationViewerFor(
      deps.authorization,
      { subject: subjectOf(turn, userId), ownerId: turn.workspaceId },
      [turn.agentId],
    );

  // The person uses the agent and is held to no channel, as a guest is.
  const seesPublic = ({ agentIds, guest }: ConversationViewer) =>
    agentIds.length > 0 && guest === undefined;

  async function mayView(
    turn: ChannelReader,
    userId: string,
    channel: AgentChannel,
  ): Promise<boolean> {
    // With no conversation there the policy has nothing to answer of.
    if (channel.conversationId === null) return false;
    const decision = await deps.authorization.authorize({
      subject: subjectOf(turn, userId),
      action: "conversation.view",
      resource: {
        kind: "conversation",
        id: channel.conversationId,
        owner_scope: turn.workspaceId,
      },
      request_id: randomUUID(),
    });
    return decision.outcome === "allow";
  }

  /**
   * Whether a guest or another organization reads where the turn answers, or
   * may. A DM is its own person's, and a team's talk its people's alone.
   */
  async function outsidersMayRead(turn: ChannelReader): Promise<boolean> {
    const { place, installationId } = turn;
    if (place.kind !== "channel") return false;
    if (installationId === null) return true;
    if ((await deps.sharingOf(turn, "recall")) !== "internal") return true;
    const outsiders = await deps.audience.outsidersIn({
      workspaceId: turn.workspaceId,
      agentId: turn.agentId,
      installationId,
      teamId: place.teamId,
      channelId: place.channelId,
    });
    return outsiders !== "absent";
  }

  /** `channelId` null: none by the name asked, told as one not to be seen. */
  async function judge(
    turn: ChannelReader,
    channelId: string | null,
  ): Promise<ChannelReadJudgment> {
    const { workspaceId, agentId, place, requester } = turn;
    // The agent's own turn reads for the channel it answers in alone.
    const userId = requester.kind === "user" ? requester.id : null;
    const hidden = refused(
      place.kind === "channel" ? "private_elsewhere" : "not_found",
    );
    if (channelId === null) return hidden;
    if (userId === null && requester.kind !== "agent") return hidden;
    const viewer = userId === null ? null : await viewerOf(turn, userId);
    const channel = await deps.store.agentChannel({ turn, channelId, viewer });
    if (channel === null) {
      // A guest is not told of a public channel they may not be in.
      if (viewer !== null && !seesPublic(viewer)) return hidden;
      const found = await deps.audience.publicChannel({
        workspaceId,
        agentId,
        channelId,
      });
      if (found?.sharing !== "internal") return hidden;
      const teamId = await deps.store.teamOf(turn);
      return teamId === null
        ? hidden
        : refused("not_in_channel", { teamId, channelId });
    }
    const here = place.kind === "channel" && place.channelId === channelId;
    // Told elsewhere only in the DM of a person in it, and in a channel said
    // before anyone is looked up: being in it changes nothing there.
    if (
      channel.private &&
      !here &&
      (place.kind !== "dm" || !channel.joined || userId === null)
    ) {
      return hidden;
    }
    // Whose membership counts is asked of the policy one channel at a time:
    // `seen` is read from the cached member lists alone.
    if (
      userId !== null &&
      !(channel.private || viewer?.guest
        ? await mayView(turn, userId, channel)
        : channel.seen)
    ) {
      return hidden;
    }
    // Answered where it was written, it is told to no one new.
    if (!here && (await outsidersMayRead(turn))) {
      return refused("outsiders_here", channel);
    }
    if (!channel.joined) return refused("not_in_channel", channel);
    if (!channel.on) return refused("channel_off", channel);
    const sharing = await deps.sharingNow(
      { workspaceId, agentId, ...channel },
      "recall",
    );
    if (sharing === "internal") return { outcome: "open", channel };
    return refused(
      sharing === null ? "sharing_unconfirmed" : "external_shared",
      channel,
    );
  }

  /**
   * Why the turn may search no public channel; null when it may. Only a
   * person's own turn does, never a guest's, and not where a guest or another
   * organization reads, though what is found was posted there.
   */
  async function searchRefusal(
    turn: ChannelReader,
  ): Promise<"search_off" | "outsiders_here" | null> {
    const { requester } = turn;
    if (
      requester.kind !== "user" ||
      !seesPublic(await viewerOf(turn, requester.id))
    ) {
      return "search_off";
    }
    return (await outsidersMayRead(turn)) ? "outsiders_here" : null;
  }

  /**
   * Why a channel's posts may not be taken from a search, whether the agent
   * is in it or not; null when they may. `channelId` null: none by the name.
   */
  async function foundRefusal(
    turn: ChannelReader,
    channelId: string | null,
  ): Promise<ChannelReadGateRefusal | null> {
    const hidden =
      turn.place.kind === "channel" ? "private_elsewhere" : "not_found";
    if (channelId === null) return hidden;
    const { workspaceId, agentId } = turn;
    const [channel, now] = await Promise.all([
      deps.store.agentChannel({ turn, channelId, viewer: null }),
      deps.audience.publicChannel({ workspaceId, agentId, channelId }),
    ]);
    // Null too when Slack did not say: not known to be public, not told of.
    if (now === null || channel?.private === true) return hidden;
    if (channel?.on === false) return "channel_off";
    return now.sharing === "internal" ? null : "external_shared";
  }

  /**
   * Judges again all the turn read, of its own channel and of others, and
   * what it was told of the agent's other work.
   */
  async function judgeAgain(
    turnId: ConversationTurnId,
    read: HeldChannelRead[] | ChannelReadWithheld,
  ): Promise<ChannelReadStanding> {
    if (typeof read === "string") return CLOSED;
    const works = await deps.store.worksRead(turnId);
    if (read.length === 0 && works === null) {
      return { elsewhere: false, open: true, channels: [], found: null };
    }
    const turn = await deps.store.turnOf(turnId);
    if (turn === null) return CLOSED;
    const { place } = turn;
    const channels =
      works?.channels === null
        ? null
        : [
            ...new Set([
              ...read.map(({ channelId }) => channelId),
              ...(works?.channels ?? []),
            ]),
          ];
    const stands = await Promise.all([
      // Told for those who read here then: nobody from outside may since.
      works === null || !(await outsidersMayRead(turn)),
      read.some(({ method }) => method === "search")
        ? searchRefusal(turn).then((refusal) => refusal === null)
        : true,
      ...read.map(async ({ channelId, method }) =>
        method === "search"
          ? (await foundRefusal(turn, channelId)) === null
          : (await judge(turn, channelId)).outcome === "open",
      ),
    ]);
    return {
      elsewhere:
        channels === null ||
        channels.some(
          (channelId) =>
            place.kind !== "channel" || place.channelId !== channelId,
        ),
      open: stands.every(Boolean),
      channels,
      found: foundIn(read),
    };
  }

  /**
   * Whether what was read in one of `channels` may be told in `to` now: in a
   * channel only members read, any that is public or the same one; in a
   * person's DM, any they could read where it was written. `unknown` when
   * Slack does not say.
   */
  async function mayTell(
    to: Pick<ChannelReader, "workspaceId" | "agentId" | "installationId"> & {
      channelId: string;
      /** The DM's person; null in a channel. */
      person: {
        userId: string;
        isIn(channelId: string): Promise<ChannelMembership>;
      } | null;
    },
    channels: readonly string[],
  ): Promise<"yes" | "no" | "unknown"> {
    const { person } = to;
    if (person && !seesPublic(await viewerOf(to, person.userId))) return "no";
    const told = await Promise.all(
      channels.map(async (channelId) => {
        if (channelId === to.channelId) return "yes";
        const channel = await deps.store.agentChannel({
          turn: to,
          channelId,
          viewer: null,
        });
        // The stored kind counts only for a channel the agent is in now.
        if (!channel?.joined) {
          const found = await deps.audience.publicChannel({ ...to, channelId });
          return found === null ? "unknown" : "yes";
        }
        if (!channel.private) return "yes";
        if (person === null) return "no";
        const membership = await person.isIn(channelId);
        return membership === "unconfirmed"
          ? "unknown"
          : membership === "member"
            ? "yes"
            : "no";
      }),
    );
    if (told.includes("no")) return "no";
    return told.includes("unknown") ? "unknown" : "yes";
  }

  return {
    judge,
    searchRefusal,
    foundRefusal,
    mayTell,
    /**
     * Whether someone from outside the company may read what the turn answers
     * now; true when that cannot be told.
     */
    async outsidersRead(turnId: ConversationTurnId): Promise<boolean> {
      const turn = await deps.store.turnOf(turnId);
      return turn === null || (await outsidersMayRead(turn));
    },
    /**
     * Whether what the turn left may be handed to a task opened now. It keeps
     * nothing: the turn's words stand as they are. What cannot be told is
     * `CLOSED`, as is a turn whose reads cannot be read.
     */
    async standing(turnId: ConversationTurnId): Promise<ChannelReadStanding> {
      try {
        const stands = await judgeAgain(
          turnId,
          await deps.store.channelsRead(turnId),
        );
        const before = await deps.store.foundBefore(turnId);
        const found = withFoundBefore(stands.found, before);
        const updates = await deps.store.updatesTold(turnId);
        if (updates === null) return { ...stands, found };
        return {
          ...stands,
          elsewhere: true,
          channels:
            stands.channels === null || updates.channels === null
              ? null
              : [...new Set([...stands.channels, ...updates.channels])],
          found,
        };
      } catch {
        return CLOSED;
      }
    },
    /**
     * Judges again all the turn read of other channels and was told of other
     * work, and how long ago it searched. Null while its words may go where
     * the turn answers; else they are withheld, and this is what is said in
     * their place, with the reason kept. Once withheld, always so, for the
     * same reason.
     */
    async recheck(turnId: ConversationTurnId): Promise<{
      text: string;
      locale: UserLocale;
      reason: string;
    } | null> {
      const read = await deps.store.channelsRead(turnId);
      let why: ChannelReadWithheld;
      if (typeof read === "string") why = read;
      else if (
        read.some(
          ({ method, ageMs }) =>
            method === "search" && ageMs >= SEARCH_ANSWER_WITHIN_MS,
        )
      ) {
        why = "answer_late";
      } else if ((await judgeAgain(turnId, read)).open) return null;
      else why = "withheld";
      const locale = await deps.store.localeOf(turnId);
      const { reason, text } = NOT_POSTED[why];
      const said = { text: text[locale], reason };
      await deps.store.withhold(turnId, why, said);
      return { ...said, locale };
    },
  };
}
export type ChannelReadGate = ReturnType<typeof createChannelReadGate>;
