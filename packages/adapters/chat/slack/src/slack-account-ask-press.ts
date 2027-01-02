import {
  isChannelThread,
  type SlackEphemeralBlockActionsPayload,
  slackNoticeSaid,
  slackOwnAccountText,
} from "@werft-ai/contracts";
import type {
  LinkedAccountStore,
  McpAccountAskStore,
} from "@werft-ai/platform";
import {
  judgeMcpAskPress,
  MCP_ASK_CHOICE_ACTIONS,
  MCP_ASK_PRESS_NOTICES,
  MCP_ASK_TAKEN,
  type McpAskPress,
} from "./slack-account-ask.ts";
import type { CloseCard } from "./slack-close-card.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import { escapeMrkdwn, mention } from "./slack-prompts.ts";

export type McpAsks = {
  store: Pick<McpAccountAskStore, "forPress" | "choose">;
  /**
   * Does what the person chose. Safe to call again: a press whose process
   * stopped here is taken up by the next pass over the questions chosen.
   */
  carryOut(askId: string): Promise<void>;
};

/**
 * A button of the account question its requester alone sees: answered at once,
 * then judged against the stored question. One that is taken leaves a line in
 * the card's place; for any other the presser is told why.
 */
export function createMcpAskPress(
  host: PressHost,
  deps: {
    mcpAsks?: McpAsks;
    links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
    closeCard: CloseCard;
  },
) {
  return async function pressMcpAsk(
    agentId: string,
    app: PressApp,
    payload: SlackEphemeralBlockActionsPayload,
  ): Promise<SlackInteractionOutcome> {
    const [action] = payload.actions;
    if (action === undefined || !MCP_ASK_CHOICE_ACTIONS.has(action.action_id)) {
      return host.ok("ignored");
    }
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.container.thread_ts ?? payload.container.message_ts,
    };
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      let press: McpAskPress;
      try {
        press = await judgeMcpAskPress(
          { asks: deps.mcpAsks?.store, links: deps.links },
          {
            agentId,
            workspaceId: app.workspaceId,
            teamId: input.teamId,
            slackUserId: input.userId,
            channelId: input.channelId,
            value: action.value,
          },
        );
      } catch (error) {
        host.failed(pressed, error);
        press = { result: "unavailable" };
      }
      if (press.result === "chosen") {
        const card =
          press.channelId === input.channelId
            ? pressed
            : { ...pressed, askedIn: press.channelId };
        await deps.closeCard(card, payload.response_url, {
          tells: "account.chosen",
          text: slackOwnAccountText(
            locale,
            MCP_ASK_TAKEN[press.choice],
            {
              name: mention(input.userId),
              server: escapeMrkdwn(press.serverName),
            },
            isChannelThread(input.threadTs),
          ),
        });
        try {
          await deps.mcpAsks?.carryOut(press.askId);
        } catch (error) {
          host.failed(pressed, error);
        }
      } else {
        const told = MCP_ASK_PRESS_NOTICES[press.result];
        await host.tell(pressed, slackNoticeSaid(locale, { message: told }));
      }
      host.handled(agentId, host.ok(`mcp_ask:${press.result}`));
    });
    return host.ok("accepted");
  };
}
