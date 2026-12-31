import {
  DEFAULT_USER_LOCALE,
  SLACK_HANDOFF_MESSAGES,
  SLACK_NOTICE_MESSAGES,
  SLACK_ROUTINE_PROPOSAL_VIEW_CALLBACK,
  type SlackBlockActionsPayload,
  type SlackNoticeMessage,
  slackProposalValueSchema,
  type UserLocale,
} from "@werft-ai/contracts";
import type { RoutineProposalView } from "@werft-ai/platform";
import { checkedAside } from "@werft-ai/system";
import type { SlackBotApi } from "./slack-config-api.ts";
import { homeLinkButton } from "./slack-home-view.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import { isSafeLink } from "./slack-presentation.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import { plain } from "./slack-prompts.ts";
import type { ProposalPress } from "./slack-proposal-notice.ts";
import {
  slackRoutineDraftBlocks,
  slackRoutineDraftOf,
} from "./slack-routine-proposal.ts";
import {
  type SlackCompanyRules,
  slackMaskedBody,
  slackRowByRules,
} from "./slack-secret-mask.ts";

// Slack's limit on a window's title and buttons.
const LABEL_MAX = 24;

const COPY: Readonly<
  Record<UserLocale, { title: string; refused: string; unlinked: string }>
> = {
  ko: {
    title: "루틴 제안",
    refused: "볼 수 없어요",
    unlinked:
      "Slack 계정을 연결한 사람만 볼 수 있어요. 웹 콘솔에서 Slack 계정을 연결해 주세요",
  },
  ja: {
    title: "ルーティンの提案",
    refused: "表示できません",
    unlinked:
      "Slackアカウントを連携した人だけが表示できます。WebコンソールでSlackアカウントを連携してください",
  },
  en: {
    title: "Routine proposal",
    refused: "You can't view this",
    unlinked:
      "Only someone who linked their Slack account can view this. Link yours in the web console",
  },
};

const NOTICES: Record<
  Exclude<RoutineProposalView["status"], "open" | "refused" | "unlinked">,
  SlackNoticeMessage
> = {
  expired: "proposalExpired",
  already_started: "routineProposalAlreadyStarted",
  unavailable: "proposalUnavailable",
};

const windowOf = (locale: UserLocale, blocks: unknown[]) => ({
  type: "modal",
  title: plain(COPY[locale].title, LABEL_MAX),
  close: plain(SLACK_HANDOFF_MESSAGES[locale].close, LABEL_MAX),
  blocks,
});

const only = (locale: UserLocale, text: string) =>
  windowOf(locale, [{ type: "section", text: plain(text) }]);

/** The draft as the presser may read it; its submit is the card's [Start]. */
async function drawn(
  locale: UserLocale,
  view: RoutineProposalView,
  connectUrl: string,
  rules: { company: SlackCompanyRules | undefined; workspaceId: string },
  at?: { p: string; c: string; m: string; t: string },
) {
  if (view.status === "refused") return only(locale, COPY[locale].refused);
  if (view.status === "unlinked") {
    const label = SLACK_NOTICE_MESSAGES[locale].connectInConsole;
    return windowOf(locale, [
      {
        type: "section",
        text: plain(COPY[locale].unlinked),
        ...(isSafeLink(connectUrl) && {
          accessory: homeLinkButton(label, connectUrl),
        }),
      },
    ]);
  }
  if (view.status !== "open") {
    return only(locale, SLACK_NOTICE_MESSAGES[locale][NOTICES[view.status]]);
  }
  const { body } = await slackRowByRules(rules.company, {
    kind: "routine_proposal",
    workspaceId: rules.workspaceId,
    body: {
      text: view.card.text,
      routine_proposal: view.card.draft,
      locale,
    },
  });
  const { text, routine_proposal = view.card.draft } = await checkedAside(() =>
    slackMaskedBody(body),
  );
  return {
    ...windowOf(
      locale,
      slackRoutineDraftBlocks(locale, text, {
        ...slackRoutineDraftOf(routine_proposal),
        // A member asked to read it, alone.
        saysWhy: true,
        postsAt: view.postsAt,
      }),
    ),
    callback_id: SLACK_ROUTINE_PROPOSAL_VIEW_CALLBACK,
    private_metadata: JSON.stringify(at),
    submit: plain(SLACK_NOTICE_MESSAGES[locale].proposalStart, LABEL_MAX),
  };
}

/** Judges the presser as [Start] does, and hands back the draft to read. */
export type RoutineProposalViewer = {
  view(press: ProposalPress): Promise<RoutineProposalView>;
};

/**
 * [View] on a routine draft's card: a window opened at once, as Slack asks,
 * and filled once the presser is judged. The channel sees nothing of it.
 */
export function createRoutineProposalViewPress(
  host: PressHost,
  deps: {
    routineDrafts?: RoutineProposalViewer;
    company?: SlackCompanyRules;
    /** The web page where a person links their accounts; empty with no console. */
    connectUrl: string;
    slack: Required<Pick<SlackBotApi, "openView" | "updateView">>;
    channelLeftFor(
      agentId: string,
      app: PressApp,
      input: { teamId: string; channelId: string },
    ): Promise<boolean>;
  },
) {
  return async function pressRoutineProposalView(
    agentId: string,
    app: PressApp,
    payload: SlackBlockActionsPayload,
    raw: string | undefined,
  ): Promise<SlackInteractionOutcome> {
    let proposalId: string;
    try {
      proposalId = slackProposalValueSchema.parse(JSON.parse(raw ?? "")).p;
    } catch {
      return host.ok("ignored");
    }
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.message.thread_ts ?? payload.message.ts,
    };
    if (await deps.channelLeftFor(agentId, app, input)) {
      return host.ok("refused:channel_left");
    }
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    // The trigger lasts three seconds: no language is read before it opens.
    const { viewId } = await deps.slack.openView(botToken, {
      triggerId: payload.trigger_id,
      view: only(
        DEFAULT_USER_LOCALE,
        SLACK_HANDOFF_MESSAGES[DEFAULT_USER_LOCALE].loading,
      ),
    });
    host.defer(async () => {
      const at = {
        p: proposalId,
        c: input.channelId,
        m: payload.message.ts,
        t: input.threadTs,
      };
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      const rules = { company: deps.company, workspaceId: app.workspaceId };
      let view: RoutineProposalView = { status: "unavailable" };
      try {
        view =
          (await deps.routineDrafts?.view({
            agentId,
            workspaceId: app.workspaceId,
            slackAppId: app.slackAppId,
            appId: app.appId,
            teamId: input.teamId,
            slackUserId: input.userId,
            channelId: input.channelId,
            threadTs: input.threadTs,
            messageTs: payload.message.ts,
            proposalId,
          })) ?? view;
        await deps.slack.updateView(botToken, {
          viewId,
          view: await drawn(locale, view, deps.connectUrl, rules, at),
        });
      } catch (error) {
        view = { status: "unavailable" };
        host.failed(pressed, error);
        await deps.slack
          .updateView(botToken, {
            viewId,
            view: await drawn(locale, view, deps.connectUrl, rules),
          })
          .catch(() => {});
      }
      host.handled(agentId, host.ok(`routine_proposal_view:${view.status}`));
    });
    return host.ok("view_opened");
  };
}
