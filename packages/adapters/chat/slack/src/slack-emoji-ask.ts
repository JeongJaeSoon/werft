import {
  CONVERSATION_TURN_TEXT_MAX,
  DEFAULT_USER_LOCALE,
  formatSurfaceRef,
  messageTextSchema,
  SLACK_EMOJI_ASK_NOTES,
  SLACK_EMOJI_ASK_SIGNS,
  SLACK_EMOJI_ASK_WORDS,
  SLACK_EMOJI_PICK_QUESTION,
  SLACK_EPHEMERAL_UNREACHABLE,
  SLACK_INTERACTION_ACTIONS,
  type SlackAskRoutine,
  type SlackEmojiAsk,
  type SlackEmojiPickValue,
  slackEmojiMeaning,
  slackScopeSegmentSchema,
  slackTsSchema,
  slackUserKindOf,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type AgentIdentityStore,
  type SurfaceBindingLookup,
  type SurfaceInboundClaim,
  type SurfaceOutboxWriter,
  surfaceDmRow,
} from "@werft-ai/platform";
import { z } from "zod";
import type { SlackAudience } from "./slack-audience.ts";
import type {
  SlackBotApi,
  SlackBotSender,
  SlackThreadApi,
} from "./slack-config-api.ts";
import { agentForSlackEvent } from "./slack-decision.ts";
import { slackEmojiPickKey } from "./slack-emoji-pick.ts";
import { unescapeSlackText } from "./slack-entities.ts";
import {
  SlackInboundDeferred,
  SlackInboundDropped,
  type SlackInboundHandler,
  type SlackInboxLogger,
} from "./slack-inbox.ts";
import type { slackReactedSchema } from "./slack-message-place.ts";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import { slackPermalinkOf } from "./slack-permalink.ts";
import type { SlackPostFile } from "./slack-post-files.ts";
import { button } from "./slack-prompts.ts";
import { slackNamedPost, slackPostSender } from "./slack-sender-name.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

/** An agent an emoji in a channel could be for. */
export type SlackEmojiCandidate = {
  agentId: string;
  name: string;
  /** In use in the channel, so a mention of it is heard. */
  callable: boolean;
  /** Its open work is what the thread is bound to. */
  bound: boolean;
};

export type SlackEmojiAsks = {
  /** The agents Slack tells of the emoji, in one order each of them reads. */
  agentsIn(input: {
    workspaceId: string;
    teamId: string;
    channelId: string;
    threadTs: string;
    self: string;
  }): Promise<SlackEmojiCandidate[]>;
  /** False when one like it on the message became work already. */
  claim(input: {
    workspaceId: string;
    teamId: string;
    channelId: string;
    postTs: string;
    ask: SlackEmojiAsk;
    ts: string;
    agentId: string;
  }): Promise<boolean>;
  /**
   * The last answer the message has, asked for or not, and which post it is;
   * `sending`, one is on its way there. Read once the ask `ts` is claimed.
   */
  answeredBy(input: {
    workspaceId: string;
    teamId: string;
    channelId: string;
    postTs: string;
    ts: string;
    agentId: string;
  }): Promise<{ by: "self" | "other"; ts: string | null } | "sending" | null>;
  /** The routine the agent last drafted in the thread; null for none. */
  routineAt(input: {
    workspaceId: string;
    teamId: string;
    channelId: string;
    threadTs: string;
    agentId: string;
  }): Promise<SlackAskRoutine | null>;
};

/** How soon an ask looks again for an answer on its way to the thread. */
const ANSWER_SENDING_RECHECK_MS = 1_000;

const reactionSchema = z.object({
  type: z.literal("reaction_added"),
  user: z.string().min(1).max(64),
  reaction: z.string(),
  item: z.object({
    type: z.literal("message"),
    channel: slackScopeSegmentSchema,
    ts: slackTsSchema,
  }),
  event_ts: slackTsSchema,
  /** Set by the press or the menu that chose this agent, never by Slack. */
  picked: z.literal(true).optional(),
});

export type SlackReacted = Omit<z.infer<typeof slackReactedSchema>, "files"> & {
  files?: SlackPostFile[] | undefined;
};

const CUT = "\n> …";

/**
 * What an emoji on a message says to the agent: the person's request, then the
 * message apart from it, quoted line by line, as something to read, then
 * whose answer its thread holds and how the routine drafted there stands. The
 * quote is cut to what one turn takes. `at` and `end`: where it is.
 */
