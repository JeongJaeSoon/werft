import {
  SLACK_INTERACTION_ACTIONS,
  type SlackEphemeralBlockActionsPayload,
  slackNoticeSaid,
} from "@werft-ai/contracts";
import type { CodeChannelStore } from "@werft-ai/platform";
import { MCP_ASK_CHOICE_ACTIONS } from "./slack-account-ask.ts";
import { alonePressInCodeChannel } from "./slack-code-channel-events.ts";
import {
  createEmojiPickPress,
  isEmojiPick,
  type SlackEmojiPicker,
} from "./slack-emoji-pick.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import { isOwnerCardAction } from "./slack-owner-card.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";

type AlonePress = (
  agentId: string,
  app: PressApp,
  payload: SlackEphemeralBlockActionsPayload,
) => Promise<SlackInteractionOutcome>;

/** Whether a button is of a question that goes by direct message too. */
export const goesByDm = (action: string) =>
  isEmojiPick(action) ||
  MCP_ASK_CHOICE_ACTIONS.has(action) ||
  action === SLACK_INTERACTION_ACTIONS.threadPostAllow ||
  action === SLACK_INTERACTION_ACTIONS.threadPostDeny;

/** A button an earlier release sent: its presser is told where to hide now. */
const createHidePress =
  (host: PressHost): AlonePress =>
  async (agentId, app, { team, user, channel, container }) => {
    const input = {
      teamId: team.id,
      userId: user.id,
      channelId: channel.id,
      threadTs: container.thread_ts ?? container.message_ts,
    };
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      await host.tell(
        { agentId, ...app, ...input, botToken, locale },
        slackNoticeSaid(locale, { message: "hideInConsole" }),
      );
      host.handled(agentId, host.ok("hide:hideInConsole"));
    });
    return host.ok("accepted");
  };

/**
 * A press on a message one person alone sees, or on its copy in their direct
 * messages, by the button pressed.
 */
export function createAlonePress(
  host: PressHost,
  deps: Parameters<typeof createEmojiPickPress>[1] & {
    emoji?: SlackEmojiPicker;
    codeChannels?: Pick<CodeChannelStore, "isOpen">;
    /** A card of the person's own session. */
    ownerCard: AlonePress;
    /** All of the request such a card cut. */
    seeAll: AlonePress;
    /** The question about their own account. */
    accountAsk: AlonePress;
    /** The card about an address the session was refused. */
    addressAsk: AlonePress;
  },
): AlonePress {
  const hide = createHidePress(host);
  const emoji = createEmojiPickPress(host, deps);
  return async (agentId, app, payload) => {
    const action = payload.actions[0]?.action_id ?? "";
    if (
      action === SLACK_INTERACTION_ACTIONS.hideRequest ||
      action === SLACK_INTERACTION_ACTIONS.hideWithdraw
    ) {
      return hide(agentId, app, payload);
    }
    if (isEmojiPick(action)) return emoji(agentId, app, payload);
    if (action === SLACK_INTERACTION_ACTIONS.addressAsk) {
      return deps.addressAsk(agentId, app, payload);
    }
    const press =
      action === SLACK_INTERACTION_ACTIONS.permissionSeeAll
        ? deps.seeAll
        : isOwnerCardAction(action)
          ? deps.ownerCard
          : deps.accountAsk;
    return press(
      agentId,
      app,
      await alonePressInCodeChannel(deps, app, payload),
    );
  };
}
