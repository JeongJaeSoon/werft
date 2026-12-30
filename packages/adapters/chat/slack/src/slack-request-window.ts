import {
  type SlackHomeActionsPayload,
  type SlackInteractionValue,
  type SlackQuestionViewMetadata,
  slackNoticeSaid,
  slackQuestionViewMetadataSchema,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  AskedRequest,
  SurfaceConversationScope,
} from "@werft-ai/platform";
import { checkedAside, maskForReader } from "@werft-ai/system";
import type { SlackBotApi } from "./slack-config-api.ts";
import {
  SLACK_HOME_ANSWER_CALLBACK,
  SLACK_HOME_MESSAGES,
  slackHomeNoticeView,
} from "./slack-home-view.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import { sessionUrl } from "./slack-outbox-render.ts";
import type { Allowed, OwnerCardHelpers } from "./slack-owner-card.ts";
import {
  permissionAnswerOf,
  permissionResultOf,
  type SlackPermissionAnswer,
} from "./slack-permission-press.ts";
import {
  cardGuard,
  type PressApp,
  type Pressed,
  type PressHost,
  type PressPlace,
} from "./slack-press-host.ts";
import { slackAlreadySaid } from "./slack-prompt-said.ts";
import {
  plain,
  SLACK_PROMPT_MESSAGES,
  type SlackPrompt,
  type SlackPromptMessageOptions,
  slackPromptMessage,
} from "./slack-prompts.ts";
import { SLACK_REQUEST_INPUT_MESSAGES } from "./slack-request-input.ts";

/** The window a card opens; the same one over the Home tab has the tab's. */
export const SLACK_REQUEST_CALLBACK = "request.full";

const TITLE_MAX = 24;

/** A permission request whole, answered where it is read. */
export function slackRequestView(
  asked: Extract<SlackPrompt, { kind: "permission" }>,
  metadata: SlackQuestionViewMetadata,
  options: SlackPromptMessageOptions,
): Record<string, unknown> {
  const { locale } = options;
  return {
    type: "modal",
    callback_id:
      metadata.h === true ? SLACK_HOME_ANSWER_CALLBACK : SLACK_REQUEST_CALLBACK,
    private_metadata: JSON.stringify(metadata),
    title: plain(SLACK_REQUEST_INPUT_MESSAGES[locale].windowTitle, TITLE_MAX),
    close: plain(SLACK_HOME_MESSAGES[locale].close, TITLE_MAX),
    blocks: slackPromptMessage(asked, { ...options, inWindow: true }).blocks,
  };
}

type Told = { text?: string; linkUrl?: string | undefined };

/** The press, with what it would tell the presser in the thread kept instead. */
export function toldAside<P extends PressPlace>(pressed: P) {
  const told: Told = {};
  return {
    told,
    there: {
      ...pressed,
      say: async (said: { text: string }, linkUrl?: string) => {
        told.text = said.text;
        told.linkUrl = linkUrl;
      },
    },
  };
}

/**
 * The window's view for one admitted to the request: the request, or only how
 * it ended. `asked` is read once it is known to be open.
 */
export async function requestWindowView(
  { caller, pressed }: Allowed,
  metadata: SlackQuestionViewMetadata,
  from: {
    standing: OwnerCardHelpers["standing"];
    asked(): Promise<AskedRequest | null>;
    scope(): Promise<SurfaceConversationScope | null | undefined>;
    consoleOrigin: string | null;
  },
): Promise<{
  result: "view_filled" | "already";
  view: Record<string, unknown>;
}> {
  const { locale } = pressed;
  const state = await from.standing(caller, { s: metadata.s, r: metadata.r });
  const asked = state === "open" ? await from.asked() : null;
  if (asked?.kind !== "permission") {
    const said = slackAlreadySaid(locale, state);
    return { result: "already", view: slackHomeNoticeView(locale, said.text) };
  }
  const guard = cardGuard(pressed, await from.scope());
  const linkUrl = sessionUrl(from.consoleOrigin, metadata.s, metadata.r);
  const view = await checkedAside(() =>
    slackRequestView(
      { ...maskForReader(asked, locale), sessionId: metadata.s },
      metadata,
      {
        locale,
        requesterSlackUserId: null,
        guard,
        ...(linkUrl === undefined ? {} : { linkUrl }),
      },
    ),
  );
  return { result: "view_filled", view };
}

/** What a button of the window came to, in place of what it answered. */
export const requestAnsweredView = (
  locale: UserLocale,
  result: string,
  answer: SlackPermissionAnswer,
  told: Told,
) => {
  const copy = SLACK_PROMPT_MESSAGES[locale];
  return slackHomeNoticeView(
    locale,
    told.text ??
      (result === "answered"
        ? copy.settled[permissionResultOf(answer)]
        : copy.already.closed),
    told.linkUrl,
  );
};

/** The request the window over the card shows, and the card it was opened on. */
export function requestOfWindow(
  privateMetadata: string,
  value: SlackInteractionValue,
): SlackQuestionViewMetadata | null {
  try {
    const metadata = slackQuestionViewMetadataSchema.parse(
      JSON.parse(privateMetadata),
    );
    return metadata.s === value.s && metadata.r === value.r ? metadata : null;
  } catch {
    return null;
  }
}

