import {
  SLACK_ASK_MENU,
  SLACK_ASK_MENU_CALLBACKS,
  SLACK_EMOJI_ASK_VALUES,
  SLACK_FEATURES,
  SLACK_NOTICE_MESSAGES,
  type SlackMessageActionPayload,
  type SlackNoticeMessage,
  slackAppCan,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  AgentIdentityStore,
  SurfaceBindingLookup,
} from "@werft-ai/platform";
import { SlackApiError } from "./slack-config-api.ts";
import { agentForSlackEvent } from "./slack-decision.ts";
import { recordEmojiAsk, type SlackEmojiPicker } from "./slack-emoji-pick.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import { slackWerftNoticeEphemeral } from "./slack-outbox-render.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import { SLACK_WERFT_UNNAMED, slackOpenedWith } from "./slack-sender-name.ts";

/** The app's items in a message's ⋯ menu; none while the feature is off. */
export function slackAskMenuItems(
  botScopes: readonly string[],
  locale: UserLocale,
) {
  if (!slackAppCan({ botScopes }, SLACK_FEATURES.quick_asks)) return undefined;
  return SLACK_EMOJI_ASK_VALUES.map((ask) => ({
    ...SLACK_ASK_MENU[locale][ask],
    callback_id: SLACK_ASK_MENU_CALLBACKS[ask],
    type: "message" as const,
  }));
}

/**
 * An item of a message's ⋯ menu: the emoji for the same ask, put on by whoever
 * chose it and for this agent, so everything after is the emoji's own way. Only
 * where the message is comes off the payload; the message is read from Slack.
 * What stops it here is told by the address Slack gave with the choice, since
 * the menu is also in channels the bot is not in.
 */
export function createAskMenuPress(
  host: PressHost,
  deps: {
    emoji?: SlackEmojiPicker;
    agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
    bindings: Pick<SurfaceBindingLookup, "findLiveSlackChannel">;
    now: () => Date;
  },
) {
  return async function pressAskMenu(
    agentId: string,
    app: PressApp,
    payload: SlackMessageActionPayload,
  ): Promise<SlackInteractionOutcome> {
    const { emoji } = deps;
    const ask = SLACK_EMOJI_ASK_VALUES.find(
      (one) => SLACK_ASK_MENU_CALLBACKS[one] === payload.callback_id,
    );
    if (emoji === undefined || ask === undefined) return host.ok("ignored");
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: "",
    };
    const agent = await agentForSlackEvent(deps.agents, {
      appId: app.appId,
      teamId: input.teamId,
      agentId,
    });
    if (agent.status === "dropped") return host.ok("ignored");
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    // The app's own DM alone is one it can look up.
    const inOwnDm = () =>
      emoji.slack.channelKind(botToken, input.channelId).then(
        () => true,
        (error: unknown) => {
          if (error instanceof SlackApiError && error.answered) return false;
          throw error;
        },
      );
    const callable = async () => {
      if (input.channelId.startsWith("D")) return inOwnDm();
      const live = await deps.bindings.findLiveSlackChannel(
        agent.installationId,
        input.channelId,
      );
      // One waiting for its approval says so by the emoji's way.
      return (
        live?.status === "pending_approval" ||
        (live?.status === "ready" && live.mode !== "off")
      );
    };
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      const tell = async (message: SlackNoticeMessage) => {
        if (payload.response_url === undefined) return;
        await emoji
          .answer(payload.response_url, {
            response_type: "ephemeral",
            replace_original: false,
            // An answer to a press goes out as the app, whatever it asks for.
            ...slackOpenedWith(
              slackWerftNoticeEphemeral(
                { text: SLACK_NOTICE_MESSAGES[locale][message], locale },
                input.channelId,
              ),
              SLACK_WERFT_UNNAMED[locale],
            ),
          })
          .catch((error: unknown) => host.failed(pressed, error));
      };
      try {
        if (!(await callable())) {
          await tell("noAgentHere");
          host.handled(agentId, host.ok("ask_menu:gone"));
          return;
        }
        const chosenAt = deps.now();
        const at = chosenAt.getTime();
        await recordEmojiAsk(emoji.inbox, {
          workspaceId: app.workspaceId,
          agentId,
          slackAppId: app.slackAppId,
          appId: app.appId,
          teamId: input.teamId,
          channelId: input.channelId,
          userId: input.userId,
          postTs: payload.message.ts,
          ask,
          // When it was chosen, as Slack writes the time of an emoji.
          ts: `${Math.floor(at / 1000)}.${String((at % 1000) * 1000 + Math.floor(Math.random() * 1000)).padStart(6, "0")}`,
          eventId: `menu:${payload.trigger_id}`,
          eventTime: chosenAt,
        });
      } catch (error) {
        host.failed(pressed, error);
        await tell("failed");
        host.handled(agentId, host.ok("ask_menu:failed"));
        return;
      }
      host.handled(agentId, host.ok("ask_menu:taken"));
    });
    return host.ok("accepted");
  };
}
