import {
  brandedSessionIdSchema,
  DEFAULT_USER_LOCALE,
  type PendingQuestion,
  type QuestionAnswer,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
  type SlackEphemeralBlockActionsPayload,
  type SlackInteractionValue,
  type SlackNoticeMessage,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  Caller,
  LinkedAccountStore,
  ThreadPersonalSessionStore,
} from "@werft-ai/platform";
import type { SlackBotApi } from "./slack-config-api.ts";
import {
  SLACK_PROMPT_MESSAGES,
  type SlackPromptResult,
  slackNoticeView,
  slackOptionAnswer,
  slackQuestionView,
} from "./slack-prompts.ts";

export type Pressed = {
  agentId: string;
  workspaceId: string;
  slackAppId: string;
  appId: string;
  teamId: string;
  userId: string;
  channelId: string;
  threadTs: string;
  botToken: string;
  locale: UserLocale;
};

export type Allowed = { caller: Caller; pressed: Pressed };

type Answer =
  | { kind: "permission"; decision: "allow" | "deny"; remember?: "session" }
  | { kind: "question"; answers: QuestionAnswer[] };

/** What the interaction service lends the presses on an owner's card. */
export type OwnerCardHelpers = {
  threadSessions: Pick<ThreadPersonalSessionStore, "forSession"> | undefined;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  slack: Required<Pick<SlackBotApi, "openView" | "updateView">>;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  defer(work: () => Promise<void>): void;
  localeOf(
    agentId: string,
    app: { workspaceId: string },
    input: { teamId: string; userId: string },
  ): Promise<UserLocale>;
  admit(
    pressed: Pressed,
    sessionId: string,
    request: { pendingRequestId?: string },
    action: "session.approve",
    judged: {
      channelId?: string;
      refuse?: "surface_mismatch";
      notice?: SlackNoticeMessage;
    },
  ): Promise<Allowed | { refused: string }>;
  tell(pressed: Pressed, text: string): Promise<void>;
  notice(pressed: Pressed, message: SlackNoticeMessage): Promise<void>;
  pendingQuestions(
    caller: Caller,
    value: SlackInteractionValue,
  ): Promise<PendingQuestion[] | null>;
  standing(
    caller: Caller,
    value: SlackInteractionValue,
  ): Promise<SlackPromptResult | "open">;
  answer(
    allowed: Allowed,
    value: SlackInteractionValue,
    body: Answer,
    card: () => Promise<void>,
  ): Promise<string>;
  failedQuietly(
    pressed: Pressed,
    error: unknown,
    value?: SlackInteractionValue,
  ): void;
  buttonValue(raw: string | undefined): SlackInteractionValue | null;
  cardGuard(pressed: Pressed): Parameters<typeof slackQuestionView>[3];
  handled(agentId: string, result: string): void;
};

// The buttons of a card its requester alone sees (enqueueSlackOwnerPrompts).
const OWNER_CARD_ACTIONS: ReadonlySet<string> = new Set([
  SLACK_INTERACTION_ACTIONS.permissionAllow,
  SLACK_INTERACTION_ACTIONS.permissionAllowSession,
  SLACK_INTERACTION_ACTIONS.permissionDeny,
  SLACK_INTERACTION_ACTIONS.questionOption,
  SLACK_INTERACTION_ACTIONS.questionOpen,
]);

// Option buttons share a block, where Slack wants each id once.
const cardActionKind = (actionId: string) =>
  actionId.startsWith(`${SLACK_INTERACTION_ACTIONS.questionOption}:`)
    ? SLACK_INTERACTION_ACTIONS.questionOption
    : actionId;

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const isOwnerCardAction = (actionId: string) =>
  OWNER_CARD_ACTIONS.has(cardActionKind(actionId));

/**
 * The presses on a card a session attached to a thread showed its
 * requester alone. Each returns the result the service logs and answers.
 */