/** The card [See all] was pressed on, whether a thread or one person sees it. */
export type CutCard = {
  ts: string;
  /** Where Slack changes a card one person alone sees. */
  responseUrl?: string | undefined;
  admit(pressed: Pressed): Promise<Allowed | { refused: string }>;
  scope: Parameters<typeof requestWindowView>[2]["scope"];
  /** The request had ended: the card is drawn as it stands. */
  over(allowed: Allowed): Promise<unknown>;
};

/** [See all] on a card that cut its request, and the window it opens. */
export function createRequestWindow(
  h: PressHost & {
    slack: Required<Pick<SlackBotApi, "openView" | "updateView">>;
    buttonValue(raw: string | undefined): SlackInteractionValue | null;
    channelLeftFor(
      agentId: string,
      app: PressApp,
      at: PressPlace,
    ): Promise<boolean>;
    standing: OwnerCardHelpers["standing"];
    /** The request as stored; whoever reads it was admitted first. */
    asked(request: {
      sessionId: string;
      requestId: string;
    }): Promise<AskedRequest | null>;
    consoleOrigin(): string | null;
    /** A button of the card `metadata` names, as pressed on the card itself. */
    answer(
      pressed: Pressed,
      metadata: SlackQuestionViewMetadata,
      actionId: string,
      value: SlackInteractionValue,
    ): Promise<string>;
  },
) {
  async function fill(
    pressed: Pressed,
    viewId: string,
    card: CutCard,
    value: SlackInteractionValue,
  ): Promise<string> {
    const { locale } = pressed;
    const { there, told } = toldAside(pressed);
    const show = (view: Record<string, unknown>) =>
      h.slack.updateView(pressed.botToken, { viewId, view });
    try {
      const admitted = await card.admit(there);
      if ("refused" in admitted) {
        const text = told.text ?? SLACK_PROMPT_MESSAGES[locale].unavailable;
        await show(slackHomeNoticeView(locale, text, told.linkUrl));
        return `refused:${admitted.refused}`;
      }
      const { result, view } = await requestWindowView(
        admitted,
        {
          s: value.s,
          r: value.r,
          c: pressed.channelId,
          m: card.ts,
          t: pressed.threadTs,
          ...(card.responseUrl === undefined ? {} : { u: card.responseUrl }),
        },
        {
          standing: h.standing,
          asked: () => h.asked({ sessionId: value.s, requestId: value.r }),
          scope: card.scope,
          consoleOrigin: h.consoleOrigin(),
        },
      );
      await show(view);
      if (result === "already") await card.over(admitted);
      return result;
    } catch (error) {
      h.failed(pressed, error, value);
      const { text } = slackNoticeSaid(locale, { message: "failed" });
      await show(slackHomeNoticeView(locale, text)).catch((again: unknown) =>
        h.failed(pressed, again, value),
      );
      return "failed";
    }
  }

  return {
    /**
     * The trigger lasts three seconds: a window that only says it loads opens
     * before the presser is judged, and what it shows comes after.
     */
    async open(
      agentId: string,
      app: PressApp,
      at: PressPlace,
      press: { triggerId: string | undefined; raw: string | undefined },
      card: (value: SlackInteractionValue) => CutCard,
    ): Promise<SlackInteractionOutcome> {
      const value = h.buttonValue(press.raw);
      const { triggerId } = press;
      if (value === null || triggerId === undefined) return h.ok("ignored");
      if (await h.channelLeftFor(agentId, app, at)) {
        return h.ok("refused:channel_left");
      }
      const botToken = await h.botToken(app.workspaceId, app.slackAppId);
      if (botToken === null) return h.ok("refused:no_bot_token");
      const { viewId } = await h.slack.openView(botToken, {
        triggerId,
        view: slackHomeNoticeView("en", SLACK_HOME_MESSAGES.en.loading),
      });
      h.defer(async () => {
        const locale = await h.localeOf(agentId, app, at);
        const pressed = { agentId, ...app, ...at, botToken, locale };
        h.handled(
          agentId,
          h.ok(await fill(pressed, viewId, card(value), value)),
        );
      });
      return h.ok("view_opened");
    },

    /** A button of the window. */
    async press(
      agentId: string,
      app: PressApp,
      payload: SlackHomeActionsPayload,
    ): Promise<SlackInteractionOutcome> {
      const [action] = payload.actions;
      const value = h.buttonValue(action?.value);
      if (action === undefined || value === null) return h.ok("ignored");
      const answer = permissionAnswerOf(action.action_id, value);
      const metadata = requestOfWindow(payload.view.private_metadata, value);
      if (answer === null || metadata === null) return h.ok("ignored");
      const botToken = await h.botToken(app.workspaceId, app.slackAppId);
      if (botToken === null) return h.ok("refused:no_bot_token");
      const at = {
        teamId: payload.team.id,
        userId: payload.user.id,
        channelId: metadata.c,
        threadTs: metadata.t,
      };
      h.defer(async () => {
        const locale = await h.localeOf(agentId, app, at);
        const pressed = { agentId, ...app, ...at, botToken, locale };
        const { there, told } = toldAside(pressed);
        const result = await h.answer(there, metadata, action.action_id, value);
        await h.slack
          .updateView(botToken, {
            viewId: payload.view.id,
            view: requestAnsweredView(locale, result, answer, told),
          })
          .catch((error: unknown) => h.failed(pressed, error, value));
        h.handled(agentId, h.ok(`window:${result}`));
      });
      return h.ok("accepted");
    },
  };
}
