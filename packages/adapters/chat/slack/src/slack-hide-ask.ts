import {
  CONVERSATION_HIDE_REASON_VALUES,
  type ConversationHideReason,
  SLACK_INTERACTION_ACTIONS,
  type SlackEphemeralBlockActionsPayload,
  type SlackNotice,
  slackHideRequestValueSchema,
  slackNoticeSaid,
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
  withdraw: string;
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
    withdraw: "부탁 취소",
  },
  ja: {
    reason: "理由を選ぶ（任意）",
    reasons: {
      sensitive: "個人情報や秘密の値が含まれている",
      mistake: "誤って作成した会話",
      other: "その他",
    },
    ask: "非表示を依頼",
    withdraw: "依頼を取り消す",
  },
  en: {
    reason: "Choose a reason (optional)",
    reasons: {
      sensitive: "Holds personal data or a secret",
      mistake: "Started by mistake",
      other: "Other",
    },
    ask: "Ask to hide",
    withdraw: "Cancel request",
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

/**
 * What a line about hiding is shown as when it holds a button: the question,
 * and that a request waits, with the one that takes it back.
 */
export function slackHideBlocks(
  locale: UserLocale,
  notice: SlackNotice,
  threadTs: string,
): unknown[] | undefined {
  switch (notice.message) {
    case "hideAsk":
      return slackHideAskBlocks(locale, threadTs);
    case "hideAsked":
    case "hideAlreadyAsked":
      return [
        { type: "section", text: plain(slackNoticeText(locale, notice)) },
        {
          type: "actions",
          elements: [
            button(
              COPY[locale].withdraw,
              SLACK_INTERACTION_ACTIONS.hideWithdraw,
              JSON.stringify({ t: threadTs }),
            ),
          ],
        },
      ];
    default:
      return undefined;
  }
}

export type HideAskDeps = Parameters<typeof authorizeSlackInput>[0] & {
  hides: Pick<ConversationHideAsks, "toldOf" | "ask" | "withdrawAt">;
  connectUrl: string;
};

type Asked = {
  event: SlackInput["event"];
  user: SlackInput["user"];
  channelId: string;
  threadTs: string;
};
type Asker = { workspaceId: string; userId: string; ref: HidingRef };

/**
 * Who the person is in the thread, judged as their message there would be, or
 * what they alone are told instead, null for nothing.
 */
async function slackHideCaller(deps: HideAskDeps, asked: Asked) {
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
  return { asker, caller: slackCallerOf(decided, requestId) };
}

/**
 * Whether the person may ask that the thread's conversation be hidden: who
 * they ask as, if they started it, or what they are told instead.
 */
export async function slackHideAsker(
  deps: HideAskDeps,
  asked: Asked,
): Promise<{ told: SlackNotice | null } | { asker: Asker }> {
  const judged = await slackHideCaller(deps, asked);
  if ("told" in judged) return judged;
  const { asker, caller } = judged;
  const { mayAsk, request, inCodeChannel, hidden } = await deps.hides.toldOf({
    ...asker,
    ...(await viewerFor(deps.authorization, caller)),
  });
  if (mayAsk && request === null) return { asker };
  if (mayAsk) return { told: { message: "hideAlreadyAsked" } };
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

type HidePressDeps = Omit<HideAskDeps, "hides"> & {
  hides?: HideAskDeps["hides"];
  slack: Pick<SlackBotApi, "userInfo">;
};

/**
 * A press of a button about hiding, whose value names its thread: `settle`
 * answers what its presser alone is told, `failed` when it cannot.
 */
function createThreadPress(
  host: PressHost,
  deps: HidePressDeps,
  failed: SlackNotice,
  settle: (
    deps: HideAskDeps,
    asked: Asked,
    payload: SlackEphemeralBlockActionsPayload,
  ) => Promise<SlackNotice | null>,
) {
  return async function press(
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
      let told: SlackNotice | null = failed;
      try {
        told = await settle(
          { ...deps, hides },
          {
            event: { appId: app.appId, teamId: input.teamId, agentId },
            user: await deps.slack.userInfo(botToken, input.userId),
            channelId: input.channelId,
            threadTs,
          },
          payload,
        );
      } catch (error) {
        host.failed(pressed, error);
      }
      if (told !== null) {
        await host.tell(
          pressed,
          slackNoticeSaid(locale, told),
          told.link_url,
          slackHideBlocks(locale, told, threadTs),
        );
      }
      host.handled(agentId, host.ok(`hide:${told?.message ?? "dropped"}`));
    });
    return host.ok("accepted");
  };
}

/**
 * [Ask to hide] pressed: its presser is judged again, whoever the card was
 * shown to, then their request goes to the owners and they alone are told.
 */
export const createHidePress = (host: PressHost, deps: HidePressDeps) =>
  createThreadPress(
    host,
    deps,
    { message: "hideFailed" },
    async (held, asked, { state }) => {
      const judged = await slackHideAsker(held, asked);
      if ("told" in judged) return judged.told;
      const sent = await held.hides.ask({
        ...judged.asker,
        reason: reasonOf(state),
        requestId: crypto.randomUUID(),
      });
      return { message: sent === null ? "hideFailed" : "hideAsked" };
    },
  );

const WITHDRAWN = {
  withdrawn: "hideWithdrawn",
  cancelled: "hideWithdrawnBefore",
  hidden: "hideDoneBefore",
  refused: "hideRefusedBefore",
} as const;

/**
 * [Cancel request] pressed: the presser's own request that waits for the
 * thread's conversation is taken back; one settled before says how it went.
 */
export const createHideWithdrawPress = (host: PressHost, deps: HidePressDeps) =>
  createThreadPress(
    host,
    deps,
    { message: "hideWithdrawFailed" },
    async (held, asked) => {
      const judged = await slackHideCaller(held, asked);
      if ("told" in judged) return judged.told;
      const went = await held.hides.withdrawAt(judged.asker);
      return {
        message: went === null ? "hideWithdrawFailed" : WITHDRAWN[went],
      };
    },
  );
