import {
  brandedSessionIdSchema,
  DEFAULT_USER_LOCALE,
  type PendingQuestion,
  type QuestionAnswer,
  SLACK_INTERACTION_ACTIONS,
  type SlackEphemeralBlockActionsPayload,
  type SlackInteractionValue,
  type SlackNoticeMessage,
  type SlackSaid,
  slackNoticeSaid,
  slackOwnAccountText,
} from "@werft-ai/contracts";
import type {
  Caller,
  LinkedAccountStore,
  ThreadPersonalSessionStore,
} from "@werft-ai/platform";
import { checkedAside } from "@werft-ai/system";
import { ownAccountWordAt } from "./slack-account-ask.ts";
import type { CloseCard } from "./slack-close-card.ts";
import type { SlackBotApi } from "./slack-config-api.ts";
import type { SlackInteractionOutcome } from "./slack-interactions.ts";
import type { SlackTextGuard } from "./slack-outbox-render.ts";
import type { PressApp, Pressed, PressHost } from "./slack-press-host.ts";
import {
  slackAlreadySaid,
  slackSettledSaid,
  slackUnavailableSaid,
} from "./slack-prompt-said.ts";
import {
  SLACK_PROMPT_MESSAGES,
  slackNoticeView,
  slackQuestionView,
} from "./slack-prompts.ts";
import { slackOptionAnswer } from "./slack-question-card.ts";
import type { SlackPromptResult } from "./slack-settled-result.ts";

export type Allowed = { caller: Caller; pressed: Pressed };

type Answer =
  | { kind: "permission"; decision: "allow" | "deny"; remember?: "session" }
  | { kind: "question"; answers: QuestionAnswer[] };

/** What the interaction service lends the presses on an owner's card. */
export type OwnerCardHelpers = PressHost & {
  threadSessions?: Pick<ThreadPersonalSessionStore, "forSession">;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  slack: Required<Pick<SlackBotApi, "openView" | "updateView">>;
  closeCard: CloseCard;
  /** The session on the web. */
  webUrl(sessionId: string): string | undefined;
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
  buttonValue(raw: string | undefined): SlackInteractionValue | null;
  cardGuard(pressed: Pressed): SlackTextGuard;
};

// The buttons of a card its requester alone sees (enqueueSlackOwnerPrompts),
// and the answer each gives a permission.
const DECISIONS: Readonly<
  Record<string, "allow" | "allow_session" | "deny" | undefined>
> = {
  [SLACK_INTERACTION_ACTIONS.permissionAllow]: "allow",
  [SLACK_INTERACTION_ACTIONS.permissionAllowSession]: "allow_session",
  [SLACK_INTERACTION_ACTIONS.permissionDeny]: "deny",
  [SLACK_INTERACTION_ACTIONS.threadPostAllow]: "allow",
  [SLACK_INTERACTION_ACTIONS.threadPostDeny]: "deny",
};

// Option buttons share a block, where Slack wants each id once.
const cardActionKind = (actionId: string) =>
  actionId.startsWith(`${SLACK_INTERACTION_ACTIONS.questionOption}:`)
    ? SLACK_INTERACTION_ACTIONS.questionOption
    : actionId;

const isQuestion = (kind: string) =>
  kind === SLACK_INTERACTION_ACTIONS.questionOption ||
  kind === SLACK_INTERACTION_ACTIONS.questionOpen;

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export const isOwnerCardAction = (actionId: string) => {
  const kind = cardActionKind(actionId);
  return isQuestion(kind) || DECISIONS[kind] !== undefined;
};

