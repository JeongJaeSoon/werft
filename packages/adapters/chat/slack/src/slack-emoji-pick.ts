import {
  SLACK_EMOJI_ASK_NAMES,
  SLACK_INTERACTION_ACTIONS,
  type SlackEmojiAsk,
  type SlackEmojiPickValue,
  type SlackEphemeralBlockActionsPayload,
  slackEmojiPickValueSchema,
  slackNoticeSaid,
} from "@werft-ai/contracts";
import type { SurfaceInboundEventStore } from "@werft-ai/platform";
import type {
  SlackBotApi,
  SlackBotSender,
  SlackDirectMessageApi,
} from "./slack-config-api.ts";
import type { SlackEmojiAsks, SlackEmojiCandidate } from "./slack-emoji-ask.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";

export type SlackEmojiPicker = {
  asks: {
    agentsIn(
      input: Parameters<SlackEmojiAsks["agentsIn"]>[0],
    ): Promise<(SlackEmojiCandidate & { slackAppId: string; appId: string })[]>;
    /** Ends the question's direct message; its ts where it went. */
    answered(dedupeKey: string): Promise<string | null>;
  };
  inbox: Pick<SurfaceInboundEventStore, "record">;
  /** Answers at the address Slack gave with a press, seen by its person alone. */
  answer(
    responseUrl: string,
    message: Readonly<Record<string, unknown>>,
  ): Promise<void>;
  slack: Pick<SlackBotApi, "channelKind"> &
    Pick<SlackDirectMessageApi, "openDirectMessage"> &
    Pick<SlackBotSender, "deleteMessage">;
};

/** Slack's own host, where a press's answer goes. */
const SLACK_RESPONSE_ORIGIN = "https://hooks.slack.com";

/**
 * Answers a press at the address it came with: Slack's, or `apiUrl`'s own where
 * a stand-in for Slack is set. No token goes with it.
 */
