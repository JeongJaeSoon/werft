import {
  SLACK_INTERACTION_ACTIONS,
  type SlackHomeActionsPayload,
  type UserLocale,
} from "@werft-ai/contracts";
import { messageOf } from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";
import {
  confirmSlackPerson,
  type SlackPerson,
  type SlackPersonDeps,
} from "./slack-confirmed-person.ts";
import { SLACK_HOME_MESSAGES, slackHomeNoticeView } from "./slack-home-view.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";

/** Who pressed on the Home tab, or in a window over it, and where. */
type HomePressed = PressApp & {
  agentId: string;
  teamId: string;
  userId: string;
  botToken: string;
  locale: UserLocale;
  view: SlackHomeActionsPayload["view"];
  triggerId: string;
};

const HOME_ACTIONS: ReadonlySet<string> = new Set([
  SLACK_INTERACTION_ACTIONS.homeShowAll,
  SLACK_INTERACTION_ACTIONS.homeAnswer,
  SLACK_INTERACTION_ACTIONS.homeStopWork,
  SLACK_INTERACTION_ACTIONS.homeRoutinePause,
  SLACK_INTERACTION_ACTIONS.homeRoutineResume,
  SLACK_INTERACTION_ACTIONS.homeFollowUpStop,
  SLACK_INTERACTION_ACTIONS.homeAccounts,
  SLACK_INTERACTION_ACTIONS.homeUnlink,
]);

/**
 * A button of the Home tab: answered at once, then the presser confirmed as
 * they were for the drawing, whatever the tab showed them. One who is not is
 * told so in a small window, and nothing is read or done for them.
 */
export function createHomePress(
  host: Pick<
    PressHost,
    "ok" | "defer" | "botToken" | "localeOf" | "failed" | "handled"
  >,
  deps: SlackPersonDeps & {
    slack: Required<Pick<SlackBotApi, "openView" | "pushView">>;
    /** The web page where a person links their accounts; empty with no console. */
    connectUrl: string;
  },
) {
  /** Over the tab, or over the window pressed in. */
  const openWindow = (
    pressed: Pick<HomePressed, "view" | "botToken" | "triggerId">,
    view: Record<string, unknown>,
  ) =>
    pressed.view.type === "modal"
      ? deps.slack.pushView(pressed.botToken, {
          triggerId: pressed.triggerId,
          view,
        })
      : deps.slack.openView(pressed.botToken, {
          triggerId: pressed.triggerId,
          view,
        });

  const say = async (pressed: HomePressed, text: string, linkUrl?: string) => {
    try {
      await openWindow(
        pressed,
        slackHomeNoticeView(pressed.locale, text, linkUrl),
      );
    } catch (error) {
      deps.logger.warn("Slack window for a press failed", {
        agent_id: pressed.agentId,
        error: messageOf(error),
      });
    }
  };

  const refuse = (
    pressed: HomePressed,
    kind: Exclude<SlackPerson["kind"], "confirmed">,
  ) => {
    const { refused } = SLACK_HOME_MESSAGES[pressed.locale];
    return kind === "unconfirmed"
      ? say(pressed, refused.unconfirmed)
      : say(pressed, refused.link, deps.connectUrl);
  };

  return async function pressHome(
    agentId: string,
    app: PressApp,
    payload: SlackHomeActionsPayload,
  ): Promise<SlackInteractionOutcome> {
    const [action] = payload.actions;
    if (action === undefined || !HOME_ACTIONS.has(action.action_id)) {
      return host.ok("ignored");
    }
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    const at = { teamId: payload.team.id, userId: payload.user.id };
    host.defer(async () => {
      const pressed: HomePressed = {
        ...app,
        ...at,
        agentId,
        botToken,
        locale: await host.localeOf(agentId, app, at),
        view: payload.view,
        triggerId: payload.trigger_id,
      };
      const person = await confirmSlackPerson(deps, {
        workspaceId: app.workspaceId,
        teamId: at.teamId,
        slackUserId: at.userId,
        botToken,
      });
      if (person.kind !== "confirmed") {
        await refuse(pressed, person.kind);
        host.handled(agentId, host.ok(`home:refused:${person.kind}`));
        return;
      }
      host.handled(agentId, host.ok("home:ignored"));
    });
    return host.ok("accepted");
  };
}