/** The presses on a card a session attached to a thread showed its requester alone. */
export function createOwnerCardPresses(h: OwnerCardHelpers) {
  const { admit, tell, pendingQuestions, standing, answer } = h;
  const failed = (pressed: Pressed) =>
    tell(pressed, slackNoticeSaid(pressed.locale, { message: "failed" }));

  /** Whether a form's session is attached to a thread for its requester. */
  async function owns(sessionId: string): Promise<boolean> {
    const session = brandedSessionIdSchema.safeParse(sessionId);
    return session.success && h.threadSessions !== undefined
      ? (await h.threadSessions.forSession(session.data)) !== null
      : false;
  }

  /**
   * The thread is read from the value's session, never from the press:
   * refused as surface_mismatch, kept and told, unless the session is
   * attached, the press came from its channel (and thread, when Slack names
   * one) for its agent, and the presser's linked account is its requester.
   * Then judged by the policy as any press is.
   */
  async function admitOwner(
    pressed: Pressed,
    value: SlackInteractionValue,
    threadTs: string | undefined,
  ): Promise<(Allowed & { threadTs: string }) | { refused: string }> {
    const request = { pendingRequestId: value.r };
    const judged = async (
      threadTs: string,
      by: Parameters<typeof admit>[4],
    ) => {
      const admitted = await admit(
        pressed,
        value.s,
        request,
        "session.approve",
        by,
      );
      return "refused" in admitted ? admitted : { ...admitted, threadTs };
    };
    const refuse = () =>
      judged(pressed.threadTs, {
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
    return judged(attached.threadTs, { channelId: attached.channelId });
  }

  /**
   * The card once its press was taken, or once it was answered before. A post
   * that goes takes its card along; one that does not says so. A refusal or a
   * failure was told already and leaves the card. `postTo` is the thread a post
   * was held from, null for the card of anything else.
   */
  async function closed(
    { caller, pressed }: Allowed,
    responseUrl: string | undefined,
    value: SlackInteractionValue,
    result: string,
    done: SlackPromptResult,
    postTo: string | null,
  ): Promise<string> {
    if (result !== "answered" && result !== "already") return result;
    const { locale } = pressed;
    const state = result === "answered" ? done : await standing(caller, value);
    const web = h.webUrl(value.s);
    const said: SlackSaid | null =
      postTo !== null && state === "allowed"
        ? null
        : postTo !== null && state === "denied" && web !== undefined
          ? {
              tells: "account.dropped",
              text: slackOwnAccountText(
                locale,
                ownAccountWordAt(postTo, "dropped"),
                { web },
              ),
            }
          : result === "answered"
            ? slackSettledSaid(locale, done)
            : slackAlreadySaid(locale, state);
    await h.closeCard(pressed, responseUrl, said);
    return result;
  }

  async function act(
    pressed: Pressed,
    payload: SlackEphemeralBlockActionsPayload,
    kind: string,
    value: SlackInteractionValue,
  ): Promise<string> {
    const responseUrl = payload.response_url;
    try {
      const admitted = await admitOwner(
        pressed,
        value,
        payload.container.thread_ts,
      );
      if ("refused" in admitted) return `refused:${admitted.refused}`;
      const noRedraw = async () => {};
      if (kind === SLACK_INTERACTION_ACTIONS.questionOption) {
        const questions = await pendingQuestions(admitted.caller, value);
        const answers =
          questions === null ? null : slackOptionAnswer(questions, value.o);
        if (answers === null) {
          if ((await standing(admitted.caller, value)) === "open") {
            await failed(pressed);
            return "failed";
          }
          return closed(
            admitted,
            responseUrl,
            value,
            "already",
            "answered",
            null,
          );
        }
        const result = await answer(
          admitted,
          value,
          { kind: "question", answers },
          noRedraw,
        );
        return closed(admitted, responseUrl, value, result, "answered", null);
      }
      const decision = DECISIONS[kind];
      if (decision === undefined) return "ignored";
      const result = await answer(
        admitted,
        value,
        {
          kind: "permission",
          decision: decision === "deny" ? "deny" : "allow",
          ...(decision === "allow_session"
            ? { remember: "session" as const }
            : {}),
        },
        noRedraw,
      );
      return closed(
        admitted,
        responseUrl,
        value,
        result,
        decision === "deny"
          ? "denied"
          : decision === "allow"
            ? "allowed"
            : "allowedSession",
        kind === SLACK_INTERACTION_ACTIONS.threadPostAllow ||
          kind === SLACK_INTERACTION_ACTIONS.threadPostDeny
          ? admitted.threadTs
          : null,
      );
    } catch (error) {
      h.failed(pressed, error, value);
      await failed(pressed);
      return "failed";
    }
  }

  /** [Answer] of a card with no posted row to read: the form a thread's opens. */
  async function fillView(
    pressed: Pressed,
    viewId: string,
    payload: SlackEphemeralBlockActionsPayload,
    value: SlackInteractionValue,
  ): Promise<string> {
    const { locale } = pressed;
    const show = (said: SlackSaid) =>
      h.slack
        .updateView(pressed.botToken, {
          viewId,
          view: slackNoticeView(said.text, locale),
        })
        .catch((error: unknown) => {
          h.failed(pressed, error, value);
          return tell(pressed, said);
        });
    try {
      const admitted = await admitOwner(
        pressed,
        value,
        payload.container.thread_ts,
      );
      if ("refused" in admitted) {
        await show(slackUnavailableSaid(locale));
        return `refused:${admitted.refused}`;
      }
      const questions = await pendingQuestions(admitted.caller, value);
      if (questions === null) {
        const state = await standing(admitted.caller, value);
        await show(slackAlreadySaid(locale, state));
        return "already";
      }
      const metadata = {
        s: value.s,
        r: value.r,
        c: pressed.channelId,
        m: payload.container.message_ts,
        t: pressed.threadTs,
      };
      const guard = h.cardGuard(pressed);
      const view = await checkedAside(() =>
        slackQuestionView(questions, metadata, pressed.locale, guard),
      );
      if (view === null) {
        await show(slackUnavailableSaid(locale));
        return "failed";
      }
      await h.slack.updateView(pressed.botToken, { viewId, view });
      return "view_filled";
    } catch (error) {
      h.failed(pressed, error, value);
      await show(slackNoticeSaid(locale, { message: "failed" }));
      return "failed";
    }
  }

  /** Answered at once, then judged and answered as a card in a thread is. */
  async function press(
    agentId: string,
    app: PressApp,
    payload: SlackEphemeralBlockActionsPayload,
  ): Promise<SlackInteractionOutcome> {
    const [action] = payload.actions;
    const value = h.buttonValue(action?.value);
    if (action === undefined || value === null) return h.ok("ignored");
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.container.thread_ts ?? payload.container.message_ts,
    };
    const botToken = await h.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return h.ok("refused:no_bot_token");
    const later = (work: (pressed: Pressed) => Promise<string>) =>
      h.defer(async () => {
        const locale = await h.localeOf(agentId, app, input);
        const pressed = { agentId, ...app, ...input, botToken, locale };
        h.handled(agentId, h.ok(await work(pressed)));
      });
    const kind = cardActionKind(action.action_id);
    if (kind !== SLACK_INTERACTION_ACTIONS.questionOpen) {
      later((pressed) => act(pressed, payload, kind, value));
      return h.ok("accepted");
    }
    if (payload.trigger_id === undefined) return h.ok("ignored");
    const loading = DEFAULT_USER_LOCALE;
    const { viewId } = await h.slack.openView(botToken, {
      triggerId: payload.trigger_id,
      view: slackNoticeView(SLACK_PROMPT_MESSAGES[loading].loading, loading),
    });
    later((pressed) => fillView(pressed, viewId, payload, value));
    return h.ok("view_opened");
  }

  return {
    owns,
    admit: admitOwner,
    press,
    /** A form's answer: its card has no address to change it at any more. */
    answered: (
      allowed: Allowed,
      value: SlackInteractionValue,
      result: string,
    ) => closed(allowed, undefined, value, result, "answered", null),
  };
}