export function slackReactedMessage(
  request: string,
  reacted: Pick<
    SlackReacted,
    | "ask"
    | "user"
    | "text"
    | "answered_by"
    | "answer_url"
    | "routine"
    | "locale"
  >,
): { text: string; at: number; end: number } {
  const notes = SLACK_EMOJI_ASK_NOTES[reacted.locale ?? DEFAULT_USER_LOCALE];
  const answered =
    reacted.answered_by === undefined
      ? ""
      : `\n\n${notes.answered[reacted.answered_by]} ${notes.unsettled} ${
          reacted.answer_url === undefined
            ? notes.settled
            : notes.settledAt.replace("{url}", reacted.answer_url)
        }`;
  const routine =
    reacted.routine === undefined
      ? ""
      : `\n\n${notes.routine.replace("{state}", notes.routineStates[reacted.routine])}`;
  const tail = answered + routine;
  const head = `${request}\n\n${notes.about
    .replace("{sign}", SLACK_EMOJI_ASK_SIGNS[reacted.ask])
    .replace("{writer}", `<@${reacted.user}>`)}\n`;
  const quoted = unescapeSlackText(reacted.text)
    .split(/\r\n|[\n\r\u2028\u2029]/u)
    .map((line) => `\n> ${line}`)
    .join("");
  const fits = (text: string) =>
    text.length <= CONVERSATION_TURN_TEXT_MAX &&
    messageTextSchema.safeParse(text).success;
  let kept = quoted;
  while (!fits(head + kept + tail)) {
    // By code points, so no character is cut in two.
    const points = [...kept];
    kept =
      points.slice(0, Math.floor(points.length * 0.9) - CUT.length).join("") +
      CUT;
  }
  return {
    text: head + kept + tail,
    at: head.length,
    end: head.length + kept.length,
  };
}

const BUTTONS_A_BLOCK = 25;

/**
 * The question to whoever put the emoji on, a button per agent. `from`: the
 * channel and thread of the message, for a question asked elsewhere.
 */
export function slackEmojiPickMessage(input: {
  locale: UserLocale;
  ask: SlackEmojiAsk;
  postTs: string;
  ts: string;
  agents: readonly Pick<SlackEmojiCandidate, "agentId" | "name">[];
  from?: { channelId: string; threadTs?: string };
}): { text: string; blocks: unknown[] } {
  const text = SLACK_EMOJI_PICK_QUESTION[input.locale];
  const buttons = input.agents.map((agent, index) => {
    const value: SlackEmojiPickValue = {
      a: agent.agentId,
      p: input.postTs,
      e: input.ask,
      t: input.ts,
      ...(input.from === undefined ? {} : { c: input.from.channelId }),
      ...(input.from?.threadTs === undefined ? {} : { h: input.from.threadTs }),
    };
    return button(
      agent.name,
      // Slack wants each id once in a block.
      `${SLACK_INTERACTION_ACTIONS.emojiPick}:${index}`,
      JSON.stringify(value),
    );
  });
  const rows: unknown[] = [];
  for (let at = 0; at < buttons.length; at += BUTTONS_A_BLOCK) {
    rows.push({
      type: "actions",
      elements: buttons.slice(at, at + BUTTONS_A_BLOCK),
    });
  }
  return {
    text,
    blocks: [...(slackWerftSaid("emoji.pick", text) ?? []), ...rows],
  };
}

/**
 * An emoji a person put on a message to ask an agent for it: read as that
 * person's mention of the agent in the message's thread, so everything a
 * mention is judged by judges it too. Where more than one agent could take it,
 * the person alone is asked which. Every other event goes to `next`.
 */