export function createSlackPressAnswer(options: {
  apiUrl: string;
  fetch?: typeof fetch;
}): SlackEmojiPicker["answer"] {
  const send = options.fetch ?? fetch;
  const allowed = new Set([
    SLACK_RESPONSE_ORIGIN,
    new URL(options.apiUrl).origin,
  ]);
  return async (responseUrl, message) => {
    const url = URL.parse(responseUrl);
    if (url === null || !allowed.has(url.origin)) {
      throw new Error("Not an address of Slack's");
    }
    const answer = await send(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(message),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    await answer.body?.cancel();
    if (!answer.ok) throw new Error(`Slack answered ${answer.status}`);
  };
}

/**
 * An ask of one agent, kept as the emoji Slack would have told it of: judged,
 * read and counted as that one is.
 */
export function recordEmojiAsk(
  inbox: SlackEmojiPicker["inbox"],
  ask: {
    workspaceId: string;
    agentId: string;
    slackAppId: string;
    appId: string;
    teamId: string;
    channelId: string;
    userId: string;
    postTs: string;
    ask: SlackEmojiAsk;
    ts: string;
    eventId: string;
    eventTime?: Date;
  },
) {
  return inbox.record({
    workspaceId: ask.workspaceId,
    agentId: ask.agentId,
    slackAppId: ask.slackAppId,
    teamId: ask.teamId,
    appId: ask.appId,
    eventId: ask.eventId,
    eventType: "reaction_added",
    eventSubtype: null,
    eventTime: ask.eventTime ?? null,
    status: "received",
    conversationKey: `${ask.slackAppId}:${ask.channelId}:${ask.postTs}`,
    payload: {
      type: "event_callback",
      team_id: ask.teamId,
      api_app_id: ask.appId,
      event: {
        type: "reaction_added",
        user: ask.userId,
        reaction: SLACK_EMOJI_ASK_NAMES[ask.ask],
        item: { type: "message", channel: ask.channelId, ts: ask.postTs },
        event_ts: ask.ts,
        picked: true,
      },
    },
  });
}

/** The key of the question one emoji of a person's led to. */
export const slackEmojiPickKey = (ask: {
  slackAppId: string;
  channelId: string;
  userId: string;
  value: Pick<SlackEmojiPickValue, "p" | "e" | "t">;
}) =>
  `emoji_pick:${ask.slackAppId}:${ask.channelId}:${ask.userId}:${ask.value.p}:${ask.value.e}:${ask.value.t}`;

/** Whether a press is of a button naming the agent an emoji is for. */
export const isEmojiPick = (actionId: string) =>
  actionId.startsWith(`${SLACK_INTERACTION_ACTIONS.emojiPick}:`);

/** A press on the question, shown to its person alone or sent them by DM. */
export type SlackEmojiPickPress = Pick<
  SlackEphemeralBlockActionsPayload,
  "team" | "user" | "channel" | "actions" | "response_url"
> & { container: { message_ts: string; thread_ts?: string | undefined } };

/**
 * The agent chosen for an emoji's ask: the question goes, and the emoji is
 * handed to that agent as if it alone had been told of it, by the person who
 * chose. The agent is judged in the channel again, not taken off the button.
 */
export function createEmojiPickPress(
  host: PressHost,
  deps: { emoji?: SlackEmojiPicker },
) {
  return async function pressEmojiPick(
    agentId: string,
    app: PressApp,
    payload: SlackEmojiPickPress,
  ): Promise<SlackInteractionOutcome> {
    const { emoji } = deps;
    let value: SlackEmojiPickValue;
    try {
      value = slackEmojiPickValueSchema.parse(
        JSON.parse(payload.actions[0]?.value ?? ""),
      );
    } catch {
      return host.ok("ignored");
    }
    if (emoji === undefined) return host.ok("ignored");
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.container.thread_ts ?? "",
    };
    // Where the message is, which a question in a direct message names.
    const asked =
      value.c === undefined
        ? { channelId: input.channelId, threadTs: input.threadTs }
        : { channelId: value.c, threadTs: value.h ?? "" };
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      const tell = (message: "noAgentHere" | "failed") =>
        host.tell(pressed, slackNoticeSaid(locale, { message }));
      let result = "taken";
      try {
        const chosen = (
          await emoji.asks.agentsIn({
            workspaceId: app.workspaceId,
            teamId: input.teamId,
            channelId: asked.channelId,
            threadTs: asked.threadTs || value.p,
            self: agentId,
          })
        ).find((one) => one.agentId === value.a && one.callable);
        if (chosen === undefined) {
          await tell("noAgentHere");
          result = "gone";
        } else {
          await recordEmojiAsk(emoji.inbox, {
            workspaceId: app.workspaceId,
            agentId: chosen.agentId,
            slackAppId: chosen.slackAppId,
            appId: chosen.appId,
            teamId: input.teamId,
            channelId: asked.channelId,
            userId: input.userId,
            postTs: value.p,
            ask: value.e,
            ts: value.t,
            // A press again is the same pick.
            eventId: `pick:${chosen.agentId}:${value.p}:${value.e}:${value.t}`,
          });
        }
      } catch (error) {
        host.failed(pressed, error);
        await tell("failed");
        host.handled(agentId, host.ok("emoji_pick:failed"));
        return;
      }
      // Asked for already: a question left standing asks for nothing more.
      try {
        const dm = await emoji.asks.answered(
          slackEmojiPickKey({
            slackAppId: app.slackAppId,
            channelId: asked.channelId,
            userId: input.userId,
            value,
          }),
        );
        if (dm !== null && dm !== payload.container.message_ts) {
          await emoji.slack.deleteMessage?.(botToken, {
            channelId: await emoji.slack.openDirectMessage(
              botToken,
              input.userId,
            ),
            ts: dm,
          });
        }
      } catch (error) {
        host.failed(pressed, error);
      }
      try {
        if (payload.response_url !== undefined) {
          await emoji.answer(payload.response_url, { delete_original: true });
        }
      } catch (error) {
        host.failed(pressed, error);
      }
      host.handled(agentId, host.ok(`emoji_pick:${result}`));
    });
    return host.ok("accepted");
  };
}
