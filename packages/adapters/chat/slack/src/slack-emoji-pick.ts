import {
  SLACK_EMOJI_ASK_NAMES,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackEmojiPickValue,
  type SlackEphemeralBlockActionsPayload,
  slackEmojiPickValueSchema,
} from "@werft-ai/contracts";
import type { SurfaceInboundEventStore } from "@werft-ai/platform";
import type { SlackEmojiAsks, SlackEmojiCandidate } from "./slack-emoji-ask.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";

export type SlackEmojiPicker = {
  asks: {
    agentsIn(
      input: Parameters<SlackEmojiAsks["agentsIn"]>[0],
    ): Promise<(SlackEmojiCandidate & { slackAppId: string; appId: string })[]>;
  };
  inbox: Pick<SurfaceInboundEventStore, "record">;
  /** Takes the question away, by the address Slack gave with the press. */
  remove(responseUrl: string): Promise<void>;
};

/** Slack's own host, where a press's answer goes. */
const SLACK_RESPONSE_ORIGIN = "https://hooks.slack.com";

/**
 * Takes away a message one person alone sees, at the address its press came
 * with: Slack's, or `apiUrl`'s own where a stand-in for Slack is set. No token
 * goes with it.
 */
export function createSlackAnswerRemover(options: {
  apiUrl: string;
  fetch?: typeof fetch;
}): SlackEmojiPicker["remove"] {
  const send = options.fetch ?? fetch;
  const allowed = new Set([
    SLACK_RESPONSE_ORIGIN,
    new URL(options.apiUrl).origin,
  ]);
  return async (responseUrl) => {
    const url = URL.parse(responseUrl);
    if (url === null || !allowed.has(url.origin)) {
      throw new Error("Not an address of Slack's");
    }
    const answer = await send(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ delete_original: true }),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    await answer.body?.cancel();
    if (!answer.ok) throw new Error(`Slack answered ${answer.status}`);
  };
}

/** Whether a press is of a button naming the agent an emoji is for. */
export const isEmojiPick = (actionId: string) =>
  actionId.startsWith(`${SLACK_INTERACTION_ACTIONS.emojiPick}:`);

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
    payload: SlackEphemeralBlockActionsPayload,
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
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      const tell = (message: "noAgentHere" | "failed") =>
        host.tell(pressed, SLACK_NOTICE_MESSAGES[locale][message]);
      let result = "taken";
      try {
        const chosen = (
          await emoji.asks.agentsIn({
            workspaceId: app.workspaceId,
            teamId: input.teamId,
            channelId: input.channelId,
            threadTs: input.threadTs || value.p,
            self: agentId,
          })
        ).find((one) => one.agentId === value.a && one.callable);
        if (chosen === undefined) {
          await tell("noAgentHere");
          result = "gone";
        } else {
          await emoji.inbox.record({
            workspaceId: app.workspaceId,
            agentId: chosen.agentId,
            slackAppId: chosen.slackAppId,
            teamId: input.teamId,
            appId: chosen.appId,
            // A press again is the same pick.
            eventId: `pick:${chosen.agentId}:${value.p}:${value.e}:${value.t}`,
            eventType: "reaction_added",
            eventSubtype: null,
            eventTime: null,
            status: "received",
            conversationKey: `${chosen.slackAppId}:${input.channelId}:${value.p}`,
            payload: {
              type: "event_callback",
              team_id: input.teamId,
              api_app_id: chosen.appId,
              event: {
                type: "reaction_added",
                user: input.userId,
                reaction: SLACK_EMOJI_ASK_NAMES[value.e],
                item: {
                  type: "message",
                  channel: input.channelId,
                  ts: value.p,
                },
                event_ts: value.t,
                picked: true,
              },
            },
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
        if (payload.response_url !== undefined) {
          await emoji.remove(payload.response_url);
        }
      } catch (error) {
        host.failed(pressed, error);
      }
      host.handled(agentId, host.ok(`emoji_pick:${result}`));
    });
    return host.ok("accepted");
  };
}
