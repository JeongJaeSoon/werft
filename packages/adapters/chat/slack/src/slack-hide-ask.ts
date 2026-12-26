import {
  CONVERSATION_HIDE_REASON_VALUES,
  type ConversationHideReason,
  SLACK_INTERACTION_ACTIONS,
  type SlackEphemeralBlockActionsPayload,
  type SlackNotice,
  slackHideRequestValueSchema,
  slackNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type ConversationHideAsks,
  type HidingRef,
  viewerFor,
} from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";
import {
  authorizeSlackInput,
  type SlackInput,
  slackCallerOf,
} from "./slack-decision.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { PressApp, PressHost } from "./slack-press-host.ts";
import { button, plain } from "./slack-prompts.ts";

type AskCopy = {
  /** On the select, before a reason is chosen. */
  reason: string;
  reasons: Readonly<Record<ConversationHideReason, string>>;
  ask: string;
};

const COPY: Readonly<Record<UserLocale, AskCopy>> = {
  ko: {
    reason: "이유 고르기(선택)",
    reasons: {
      sensitive: "개인정보나 비밀값이 들어감",
      mistake: "잘못 만든 대화",
      other: "그 밖",
    },
    ask: "숨기기 부탁",
  },
  ja: {
    reason: "理由を選ぶ（任意）",
    reasons: {
      sensitive: "個人情報や秘密の値が含まれている",
      mistake: "誤って作成した会話",
      other: "その他",
    },
    ask: "非表示を依頼",
  },
  en: {
    reason: "Choose a reason (optional)",
    reasons: {
      sensitive: "Holds personal data or a secret",
      mistake: "Started by mistake",
      other: "Other",
    },
    ask: "Ask to hide",
  },
};

/** The card under the question: a reason to choose, and the button that asks. */
export function slackHideAskBlocks(
  locale: UserLocale,
  threadTs: string,
): unknown[] {
  const copy = COPY[locale];
  return [
    {
      type: "section",
      text: plain(slackNoticeText(locale, { message: "hideAsk" })),
    },
    {
      type: "actions",
      elements: [
        {
          type: "static_select",
          action_id: SLACK_INTERACTION_ACTIONS.hideReason,
          placeholder: plain(copy.reason),
          options: CONVERSATION_HIDE_REASON_VALUES.map((value) => ({
            text: plain(copy.reasons[value]),
            value,
          })),
        },
        button(
          copy.ask,
          SLACK_INTERACTION_ACTIONS.hideRequest,
          JSON.stringify({ t: threadTs }),
        ),
      ],
    },
  ];
}

export type HideAskDeps = Parameters<typeof authorizeSlackInput>[0] & {
  hides: Pick<ConversationHideAsks, "toldOf" | "ask">;
  connectUrl: string;
};

/**
 * Whether the person may ask that the thread's conversation be hidden,
 * judged as their message there would be and then as whoever started it: who
 * they ask as, or what they alone are told instead, null for nothing.
 */
export async function slackHideAsker(
  deps: HideAskDeps,
  asked: {
    event: SlackInput["event"];
    user: SlackInput["user"];
    channelId: string;
    threadTs: string;
  },
): Promise<
  | { told: SlackNotice | null }
  | {
      asker: { workspaceId: string; userId: string; ref: HidingRef };
      onConsole: boolean;
    }
> {
  const { channelId, threadTs } = asked;
  const requestId = crypto.randomUUID();
  const decided = await authorizeSlackInput(deps, {
    event: asked.event,
    user: asked.user,
    action: "session.submit",
    channel: { id: channelId, dm: channelId.startsWith("D") },
    resource: { kind: "surface_binding" },
    requestId,
    connectUrl: deps.connectUrl,
  });
  if (decided.status === "dropped") return { told: null };
  const { actorUserId: userId, workspaceId } = decided;
  if (decided.decision.outcome !== "allow" || userId === null) {
    if (decided.decision.reason_code === "error") {
      throw new Error("Slack hide request decision failed");
    }
    return { told: decided.notice };
  }
  const asker = {
    workspaceId,
    userId,
    ref: { by: "slack", channelId, ts: threadTs, threadTs } as const,
  };
  const { mayAsk, request, onConsole, inCodeChannel, hidden } =
    await deps.hides.toldOf({
      ...asker,
      ...(await viewerFor(
        deps.authorization,
        slackCallerOf(decided, requestId),
      )),
    });
  if (mayAsk && request === null) return { asker, onConsole };
  if (mayAsk) {
    return {
      told: {
        message: onConsole ? "hideAlreadyAsked" : "hideAlreadyAskedNoPage",
      },
    };
  }
  if (hidden !== null) return { told: { message: "hideFailed" } };
  return {
    told: {
      message: inCodeChannel ? "hideNotYoursInCodeChannel" : "hideNotYours",
    },
  };
}

/** The reason chosen on the card when its button was pressed. */
function reasonOf(
  state: SlackEphemeralBlockActionsPayload["state"],
): ConversationHideReason | null {
  for (const block of Object.values(state?.values ?? {})) {
    const { selected_option: chosen } = (block[
      SLACK_INTERACTION_ACTIONS.hideReason
    ] ?? {}) as { selected_option?: { value?: unknown } | null };
    const reason = CONVERSATION_HIDE_REASON_VALUES.find(
      (value) => value === chosen?.value,
    );
    if (reason !== undefined) return reason;
  }
  return null;
}

/**
 * [Ask to hide] pressed: its presser is judged again, whoever the card was
 * shown to, then their request goes to the admins and they alone are told.
 */
export function createHidePress(
  host: PressHost,
  deps: Omit<HideAskDeps, "hides"> & {
    hides?: HideAskDeps["hides"];
    slack: Pick<SlackBotApi, "userInfo">;
  },
) {
  return async function pressHide(
    agentId: string,
    app: PressApp,
    payload: SlackEphemeralBlockActionsPayload,
  ): Promise<SlackInteractionOutcome> {
    const { hides } = deps;
    let threadTs: string;
    try {
      const value: unknown = JSON.parse(payload.actions[0]?.value ?? "");
      threadTs = slackHideRequestValueSchema.parse(value).t;
    } catch {
      return host.ok("ignored");
    }
    if (hides === undefined) return host.ok("ignored");
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs,
    };
    const botToken = await host.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return host.ok("refused:no_bot_token");
    host.defer(async () => {
      const locale = await host.localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      let told: SlackNotice | null = { message: "hideFailed" };
      try {
        const judged = await slackHideAsker(
          { ...deps, hides },
          {
            event: { appId: app.appId, teamId: input.teamId, agentId },
            user: await deps.slack.userInfo(botToken, input.userId),
            channelId: input.channelId,
            threadTs,
          },
        );
        if ("told" in judged) {
          told = judged.told;
        } else if (
          await hides.ask({
            ...judged.asker,
            reason: reasonOf(payload.state),
            requestId: crypto.randomUUID(),
          })
        ) {
          told = {
            message: judged.onConsole ? "hideAsked" : "hideAskedNoPage",
          };
        }
      } catch (error) {
        host.failed(pressed, error);
      }
      if (told !== null) {
        await host.tell(pressed, slackNoticeText(locale, told), told.link_url);
      }
      host.handled(agentId, host.ok(`hide:${told?.message ?? "dropped"}`));
    });
    return host.ok("accepted");
  };
}