export function createSlackReactionHandler(deps: {
  agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
  bindings: Pick<SurfaceBindingLookup, "findLiveSlackChannel">;
  asks: SlackEmojiAsks;
  audience: Pick<SlackAudience, "authorUnheardReason">;
  readers: Pick<SurfaceOutboxWriter, "readerLocale">;
  notices: Pick<SlackNoticeSink, "record">;
  outbox: Pick<SurfaceOutboxWriter, "enqueue">;
  slack: Pick<SlackBotApi, "userInfo" | "permalink"> &
    Pick<SlackBotSender, "postEphemeral"> &
    SlackThreadApi;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  logger: SlackInboxLogger;
  next: SlackInboundHandler;
}): SlackInboundHandler {
  return async (claim) => {
    const raw = (claim.payload as { event?: { type?: unknown } }).event;
    if (raw?.type !== "reaction_added") return deps.next(claim);
    const parsed = reactionSchema.safeParse(raw);
    if (!parsed.success) return;
    const event = parsed.data;
    const ask = slackEmojiMeaning(event.reaction);
    if (ask === null || ask === "stop" || ask === "tell") return;
    const ids = { id: claim.id, event_id: claim.eventId };
    const agent = await agentForSlackEvent(deps.agents, {
      appId: claim.appId,
      teamId: claim.teamId,
      agentId: claim.agentId,
    });
    if (agent.status === "dropped") return;
    const { channel: channelId, ts: postTs } = event.item;
    const { workspaceId, agentId } = agent;
    const place = { workspaceId, teamId: claim.teamId, channelId };
    const dm = channelId.startsWith("D");
    const botToken = await deps.botToken(claim.workspaceId, claim.slackAppId);
    if (botToken === null) {
      throw new Error("The Slack app has no bot token stored");
    }
    const localeOf = async () =>
      (await deps.readers.readerLocale({
        workspaceId,
        teamId: claim.teamId,
        surfaceUserId: event.user,
        agentId,
      })) ?? DEFAULT_USER_LOCALE;
    /** The person's emoji as their mention of the agent. */
    const mention = async (post: {
      threadTs?: string;
      reacted?: SlackReacted;
    }) => {
      const words = SLACK_EMOJI_ASK_WORDS[await localeOf()][ask];
      const synthetic: SurfaceInboundClaim = {
        ...claim,
        payload: {
          ...claim.payload,
          event: {
            type: "app_mention",
            channel: channelId,
            ...(dm ? { channel_type: "im" } : {}),
            user: event.user,
            text: `<@${agent.botUserId}> ${words}`,
            ts: event.event_ts,
            thread_ts: post.threadTs ?? postTs,
            ...(post.reacted === undefined ? {} : { reacted: post.reacted }),
          },
        },
      };
      return deps.next(synthetic);
    };
    const tell = (
      message: "noAgentHere" | "emojiPostUnread" | "menuPostByApp",
      post: { threadTs?: string } = {},
    ) =>
      deps.notices.record({
        ...place,
        agentId,
        installationId: agent.installationId,
        slackAppId: claim.slackAppId,
        threadTs: post.threadTs ?? postTs,
        slackUserId: event.user,
        reason: "emoji_ask",
        notice: { message },
        onceKey: `${agent.installationId}:${formatSurfaceRef(channelId, postTs)}:${event.user}:${message}`,
        ...(post.threadTs === undefined && !dm
          ? { aloneInChannel: true as const }
          : {}),
      });
    const agentsAt = (threadTs: string) =>
      deps.asks.agentsIn({
        ...place,
        threadTs,
        self: agentId,
      });
    if (!dm) {
      const live = await deps.bindings.findLiveSlackChannel(
        agent.installationId,
        channelId,
      );
      // Not in use here: the message is not read, and whoever else can be
      // called takes it.
      if (live?.status !== "ready" || live.mode === "off") {
        if (event.picked !== true) {
          const agents = await agentsAt(postTs);
          if (agents.some((one) => one.callable)) return;
          if (agents[0]?.agentId !== agentId) return;
        }
        if (live?.status === "pending_approval") return mention({});
        const user = await deps.slack.userInfo(botToken, event.user);
        if (slackUserKindOf(user, claim.teamId) === "external") return;
        await tell("noAgentHere");
        return;
      }
    }

    const { messages } = await deps.slack.threadReplies(botToken, {
      channelId,
      // Any message of a thread names it; a reply comes with its first one.
      threadTs: postTs,
      limit: 2,
      oldest: postTs,
      latest: postTs,
    });
    const post = messages.find((one) => one.ts === postTs);
    if (post === undefined) {
      deps.logger.info("Slack emoji on a message no longer there", ids);
      return;
    }
    const at: { threadTs?: string } =
      post.threadTs === undefined ? {} : { threadTs: post.threadTs };
    if (post.botId !== undefined || post.user === undefined) {
      // An emoji there is anyone's; an item of the menu asked for an answer.
      if (event.picked === true) await tell("menuPostByApp", at);
      throw new SlackInboundDropped("bot_message");
    }

    if (!dm && event.picked !== true) {
      const agents = await agentsAt(post.threadTs ?? postTs);
      const callable = agents.filter((one) => one.callable);
      const bound = callable.filter((one) => one.bound);
      const could = bound.length > 0 ? bound : callable;
      const [first] = could;
      if (could.length > 1) {
        // One of them asks, for them all.
        if (first?.agentId !== agentId) return;
        const user = await deps.slack.userInfo(botToken, event.user);
        // Anyone else is no one's to ask: a mention of theirs says why.
        if (slackUserKindOf(user, claim.teamId) === "member") {
          const locale = await localeOf();
          // Asked for them all, so under none of their names.
          const post = slackNamedPost(
            (input: Parameters<typeof deps.slack.postEphemeral>[1]) =>
              deps.slack.postEphemeral(botToken, input),
            slackPostSender("werft", null, locale),
          );
          const question = {
            locale,
            ask,
            postTs,
            ts: event.event_ts,
            agents: could,
          };
          const sent = await post({
            channelId,
            userId: event.user,
            threadTs: at.threadTs ?? "",
            ...slackEmojiPickMessage(question),
          });
          const body = sent.body as { ok?: unknown; error?: unknown } | null;
          const shown = sent.httpStatus === 200 && body?.ok === true;
          if (!shown && !SLACK_EPHEMERAL_UNREACHABLE.has(String(body?.error))) {
            throw new Error(
              `Slack did not show the question: ${String(body?.error ?? sent.httpStatus)}`,
            );
          }
          await deps.outbox.enqueue(
            surfaceDmRow(
              {
                workspaceId,
                agentId,
                appId: claim.slackAppId,
                installationId: agent.installationId,
                kind: "notice",
                channelId,
                threadTs: at.threadTs ?? postTs,
                surfaceUserId: event.user,
                sessionId: null,
                sessionLinkId: null,
                body: {
                  tells: "emoji.pick",
                  locale,
                  ...slackEmojiPickMessage({
                    ...question,
                    from: { channelId, ...at },
                  }),
                },
                dedupeKey: slackEmojiPickKey({
                  slackAppId: claim.slackAppId,
                  channelId,
                  userId: event.user,
                  value: { p: postTs, e: ask, t: event.event_ts },
                }),
              },
              shown,
            ),
          );
          return;
        }
      } else if (first?.agentId !== agentId) return;
    }

    const unread = await deps.audience.authorUnheardReason({
      agentId,
      channelId,
      teamId: claim.teamId,
      slackUserId: post.user,
      botToken,
      rateLimitThrows: true,
    });
    // The writer of the message asking about it is judged as any mention.
    if (unread !== null && post.user !== event.user) {
      const user = await deps.slack.userInfo(botToken, event.user);
      if (slackUserKindOf(user, claim.teamId) === "external") return;
      await tell("emojiPostUnread", at);
      return;
    }
    if (
      !(await deps.asks.claim({
        ...place,
        postTs,
        ask,
        ts: event.event_ts,
        agentId,
      }))
    ) {
      deps.logger.info("Slack emoji asks for what is asked already", ids);
      return;
    }
    const answer = await deps.asks.answeredBy({
      ...place,
      postTs,
      ts: event.event_ts,
      agentId,
    });
    // Waited for, so the thread the agent reads holds it.
    if (answer === "sending") {
      throw new SlackInboundDeferred(ANSWER_SENDING_RECHECK_MS);
    }
    const answerUrl =
      answer === null || answer.ts === null
        ? null
        : await slackPermalinkOf(
            deps,
            botToken,
            { channelId, ts: answer.ts },
            ids,
          );
    const routine = await deps.asks.routineAt({
      ...place,
      threadTs: post.threadTs ?? postTs,
      agentId,
    });
    return mention({
      ...at,
      reacted: {
        ask,
        ts: postTs,
        threaded: post.threadTs !== undefined,
        user: post.user,
        text: post.text,
        locale: await localeOf(),
        ...(answer === null ? {} : { answered_by: answer.by }),
        ...(answerUrl === null ? {} : { answer_url: answerUrl }),
        ...(routine === null ? {} : { routine }),
        ...(post.files === undefined ? {} : { files: post.files }),
      },
    });
  };
}