export function createOwnerCardPresses(h: OwnerCardHelpers) {
  const {
    admit,
    tell,
    notice,
    pendingQuestions,
    standing,
    answer,
    failedQuietly,
    defer,
    localeOf,
    handled,
  } = h;

  /** Whether a form's session is attached to a thread for its requester. */
  async function owns(sessionId: string): Promise<boolean> {
    const session = brandedSessionIdSchema.safeParse(sessionId);
    return session.success && h.threadSessions !== undefined
      ? (await h.threadSessions.forSession(session.data)) !== null
      : false;
  }

  /**
   * A press on a card a session attached to a thread showed its requester
   * alone. The thread is read from the value's session, never from the
   * press: refused as surface_mismatch, kept and told, unless the session is
   * attached, the press came from its channel (and thread, when Slack names
   * one) for its agent, and the presser's linked account is its requester.
   * Then judged by the policy as any press is.
   */
  async function admitOwnerCard(
    pressed: Pressed,
    value: SlackInteractionValue,
    threadTs: string | undefined,
  ): Promise<Allowed | { refused: string }> {
    const request = { pendingRequestId: value.r };
    const refuse = () =>
      admit(pressed, value.s, request, "session.approve", {
        refuse: "surface_mismatch",
        notice: "noApproveRight",
      });
    const session = brandedSessionIdSchema.safeParse(value.s);
    const attached =
      session.success && h.threadSessions !== undefined
        ? await h.threadSessions.forSession(session.data)
        : null;
    if (
      attached === null ||
      !sameId(attached.agentId, pressed.agentId) ||
      !sameId(attached.workspaceId, pressed.workspaceId) ||
      attached.channelId !== pressed.channelId ||
      (threadTs !== undefined && attached.threadTs !== threadTs)
    ) {
      return refuse();
    }
    const linked = await h.links.resolveLinkedSubject({
      provider: "slack",
      externalTenant: pressed.teamId,
      externalUserId: pressed.userId,
    });
    if (
      linked.status !== "linked" ||
      !sameId(linked.workspaceId, attached.workspaceId) ||
      !sameId(linked.userId, attached.requesterUserId)
    ) {
      return refuse();
    }
    return admit(pressed, value.s, request, "session.approve", {
      channelId: attached.channelId,
    });
  }

  /**
   * Its presser alone is told how a press on an owner's card went: the card
   * is never drawn again. A refusal or a failure was told already.
   */
  async function tellOwnerAnswer(
    { caller, pressed }: Allowed,
    value: SlackInteractionValue,
    result: string,
    done: SlackPromptResult,
  ): Promise<string> {
    const copy = SLACK_PROMPT_MESSAGES[pressed.locale];
    if (result === "answered") await tell(pressed, copy.settled[done]);
    if (result === "already") {
      const state = await standing(caller, value);
      await tell(pressed, copy.already[state === "open" ? "closed" : state]);
    }
    return result;
  }

  /**
   * A button of a card a session attached to a thread showed its requester
   * alone: answered at once, then judged (admitOwnerCard) and answered as
   * the card in a thread is; [Answer] opens the same form.
   */
  async function pressOwnerCard(
    agentId: string,
    app: { workspaceId: string; slackAppId: string; appId: string },
    payload: SlackEphemeralBlockActionsPayload,
  ): Promise<string> {
    const [action] = payload.actions;
    const value = h.buttonValue(action?.value);
    if (action === undefined || value === null) return "ignored";
    const thread = payload.container.thread_ts;
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: thread ?? payload.container.message_ts,
    };
    const botToken = await h.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return "refused:no_bot_token";
    const kind = cardActionKind(action.action_id);
    if (kind !== SLACK_INTERACTION_ACTIONS.questionOpen) {
      defer(async () => {
        const locale = await localeOf(agentId, app, input);
        const pressed = { agentId, ...app, ...input, botToken, locale };
        handled(agentId, await actOnOwnerCard(pressed, thread, kind, value));
      });
      return "accepted";
    }
    if (payload.trigger_id === undefined) return "ignored";
    const loading = DEFAULT_USER_LOCALE;
    const { viewId } = await h.slack.openView(botToken, {
      triggerId: payload.trigger_id,
      view: slackNoticeView(SLACK_PROMPT_MESSAGES[loading].loading, loading),
    });
    defer(async () => {
      const locale = await localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      handled(
        agentId,
        await fillOwnerView(pressed, viewId, payload, thread, value),
      );
    });
    return "view_opened";
  }

  /** fillView for an owner's card, which has no posted row to read. */
  async function fillOwnerView(
    pressed: Pressed,
    viewId: string,
    payload: SlackEphemeralBlockActionsPayload,
    thread: string | undefined,
    value: SlackInteractionValue,
  ): Promise<string> {
    const copy = SLACK_PROMPT_MESSAGES[pressed.locale];
    const show = (text: string) =>
      h.slack
        .updateView(pressed.botToken, {
          viewId,
          view: slackNoticeView(text, pressed.locale),
        })
        .catch((error: unknown) => {
          failedQuietly(pressed, error, value);
          return tell(pressed, text);
        });
    try {
      const admitted = await admitOwnerCard(pressed, value, thread);
      if ("refused" in admitted) {
        await show(copy.unavailable);
        return `refused:${admitted.refused}`;
      }
      const questions = await pendingQuestions(admitted.caller, value);
      if (questions === null) {
        const state = await standing(admitted.caller, value);
        await show(copy.already[state === "open" ? "closed" : state]);
        return "already";
      }
      const view = slackQuestionView(
        questions,
        {
          s: value.s,
          r: value.r,
          c: pressed.channelId,
          m: payload.container.message_ts,
          t: pressed.threadTs,
        },
        pressed.locale,
        h.cardGuard(pressed),
      );
      if (view === null) {
        await show(copy.unavailable);
        return "failed";
      }
      await h.slack.updateView(pressed.botToken, { viewId, view });
      return "view_filled";
    } catch (error) {
      failedQuietly(pressed, error, value);
      await show(SLACK_NOTICE_MESSAGES[pressed.locale].failed);
      return "failed";
    }
  }

  async function actOnOwnerCard(
    pressed: Pressed,
    thread: string | undefined,
    kind: string,
    value: SlackInteractionValue,
  ): Promise<string> {
    try {
      const admitted = await admitOwnerCard(pressed, value, thread);
      if ("refused" in admitted) return `refused:${admitted.refused}`;
      const noRedraw = async () => {};
      if (kind === SLACK_INTERACTION_ACTIONS.questionOption) {
        const questions = await pendingQuestions(admitted.caller, value);
        const answers =
          questions === null ? null : slackOptionAnswer(questions, value.o);
        if (answers === null) {
          const state = await standing(admitted.caller, value);
          if (state === "open") {
            await notice(pressed, "failed");
            return "failed";
          }
          await tell(
            pressed,
            SLACK_PROMPT_MESSAGES[pressed.locale].already[state],
          );
          return "already";
        }
        const result = await answer(
          admitted,
          value,
          { kind: "question", answers },
          noRedraw,
        );
        return tellOwnerAnswer(admitted, value, result, "answered");
      }
      const allow = kind !== SLACK_INTERACTION_ACTIONS.permissionDeny;
      const session = kind === SLACK_INTERACTION_ACTIONS.permissionAllowSession;
      const result = await answer(
        admitted,
        value,
        {
          kind: "permission",
          decision: allow ? "allow" : "deny",
          ...(session ? { remember: "session" as const } : {}),
        },
        noRedraw,
      );
      const done = session ? "allowedSession" : allow ? "allowed" : "denied";
      return tellOwnerAnswer(admitted, value, result, done);
    } catch (error) {
      failedQuietly(pressed, error, value);
      await notice(pressed, "failed");
      return "failed";
    }
  }

  return {
    owns,
    admit: admitOwnerCard,
    tellAnswer: tellOwnerAnswer,
    press: pressOwnerCard,
  };
}
