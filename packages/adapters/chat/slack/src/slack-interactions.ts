import {
  DEFAULT_USER_LOCALE,
  type PendingQuestion,
  type QuestionAnswer,
  requestIdSchema,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTE_VIEW_CALLBACK,
  SLACK_NOTICE_MESSAGES,
  SLACK_QUESTION_VIEW_CALLBACK,
  SLACK_ROUTINE_PROPOSAL_VIEW_CALLBACK,
  type SlackBlockActionsPayload,
  type SlackInteractionResponse,
  type SlackInteractionValue,
  type SlackNoticeMessage,
  type SlackQuestionViewMetadata,
  type SlackSaid,
  type SlackViewSubmissionPayload,
  sessionIdSchema,
  sessionLinkIdSchema,
  slackBlockActionsPayloadSchema,
  slackEphemeralBlockActionsPayloadSchema,
  slackHomeActionsPayloadSchema,
  slackInteractionPayloadSchema,
  slackInteractionValueSchema,
  slackMessageActionPayloadSchema,
  slackNoticeSaid,
  slackQuestionViewMetadataSchema,
  slackRoutineValueSchema,
  slackViewSubmissionPayloadSchema,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  AgentIdentityStore,
  AskedRequest,
  BoundReplyStore,
  LinkedAccountStore,
  PendingRequestService,
  RoutineProposalStartResult,
  SlackViewSeals,
  SurfaceBindingLookup,
  SurfaceOutboxCards,
  SurfaceOutboxWriter,
  SurfacePostedCardKey,
  SurfaceProgressLink,
  ThreadPersonalSessionStore,
} from "@werft-ai/platform";
import {
  type AuthorizationPolicy,
  type Caller,
  type SessionService,
  SessionServiceError,
} from "@werft-ai/platform";
import { checkedAside } from "@werft-ai/system";
import { createMcpAskPress, type McpAsks } from "./slack-account-ask-press.ts";
import {
  type AddressAsker,
  createAddressAskPress,
} from "./slack-address-ask.ts";
import { createAlonePress, goesByDm } from "./slack-alone-press.ts";
import { createAskMenuPress } from "./slack-ask-menu.ts";
import {
  SLACK_CARD_SETTLE_TIMING,
  settleSlackCards,
} from "./slack-card-settle.ts";
import { createCloseCard } from "./slack-close-card.ts";
import { pressInCodeChannel } from "./slack-code-channel-events.ts";
import type { SlackBotApi, SlackBotSender } from "./slack-config-api.ts";
import {
  agentForSlackEvent,
  approvalRefusedFor,
  authorizeSlackInput,
  continueRefusedFor,
  reasonCodeOf,
  type SlackDecision,
  slackCallerOf,
} from "./slack-decision.ts";
import { createDockerPress, type DockerBlocker } from "./slack-docker-block.ts";
import type { SlackEmojiPicker } from "./slack-emoji-pick.ts";
import {
  admitSecretLookup,
  type SlackEventsGate,
  type SlackSignedRequest,
  type SlackSigningSecrets,
  verifySlackRequest,
} from "./slack-events-service.ts";
import {
  createHandoffPress,
  type HandoffViewer,
} from "./slack-handoff-line.ts";
import { homeAtOf, type SlackHome } from "./slack-home.ts";
import { createHomePress, type PressedCard } from "./slack-home-press.ts";
import { SLACK_HOME_UNLINK_CALLBACK } from "./slack-home-view.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import { createListenPress, type ListenChanger } from "./slack-listen-press.ts";
import {
  sessionUrl,
  slackWerftNoticeEphemeral,
} from "./slack-outbox-render.ts";
import { type Allowed, createOwnerCardPresses } from "./slack-owner-card.ts";
import {
  cardActionKind,
  permissionAnswerOf,
  type SlackPermissionAnswer,
} from "./slack-permission-press.ts";
import {
  cardGuard,
  type OpenWindow,
  type PressApp,
  type Pressed,
  type PressHost,
} from "./slack-press-host.ts";
import { slackAlreadySaid, slackUnavailableSaid } from "./slack-prompt-said.ts";
import {
  CARD_ACTIONS,
  SLACK_PROMPT_MESSAGES,
  slackNoticeView,
  slackQuestionAnswers,
  slackQuestionView,
} from "./slack-prompts.ts";
import {
  PROPOSAL_NOTICES,
  ROUTINE_PROPOSAL_NOTICES,
  type TaskProposalStarter,
} from "./slack-proposal-notice.ts";
import { createProposalPress } from "./slack-proposal-press.ts";
import { slackOptionAnswer } from "./slack-question-card.ts";
import {
  createRequestWindow,
  SLACK_REQUEST_CALLBACK,
} from "./slack-request-window.ts";
import { createRearmPress, type WaitRearmer } from "./slack-restart-notice.ts";
import {
  createRoutineCardPress,
  type RoutineCardPresser,
} from "./slack-routine-card.ts";
import {
  ROUTINE_PRESS_NOTICES,
  ROUTINE_PRESSES,
  type RoutinePauser,
  type RoutinePress,
  routineUrl,
} from "./slack-routine-notice.ts";
import {
  createRoutineProposalViewPress,
  type RoutineProposalViewer,
} from "./slack-routine-proposal-window.ts";
import { type RunContinuer, runContinuePress } from "./slack-run-continue.ts";
import { postWerftEphemeral } from "./slack-sender-name.ts";
import type { SlackPromptResult } from "./slack-settled-result.ts";
import { noticeToReader, startFreshPressNotice } from "./slack-stopped-work.ts";
import {
  SLACK_VIEW_UNREADABLE,
  slackWithSignedNotes,
  withReadNote,
} from "./slack-view-note.ts";
import { createWaitPress, type WaitTurner } from "./slack-wait-notice.ts";
import { createWorkPress, type WorkPressDeps } from "./slack-work-stop.ts";

/** Redraws the card; `via` is "slack" when this press settled it. */
type SettleCard = () => Promise<void>;

export type SlackInteractionOutcome =
  | { kind: "unauthorized" }
  | { kind: "rate_limited"; retryAfter: number }
  | { kind: "bad_request" }
  | { kind: "ok"; body: SlackInteractionResponse; result: string };

export type SlackInteractionDeps = WorkPressDeps & {
  signingSecrets: Pick<SlackSigningSecrets, "forAgent" | "known">;
  /** The same gate as events: a press counts once its signature holds. */
  gate: SlackEventsGate;
  /** refuse keeps a press refused as surface_mismatch in the decision log. */
  authorization: AuthorizationPolicy &
    Required<Pick<AuthorizationPolicy, "refuse">>;
  agents: Pick<AgentIdentityStore, "resolveSlackEvent">;
  links: Pick<LinkedAccountStore, "resolveLinkedSubject">;
  bindings: Pick<
    SurfaceBindingLookup,
    "resolveSlackChannel" | "findPendingApproval" | "findLiveSlackChannel"
  >;
  pending: Pick<
    PendingRequestService,
    "answer" | "listPendingRequests" | "outcome"
  >;
  sessions: Pick<SessionService, "continueTurn" | "getSession">;
  boundReplies: Pick<BoundReplyStore, "viewsOnly">;
  /** Starts a proposed task for whoever pressed its [Start]. */
  proposals?: TaskProposalStarter;
  /** Pauses a routine for whoever pressed [Pause] on one of its runs. */
  routines?: RoutinePauser;
  docker?: DockerBlocker;
  /** Does what a routine's card shows, as whoever pressed it. */
  routineCards?: RoutineCardPresser;
  /** Asks for an address for whoever pressed [Ask to allow]. */
  addresses?: AddressAsker;
  routineProposals?: TaskProposalStarter<RoutineProposalStartResult>;
  /** Hands a routine draft to whoever pressed [View] and may read it. */
  routineDrafts?: RoutineProposalViewer;
  /** Ends a wait for whoever pressed [Turn off] on its line. */
  waits?: WaitTurner;
  continues?: RunContinuer;
  /** Arms again what a restart ended for whoever pressed [Wait again]. */
  rearm?: WaitRearmer;
  /** What agents wrote each other, to whoever pressed and may read it. */
  handoffs?: HandoffViewer;
  /** Changes what a channel hears for whoever pressed the buttons that ask. */
  listen?: ListenChanger;
  /** Hands an emoji's ask, or a menu's, to the agent its person chose. */
  emoji?: SlackEmojiPicker;
  /** The Home tab's reads and moves; its buttons do nothing without. */
  home?: SlackHome;
  /** The account questions a turn's requester alone is asked. */
  mcpAsks?: McpAsks;
  /**
   * Sessions attached to a thread for their requester alone, whose cards
   * only that requester sees; without it, a press on one is refused.
   */
  threadSessions?: Pick<ThreadPersonalSessionStore, "forSession">;
  /** A request as stored, for a window opened by one who may answer it. */
  asked(request: {
    sessionId: string;
    requestId: string;
  }): Promise<AskedRequest | null>;
  /** Changes a card one person alone sees, at the address of its press. */
  answerPress?: SlackEmojiPicker["answer"];
  slack: Pick<SlackBotApi, "userInfo"> &
    Required<
      Pick<
        SlackBotApi,
        "updateMessage" | "openView" | "pushView" | "updateView"
      >
    > &
    Pick<SlackBotSender, "postEphemeral">;
  botToken(workspaceId: string, slackAppId: string): Promise<string | null>;
  outbox: SurfaceOutboxCards & Pick<SurfaceOutboxWriter, "readerLocale">;
  /** The name an agent's posts go out under. */
  agentName(agentId: string): Promise<string | null>;
  /** The web page where a person links their Slack account. */
  connectUrl: string;
  logger: SlackInboxLogger;
  now?: () => Date;
  newRequestId?: () => string;
  /**
   * Runs a press's work after Slack has its answer: Slack waits three
   * seconds, the card and the session may take longer.
   */
  defer?: (work: () => Promise<void>) => void;
  /** Signs what a window notes; a window noted by anyone else is not read. */
  viewSeals: SlackViewSeals;
  /**
   * How long a submitted form waits on its checks before asking again, and a
   * press on those before its window opens.
   */
  submitDeadlineMs?: number;
};

const OK: SlackInteractionResponse = { ok: true };
const CLEAR: SlackInteractionResponse = { response_action: "clear" };

const REQUEST_GONE_CODES = new Set([
  "REQUEST_EXPIRED",
  "REQUEST_STALE",
  "SESSION_PAUSED",
  "NOT_FOUND",
  "IDEMPOTENCY_CONFLICT",
]);

export type SlackInteractionService = ReturnType<
  typeof createSlackInteractionService
>;

/**
 * Slack's interactivity request URL for one agent's app: the buttons and
 * the modal of the cards the outbox posts for requests a session waits on.
 * Signed like events; every press is judged as `session.approve` for the
 * person who pressed it, the same decision the web makes.
 */
export function createSlackInteractionService(given: SlackInteractionDeps) {
  const deps = {
    ...given,
    slack: slackWithSignedNotes(given.slack, given.viewSeals),
  };
  const now = deps.now ?? (() => new Date());
  const newRequestId = deps.newRequestId ?? (() => crypto.randomUUID());
  const submitDeadlineMs = deps.submitDeadlineMs ?? 2500;
  /** When each press reached us, by the app it is handed on with. */
  const received = new WeakMap<PressApp, number>();
  const defer =
    deps.defer ??
    ((work: () => Promise<void>) => {
      void work().catch((error: unknown) => {
        deps.logger.warn("Slack interaction failed after its answer", {
          error,
        });
      });
    });

  const ok = (result: string, body = OK): SlackInteractionOutcome => ({
    kind: "ok",
    body,
    result,
  });

  async function tell(
    pressed: Pressed,
    said: SlackSaid,
    linkUrl?: string,
    blocks?: unknown[],
  ) {
    if (pressed.say !== undefined) return pressed.say(said, linkUrl);
    try {
      // Every answer to a press goes through here: none reaches a channel the
      // bot was removed from, whichever step failed first.
      if (await channelLeftFor(pressed.agentId, pressed, pressed)) return;
      await postWerftEphemeral(deps, pressed, {
        channelId: pressed.channelId,
        userId: pressed.userId,
        threadTs: pressed.threadTs,
        ...slackWerftNoticeEphemeral(
          {
            ...said,
            locale: pressed.locale,
            ...(linkUrl === undefined ? {} : { link_url: linkUrl }),
          },
          pressed.channelId,
        ),
        ...(blocks === undefined ? {} : { blocks }),
      });
    } catch (error) {
      deps.logger.warn("Slack ephemeral for a press failed", {
        agent_id: pressed.agentId,
        error,
      });
    }
  }

  const notice = (pressed: Pressed, message: SlackNoticeMessage) =>
    tell(pressed, slackNoticeSaid(pressed.locale, { message }));

  /** A question pressed in a DM, of a session more than its person sees. */
  const tellShared = (pressed: Pressed, sessionId: string) =>
    tell(
      pressed,
      slackNoticeSaid(pressed.locale, { message: "sharedAnswerOnWeb" }),
      sessionUrl(new URL(deps.connectUrl).origin, sessionId),
    );
  const pressHost: PressHost = {
    ok,
    defer,
    botToken: deps.botToken,
    localeOf,
    tell,
    settle,
    edit: (botToken, message) => deps.slack.updateMessage(botToken, message),
    failed: failedQuietly,
    handled,
  };
  const listening = { ...pressHost, changer: deps.listen, channelLeftFor };
  const proposalPress = createProposalPress(pressHost);
  const pressListen = createListenPress(listening);
  const presses = new Map<string, ReturnType<typeof createWaitPress>>([
    [SLACK_INTERACTION_ACTIONS.waitTurnOff, createWaitPress(pressHost, deps)],
    [SLACK_INTERACTION_ACTIONS.waitRearm, createRearmPress(pressHost, deps)],
    [
      SLACK_INTERACTION_ACTIONS.routineContinue,
      runContinuePress(pressHost, deps),
    ],
    [
      SLACK_INTERACTION_ACTIONS.handoffView,
      createHandoffPress(pressHost, { ...deps, openWindow }),
    ],
    [
      SLACK_INTERACTION_ACTIONS.routineProposalView,
      createRoutineProposalViewPress(pressHost, { ...deps, openWindow }),
    ],
    [
      SLACK_INTERACTION_ACTIONS.dockerBlock,
      createDockerPress({ ...pressHost, blocker: deps.docker }),
    ],
    [
      SLACK_INTERACTION_ACTIONS.routineCardPress,
      createRoutineCardPress({ ...pressHost, cards: deps.routineCards }),
    ],
  ]);
  const pressAskMenu = createAskMenuPress(pressHost, { ...deps, now });
  const { pressHome, submitUnlink } = createHomePress(
    {
      ...pressHost,
      fillView,
      actOn,
      standing,
      admitOnCard: (pressed, ts, value) =>
        admitOnCard(pressed, ts, value, promptKey(value.r), "session.approve", {
          pendingRequestId: value.r,
        }),
    },
    deps,
  );

  /**
   * Redraws a card from its request as stored, in the language it was
   * posted in, so whoever pressed and whatever the message held, the
   * settled card is the same. The press marks the row due and runs the
   * drain's writer on it now, under the same lease and fence; a lease it
   * cannot take leaves the row to the next pass.
   */
  async function settle(pressed: Pressed, ts: string) {
    try {
      const cards = deps.outbox.cards;
      const only = { channelId: pressed.channelId, messageTs: ts };
      if (cards !== undefined && (await cards.markDueAt(only))) {
        await settleSlackCards({
          store: cards,
          slack: deps.slack,
          botToken: async () => pressed.botToken,
          logger: deps.logger,
          // Who is there takes Slack to say: the next pass asks, and draws it.
          codeChannels: {
            ofRow: async (id) =>
              (await deps.codeChannels?.audienceOfRow(id))
                ? { may: undefined }
                : null,
          },
          batchSize: 1,
          deadline: Date.now() + SLACK_CARD_SETTLE_TIMING.leaseMs,
          only,
        });
      }
    } catch (error) {
      deps.logger.warn("Slack card update failed", {
        agent_id: pressed.agentId,
        error,
      });
    }
  }

  /**
   * Whether the pressed card's channel is one the bot was removed from, or
   * one Slack deleted.
   */
  async function channelLeftFor(
    agentId: string,
    app: { appId: string },
    input: { teamId: string; channelId: string },
  ): Promise<boolean> {
    if (input.channelId.startsWith("D")) return false;
    const agent = await agentForSlackEvent(deps.agents, {
      appId: app.appId,
      teamId: input.teamId,
      agentId,
    });
    if (agent.status === "dropped") return false;
    const live = await deps.bindings.findLiveSlackChannel(
      agent.installationId,
      input.channelId,
    );
    return live?.status === "left" || live?.status === "gone";
  }

  /** What a window becomes once its note is not one Werft signed for it. */
  async function unreadableView(
    agentId: string,
    app: PressApp,
    by: { team: { id: string }; user: { id: string } },
  ) {
    const at = { teamId: by.team.id, userId: by.user.id };
    const locale = await localeOf(agentId, app, at);
    return slackNoticeView(SLACK_VIEW_UNREADABLE[locale], locale);
  }

  /** What `work` came to; "late" once `ms` have passed, whatever it comes to. */
  async function within<T>(ms: number, work: Promise<T>): Promise<T | "late"> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      work,
      new Promise<"late">((done) => {
        timer = setTimeout(() => done("late"), ms);
      }),
    ]).finally(() => clearTimeout(timer));
  }

  /**
   * A trigger opens a window for three seconds from its press. What is not
   * known by then opens none, and one that comes to be known later is not
   * looked at: the presser is told to press again.
   */
  async function openWindow(
    ...[agentId, app, at, input]: Parameters<OpenWindow>
  ): ReturnType<OpenWindow> {
    const ready = async () => {
      if (await channelLeftFor(agentId, app, at)) return "refused:channel_left";
      const botToken = await deps.botToken(app.workspaceId, app.slackAppId);
      return botToken === null ? "refused:no_bot_token" : { botToken };
    };
    const now = performance.now();
    const left = submitDeadlineMs - (now - (received.get(app) ?? now));
    const found = await within(left, ready());
    if (found === "late") {
      defer(async () => {
        const pressed = await pressedFor(agentId, app, at);
        if (pressed !== null) await notice(pressed, "failed");
      });
    }
    if (typeof found === "string") return found;
    return { ...found, ...(await deps.slack.openView(found.botToken, input)) };
  }

  /** Who pressed and how to answer them; null when the app has no bot. */
  async function pressedFor(
    agentId: string,
    app: { workspaceId: string; slackAppId: string; appId: string },
    input: {
      teamId: string;
      userId: string;
      channelId: string;
      threadTs: string;
    },
  ): Promise<Pressed | null> {
    const botToken = await deps.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return null;
    const locale = await localeOf(agentId, app, input);
    return { agentId, ...app, ...input, botToken, locale };
  }

  /** The presser's language, else the agent card's. */
  async function localeOf(
    agentId: string,
    app: { workspaceId: string },
    input: { teamId: string; userId: string },
  ): Promise<UserLocale> {
    try {
      return (
        (await deps.outbox.readerLocale({
          workspaceId: app.workspaceId,
          teamId: input.teamId,
          surfaceUserId: input.userId,
          agentId,
        })) ?? DEFAULT_USER_LOCALE
      );
    } catch (error) {
      deps.logger.warn("Slack presser language unreadable; using the default", {
        agent_id: agentId,
        error,
      });
      return DEFAULT_USER_LOCALE;
    }
  }

  async function admit(
    pressed: Pressed,
    sessionId: string,
    request: { pendingRequestId?: string; sessionAct?: "control" },
    action: "session.approve" | "session.submit" = "session.approve",
    judged: {
      channelId?: string;
      refuse?: "surface_mismatch";
      notice?: SlackNoticeMessage;
    } = {},
  ): Promise<Allowed | { refused: string }> {
    const user = await deps.slack.userInfo(pressed.botToken, pressed.userId);
    const requestId = newRequestId();
    const channelId = judged.channelId ?? pressed.channelId;
    const decision: SlackDecision = await authorizeSlackInput(deps, {
      event: {
        appId: pressed.appId,
        teamId: pressed.teamId,
        agentId: pressed.agentId,
      },
      user,
      action,
      channel: { id: channelId, dm: channelId.startsWith("D") },
      resource: { kind: "session", id: sessionId, ...request },
      requestId,
      connectUrl: deps.connectUrl,
      ...(judged.refuse === undefined ? {} : { refuse: judged.refuse }),
    });
    if (decision.status === "dropped") return { refused: decision.reason };
    if (decision.decision.outcome !== "allow") {
      const told = decision.notice;
      if (told !== null) {
        defer(() =>
          tell(
            pressed,
            slackNoticeSaid(pressed.locale, {
              message: judged.notice ?? told.message,
            }),
            told.link_url,
          ),
        );
      }
      return { refused: decision.decision.reason_code };
    }
    return { caller: slackCallerOf(decision, requestId), pressed };
  }

  /**
   * A press on a message of the session's own thread, `link`, judged at
   * that thread's channel whatever channel it came from. Refused as
   * surface_mismatch, kept and told, when the message pressed is not in
   * that thread or the value's link id is not that link's.
   */
  async function admitOnThread(
    pressed: Pressed,
    sessionId: string,
    linkId: string,
    link: SurfaceProgressLink | null,
    action: "session.approve" | "session.submit",
    request: { pendingRequestId?: string } = {},
  ): Promise<Allowed | { refused: string }> {
    const parsed = sessionLinkIdSchema.safeParse(linkId);
    const onIt =
      parsed.success &&
      link !== null &&
      link.id.toLowerCase() === parsed.data.toLowerCase() &&
      link.agentId.toLowerCase() === pressed.agentId.toLowerCase() &&
      link.channelId === pressed.channelId &&
      link.threadId === pressed.threadTs;
    if (!onIt || link === null) {
      return admit(pressed, sessionId, request, action, {
        refuse: "surface_mismatch",
      });
    }
    return admit(pressed, sessionId, request, action, {
      channelId: link.channelId,
    });
  }

  /**
   * A press on a posted card, the message `ts` of the pressed channel,
   * judged at the channel of the link the card went out on (a mirror's own
   * when it was one) whatever the value says. Refused as surface_mismatch,
   * kept and told, when no row of the value's session posted that message
   * for the value's request or turn.
   */
  async function admitOnCard(
    pressed: Pressed,
    ts: string,
    value: SlackInteractionValue,
    card: SurfacePostedCardKey | null,
    action: "session.approve" | "session.submit",
    request: Parameters<typeof admit>[2] = {},
  ): Promise<Allowed | { refused: string }> {
    const session = sessionIdSchema.safeParse(value.s);
    const link =
      session.success && card !== null
        ? await deps.outbox.postedCard({
            sessionId: session.data,
            agentId: pressed.agentId,
            channelId: pressed.channelId,
            messageTs: ts,
            card,
          })
        : null;
    if (link === "earlier") {
      return admit(pressed, value.s, request, action, {
        refuse: "surface_mismatch",
        notice: "pressEarlierCard",
      });
    }
    const onIt =
      link !== null &&
      link.agentId.toLowerCase() === pressed.agentId.toLowerCase() &&
      link.channelId === pressed.channelId;
    if (!onIt || link === null) {
      return admit(pressed, value.s, request, action, {
        refuse: "surface_mismatch",
      });
    }
    return admit(pressed, value.s, request, action, {
      channelId: link.channelId,
    });
  }

  async function pendingQuestions(
    caller: Caller,
    value: SlackInteractionValue,
  ): Promise<PendingQuestion[] | null> {
    const listed = await deps.pending.listPendingRequests(caller, value.s);
    const request = listed.items.find(
      (item) => item.request_id === value.r && item.kind === "question",
    );
    return request?.kind === "question" ? request.questions : null;
  }

  async function standing(
    caller: Caller,
    value: SlackInteractionValue,
  ): Promise<SlackPromptResult | "open"> {
    const outcome = await deps.pending.outcome(caller, value.s, value.r);
    if (outcome === null) return "closed";
    if (outcome.state !== "answered") return outcome.state;
    if (outcome.kind === "question") return "answered";
    if (outcome.decision !== "allow") return "denied";
    return outcome.remember === "session" ? "allowedSession" : "allowed";
  }

  async function answer(
    { caller, pressed }: Allowed,
    value: SlackInteractionValue,
    body:
      | SlackPermissionAnswer
      | { kind: "question"; answers: QuestionAnswer[] },
    card: SettleCard,
  ): Promise<string> {
    try {
      await deps.pending.answer(caller, value.s, {
        // Per presser: a replay names whoever pressed first, so another
        // person's press must miss it and read the request as answered.
        idempotencyKey: `slack:${value.r}:${pressed.userId}`,
        body: { request_id: value.r, ...body },
        channelId: pressed.channelId,
      });
    } catch (error) {
      if (!(error instanceof SessionServiceError)) throw error;
      if (error.code === "FORBIDDEN") {
        await notice(pressed, approvalRefusedFor(error));
        return "refused";
      }
      if (reasonCodeOf(error.details) === "session_shared") {
        await tellShared(pressed, value.s);
        return "refused:session_shared";
      }
      const now = REQUEST_GONE_CODES.has(error.code)
        ? await standing(caller, value)
        : "open";
      if (now === "open") {
        deps.logger.warn("Slack answer not taken", {
          agent_id: pressed.agentId,
          code: error.code,
        });
        await notice(pressed, "failed");
        return "failed";
      }
      await card();
      // The card says how it ended; the window it was pressed in is told.
      if (pressed.say !== undefined) {
        await tell(pressed, slackAlreadySaid(pressed.locale, now));
      }
      return "already";
    }
    await card();
    return "answered";
  }

  function handled(agentId: string, outcome: SlackInteractionOutcome) {
    if (outcome.kind === "ok") {
      deps.logger.info("Slack interaction handled", {
        agent_id: agentId,
        result: outcome.result,
      });
    }
  }

  function failedQuietly(
    pressed: Pressed,
    error: unknown,
    value?: SlackInteractionValue,
  ) {
    deps.logger.warn("Slack interaction failed after its answer", {
      agent_id: pressed.agentId,
      session_id: value?.s ?? null,
      request_id: value?.r ?? null,
      error,
    });
  }

  // The card a button's request names; null for a value no card could hold.
  function promptKey(r: string): SurfacePostedCardKey | null {
    const parsed = requestIdSchema.safeParse(r);
    return parsed.success ? { kind: "prompt", requestId: parsed.data } : null;
  }

  function buttonValue(raw: string | undefined): SlackInteractionValue | null {
    try {
      return slackInteractionValueSchema.parse(JSON.parse(raw ?? ""));
    } catch {
      return null;
    }
  }

  const closeCard = createCloseCard(pressHost, {
    answerPress: deps.answerPress,
    channelLeft: (pressed) => channelLeftFor(pressed.agentId, pressed, pressed),
  });
  const owner = createOwnerCardPresses({
    ...pressHost,
    ...deps,
    defer,
    closeCard,
    webUrl: (sessionId) =>
      sessionUrl(new URL(deps.connectUrl).origin, sessionId),
    admit,
    pendingQuestions,
    standing,
    answer,
    buttonValue,
    // The session has no conversation in Slack: its text is outside it.
    cardGuard: (pressed) => cardGuard(pressed, null),
  });
  const requests = createRequestWindow({
    ...pressHost,
    slack: deps.slack,
    asked: deps.asked,
    consoleOrigin: () =>
      deps.connectUrl === "" ? null : new URL(deps.connectUrl).origin,
    buttonValue,
    openWindow,
    standing,
    // One its requester alone saw has no posted row to find it by.
    answer: async (pressed, metadata, actionId, value) => {
      if (await owner.owns(metadata.s)) {
        const card = { threadTs: undefined, responseUrl: metadata.u };
        return owner.act(pressed, card, cardActionKind(actionId), value);
      }
      const card = { message: { ts: metadata.m } };
      const done = await actOn(pressed, card, actionId, value);
      return done.kind === "ok" ? done.result : done.kind;
    },
  });
  const pressAlone = createAlonePress(pressHost, {
    ...deps,
    addressAsk: createAddressAskPress(pressHost, { ...deps, closeCard }),
    ownerCard: owner.press,
    seeAll: (agentId, app, payload) => {
      const { container, response_url: responseUrl } = payload;
      return requests.open(
        agentId,
        app,
        {
          teamId: payload.team.id,
          userId: payload.user.id,
          channelId: payload.channel.id,
          threadTs: container.thread_ts ?? container.message_ts,
        },
        { triggerId: payload.trigger_id, raw: payload.actions[0]?.value },
        (value) => ({
          ts: container.message_ts,
          responseUrl,
          admit: (pressed) => owner.admit(pressed, value, container.thread_ts),
          scope: async () => null,
          over: (allowed) => owner.over(allowed, value, responseUrl),
        }),
      );
    },
    accountAsk: createMcpAskPress(pressHost, { ...deps, closeCard }),
  });

  /**
   * Slack takes the answer to a press within three seconds, and a trigger
   * opens a modal only inside them: a press is answered at once and its
   * work runs after; a form opens as a loading modal and is filled once
   * the presser is judged.
   */
  async function onAction(
    agentId: string,
    app: { workspaceId: string; slackAppId: string; appId: string },
    payload: SlackBlockActionsPayload,
  ): Promise<SlackInteractionOutcome> {
    const [action] = payload.actions;
    if (action?.action_id === SLACK_INTERACTION_ACTIONS.proposalStart) {
      return proposalPress.press(
        agentId,
        app,
        payload,
        action.value,
        deps.proposals,
        PROPOSAL_NOTICES,
      );
    }
    if (action?.action_id === SLACK_INTERACTION_ACTIONS.routineProposalStart) {
      return proposalPress.press(
        agentId,
        app,
        payload,
        action.value,
        deps.routineProposals,
        ROUTINE_PROPOSAL_NOTICES,
      );
    }
    const routineMove = ROUTINE_PRESSES.get(action?.action_id ?? "");
    if (routineMove !== undefined) {
      return pressRoutine(agentId, app, payload, action?.value, routineMove);
    }
    // On the copy in its person's direct messages, as on what they alone saw.
    if (
      action !== undefined &&
      goesByDm(action.action_id) &&
      payload.channel.id.startsWith("D")
    ) {
      return pressAlone(agentId, app, {
        ...payload,
        container: {
          type: "message",
          is_ephemeral: true,
          message_ts: payload.message.ts,
        },
      });
    }
    const press = action && presses.get(action.action_id);
    if (press) return press(agentId, app, payload, action.value);
    if (
      action?.action_id === SLACK_INTERACTION_ACTIONS.listenMentionOnly ||
      action?.action_id === SLACK_INTERACTION_ACTIONS.listenUndo
    ) {
      return pressListen(agentId, app, payload, action);
    }
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.message.thread_ts ?? payload.message.ts,
    };
    if (action?.action_id === SLACK_INTERACTION_ACTIONS.permissionSeeAll) {
      const { ts } = payload.message;
      const press = { triggerId: payload.trigger_id, raw: action.value };
      return requests.open(agentId, app, input, press, (value) => ({
        ts,
        admit: (pressed) =>
          admitOnCard(
            pressed,
            ts,
            value,
            promptKey(value.r),
            "session.approve",
            { pendingRequestId: value.r },
          ),
        scope: async () =>
          (
            await deps.outbox.promptCard({
              sessionId: value.s,
              requestId: value.r,
              channelId: input.channelId,
              messageTs: ts,
            })
          )?.conversationScope,
        over: ({ pressed }) => settle(pressed, ts),
      }));
    }
    const value = buttonValue(action?.value);
    if (action === undefined || value === null) return ok("ignored");
    // The token is read first, like the signing secret, so a press that
    // cannot reach Slack fails where Slack shows it; the language, the
    // decision and the card come after the answer.
    if (action.action_id !== SLACK_INTERACTION_ACTIONS.questionOpen) {
      const botToken = await deps.botToken(app.workspaceId, app.slackAppId);
      if (botToken === null) return ok("refused:no_bot_token");
      defer(async () => {
        const locale = await localeOf(agentId, app, input);
        const pressed = { agentId, ...app, ...input, botToken, locale };
        handled(
          agentId,
          await actOn(pressed, payload, action.action_id, value),
        );
      });
      return ok("accepted");
    }
    // The trigger lasts three seconds: the loading modal waits only on the
    // channel check and the token, so it speaks the default language.
    const loading = DEFAULT_USER_LOCALE;
    const copy = SLACK_PROMPT_MESSAGES[loading];
    const opened = await openWindow(agentId, app, input, {
      triggerId: payload.trigger_id,
      view: slackNoticeView(copy.loading, loading),
    });
    if (typeof opened === "string") return ok(opened);
    const { viewId, botToken } = opened;
    defer(async () =>
      handled(
        agentId,
        await fillView(
          {
            agentId,
            ...app,
            ...input,
            botToken,
            locale: await localeOf(agentId, app, input),
          },
          viewId,
          payload,
          value,
        ),
      ),
    );
    return ok("view_opened");
  }

  async function fillView(
    pressed: Pressed,
    viewId: string,
    payload: PressedCard,
    value: SlackInteractionValue,
  ): Promise<SlackInteractionOutcome> {
    const { locale } = pressed;
    const metadata = {
      s: value.s,
      r: value.r,
      c: pressed.channelId,
      m: payload.message.ts,
      t: pressed.threadTs,
      ...(pressed.say === undefined ? {} : { h: true as const }),
    };
    const show = (said: SlackSaid) =>
      deps.slack
        .updateView(pressed.botToken, {
          viewId,
          view: slackNoticeView(said.text, locale),
        })
        .catch((error: unknown) => {
          failedQuietly(pressed, error, value);
          return tell(pressed, said);
        });
    try {
      const admitted = await admitOnCard(
        pressed,
        payload.message.ts,
        value,
        promptKey(value.r),
        "session.approve",
        { pendingRequestId: value.r },
      );
      if ("refused" in admitted) {
        await show(slackUnavailableSaid(locale));
        return ok(`refused:${admitted.refused}`);
      }
      const questions = await pendingQuestions(admitted.caller, value);
      if (questions === null) {
        const state = await standing(admitted.caller, value);
        await settle(pressed, payload.message.ts);
        await show(slackAlreadySaid(locale, state));
        return ok("already");
      }
      // The card's row names the scope its questions were first shown in.
      const posted = await deps.outbox.promptCard({
        sessionId: value.s,
        requestId: value.r,
        channelId: pressed.channelId,
        messageTs: payload.message.ts,
      });
      if (
        pressed.channelId.startsWith("D") &&
        posted?.sessionShared !== false
      ) {
        await show(slackNoticeSaid(locale, { message: "sharedAnswerOnWeb" }));
        await tellShared(pressed, value.s);
        return ok("refused:session_shared");
      }
      const guard = cardGuard(pressed, posted?.conversationScope);
      const view = await checkedAside(() =>
        slackQuestionView(questions, metadata, pressed.locale, guard),
      );
      if (view === null) {
        await show(slackUnavailableSaid(locale));
        return ok("failed");
      }
      await deps.slack.updateView(pressed.botToken, { viewId, view });
      return ok("view_filled");
    } catch (error) {
      failedQuietly(pressed, error, value);
      await show(slackNoticeSaid(locale, { message: "failed" }));
      return ok("failed");
    }
  }

  /**
   * [Pause] on a routine run's first line, or [Turn back on] on a paused
   * routine's line: answered at once, then the routine's pauser called once
   * and the presser alone told what came of it.
   */
  async function pressRoutine(
    agentId: string,
    app: { workspaceId: string; slackAppId: string; appId: string },
    payload: SlackBlockActionsPayload,
    raw: string | undefined,
    move: keyof RoutinePauser,
  ): Promise<SlackInteractionOutcome> {
    let routineId: string;
    try {
      routineId = slackRoutineValueSchema.parse(JSON.parse(raw ?? "")).t;
    } catch {
      return ok("ignored");
    }
    const input = {
      teamId: payload.team.id,
      userId: payload.user.id,
      channelId: payload.channel.id,
      threadTs: payload.message.thread_ts ?? payload.message.ts,
    };
    const botToken = await deps.botToken(app.workspaceId, app.slackAppId);
    if (botToken === null) return ok("refused:no_bot_token");
    defer(async () => {
      const locale = await localeOf(agentId, app, input);
      const pressed = { agentId, ...app, ...input, botToken, locale };
      const press: RoutinePress = {
        agentId,
        workspaceId: app.workspaceId,
        slackAppId: app.slackAppId,
        appId: app.appId,
        teamId: input.teamId,
        slackUserId: input.userId,
        channelId: input.channelId,
        threadTs: input.threadTs,
        messageTs: payload.message.ts,
        routineId,
      };
      let result: string;
      try {
        result =
          deps.routines === undefined
            ? "unavailable"
            : await deps.routines[move](press);
      } catch (error) {
        failedQuietly(pressed, error);
        result = "unavailable";
      }
      const notices: Partial<Record<string, SlackNoticeMessage>> =
        ROUTINE_PRESS_NOTICES[move];
      // Only a routine that is still there has a page; one not linked yet
      // is shown where to link.
      const origin = new URL(deps.connectUrl).origin;
      await tell(
        pressed,
        slackNoticeSaid(pressed.locale, {
          message: notices[result] ?? "routineResumeUnavailable",
        }),
        [
          "paused",
          "already_paused",
          "resumed",
          "resumed_unposted",
          "already_on",
        ].includes(result)
          ? routineUrl(origin, agentId, routineId)
          : result === "unlinked"
            ? deps.connectUrl
            : undefined,
      );
      handled(agentId, ok(`routine:${result}`));
    });
    return ok("accepted");
  }

  async function actOn(
    pressed: Pressed,
    payload: PressedCard,
    actionId: string,
    value: SlackInteractionValue,
  ): Promise<SlackInteractionOutcome> {
    try {
      if (actionId === SLACK_INTERACTION_ACTIONS.turnContinue) {
        return ok(await continueTurn(pressed, payload.message.ts, value));
      }
      if (actionId === SLACK_INTERACTION_ACTIONS.turnStartFresh) {
        return ok(await tellStartFresh(pressed, payload.message.ts, value));
      }
      const work = await pressWork(pressed, actionId, value);
      if (work !== null) return ok(work);
      if (actionId === SLACK_INTERACTION_ACTIONS.permissionAllowNote) {
        await notice(pressed, "noteRetired");
        return ok("note_retired");
      }
      const kind = cardActionKind(actionId);
      if (!CARD_ACTIONS.has(kind)) return ok("ignored");
      // A press names its request, so the policy reads where a tool
      // permission or question was asked.
      const admitted = await admitOnCard(
        pressed,
        payload.message.ts,
        value,
        promptKey(value.r),
        "session.approve",
        { pendingRequestId: value.r },
      );
      if ("refused" in admitted) return ok(`refused:${admitted.refused}`);
      const card = () => settle(pressed, payload.message.ts);
      const permission = permissionAnswerOf(kind, value);
      if (permission !== null) {
        return ok(await answer(admitted, value, permission, card));
      }
      switch (kind) {
        case SLACK_INTERACTION_ACTIONS.questionOption: {
          const questions = await pendingQuestions(admitted.caller, value);
          const answers =
            questions === null ? null : slackOptionAnswer(questions, value.o);
          if (answers === null) {
            const state = await standing(admitted.caller, value);
            if (state === "open") {
              await notice(pressed, "failed");
              return ok("failed");
            }
            await card();
            return ok("already");
          }
          return ok(
            await answer(admitted, value, { kind: "question", answers }, card),
          );
        }
        default:
          return ok("ignored");
      }
    } catch (error) {
      failedQuietly(pressed, error, value);
      await notice(pressed, "failed");
      return ok("failed");
    }
  }

  /**
   * [Continue] on the notice of a turn its worker's lost lease ended: a new
   * queued turn with that turn's input, for the person who pressed, judged
   * as a message they typed in the thread would be. The session takes one
   * such turn per lost turn, whoever presses and however often.
   */
  async function continueTurn(
    pressed: Pressed,
    ts: string,
    value: SlackInteractionValue,
  ): Promise<string> {
    const turnId = Number(value.r);
    if (!Number.isSafeInteger(turnId) || turnId < 1) return "ignored";
    const admitted = await admitOnCard(
      pressed,
      ts,
      value,
      { kind: "turn", turnId },
      "session.submit",
    );
    if ("refused" in admitted) return `refused:${admitted.refused}`;
    // A later turn already went on from it: no turn, and the button goes.
    const went = await deps.sessions
      .continueTurn(admitted.caller, value.s, { turnId })
      .then(
        () => "continued" as const,
        (error: unknown) => {
          const why = continueRefusedFor(error);
          if (why === null) throw error;
          return why;
        },
      );
    if (went !== "continued" && went !== "superseded") {
      await notice(pressed, went);
      return `refused:${went}`;
    }
    await settle(pressed, ts);
    return went;
  }

  /**
   * The button an earlier release put on the notice of a session that
   * stopped before it answered. It starts nothing: whoever pressed is told,
   * alone, how the session goes on from where it stands now.
   */
  async function tellStartFresh(
    pressed: Pressed,
    ts: string,
    value: SlackInteractionValue,
  ): Promise<string> {
    const turnId = Number(value.r);
    if (!Number.isSafeInteger(turnId) || turnId < 1) return "ignored";
    const admitted = await admitOnCard(
      pressed,
      ts,
      value,
      { kind: "turn", turnId },
      "session.submit",
      { sessionAct: "control" },
    );
    if ("refused" in admitted) return `refused:${admitted.refused}`;
    const now = await deps.sessions.getSession(admitted.caller, value.s);
    const { message } = await noticeToReader(deps, admitted.caller, value.s, {
      message: startFreshPressNotice(now),
    });
    await notice(pressed, message);
    return `told:${message}`;
  }

  // Any button of the session's progress message, judged in its thread.
  const pressWork = createWorkPress(deps, {
    admit: async (pressed, value) =>
      admitOnThread(
        pressed,
        value.s,
        value.r,
        await deps.outbox.progressLink(value.s),
        "session.submit",
      ),
    tell,
    newRequestId,
  });

  async function onSubmit(
    agentId: string,
    app: { workspaceId: string; slackAppId: string; appId: string },
    payload: SlackViewSubmissionPayload,
  ): Promise<SlackInteractionOutcome> {
    if (payload.view.callback_id === SLACK_NOTE_VIEW_CALLBACK) {
      return ok("note_retired", CLEAR);
    }
    if (payload.view.callback_id === SLACK_HOME_UNLINK_CALLBACK) {
      return ok(await submitUnlink(agentId, app, payload), CLEAR);
    }
    if (payload.view.callback_id === SLACK_ROUTINE_PROPOSAL_VIEW_CALLBACK) {
      const started = await proposalPress.submit(
        agentId,
        app,
        payload,
        deps.routineProposals,
      );
      return started.kind === "ok" ? ok(started.result, CLEAR) : started;
    }
    if (payload.view.callback_id !== SLACK_QUESTION_VIEW_CALLBACK) {
      return ok("ignored", CLEAR);
    }
    let metadata: SlackQuestionViewMetadata;
    try {
      metadata = slackQuestionViewMetadataSchema.parse(
        JSON.parse(payload.view.private_metadata),
      );
    } catch {
      return ok("ignored", CLEAR);
    }
    const value: SlackInteractionValue = { s: metadata.s, r: metadata.r };
    let locale: UserLocale = DEFAULT_USER_LOCALE;
    // The form stays open with what was typed, and says why.
    const keepOpen = (result: string, text: string) =>
      ok(result, {
        response_action: "errors",
        errors: {
          [Object.keys(payload.view.state.values)[0] ?? "q0"]: text,
        },
      });

    // What has to be known before the form may close: who submitted, and
    // that the answers fit the request as stored.
    const check = async (): Promise<
      SlackInteractionOutcome | (() => Promise<void>)
    > => {
      const pressed = await pressedFor(agentId, app, {
        teamId: payload.team.id,
        userId: payload.user.id,
        channelId: metadata.c,
        threadTs: metadata.t,
      });
      if (pressed === null) return ok("refused:no_bot_token", CLEAR);
      locale = pressed.locale;
      // The card the form was opened from, as the form names it: checked
      // again now, whatever was checked when it opened.
      // One its requester alone saw has no posted row: its session's
      // attachment to the thread is checked again instead.
      const owned = await owner.owns(metadata.s);
      const admitted = owned
        ? await owner.admit(pressed, value, undefined)
        : await admitOnCard(
            pressed,
            metadata.m,
            value,
            promptKey(metadata.r),
            "session.approve",
            { pendingRequestId: metadata.r },
          );
      if ("refused" in admitted) {
        return ok(`refused:${admitted.refused}`, CLEAR);
      }
      const questions = await pendingQuestions(admitted.caller, value);
      if (questions === null) {
        const state = await standing(admitted.caller, value);
        defer(() => tell(pressed, slackAlreadySaid(pressed.locale, state)));
        return ok("already", CLEAR);
      }
      // Shown to more people since the form opened.
      const posted = pressed.channelId.startsWith("D")
        ? await deps.outbox.promptCard({
            sessionId: value.s,
            requestId: value.r,
            channelId: pressed.channelId,
            messageTs: metadata.m,
          })
        : undefined;
      if (posted !== undefined && posted?.sessionShared !== false) {
        defer(() => tellShared(pressed, value.s));
        return keepOpen(
          "refused:session_shared",
          SLACK_NOTICE_MESSAGES[locale].sharedAnswerOnWeb,
        );
      }
      const parsed = slackQuestionAnswers(
        questions,
        payload.view.state.values,
        pressed.locale,
      );
      if (!parsed.ok) {
        return ok("invalid", {
          response_action: "errors",
          errors: parsed.errors,
        });
      }
      const body = { kind: "question" as const, answers: parsed.answers };
      return async () => {
        try {
          const result = owned
            ? await owner.answered(
                admitted,
                value,
                await answer(admitted, value, body, async () => {}),
              )
            : await answer(admitted, value, body, () =>
                settle(pressed, metadata.m),
              );
          handled(agentId, ok(result));
          if (metadata.h) await deps.home?.redraw(homeAtOf(pressed));
        } catch (error) {
          failedQuietly(pressed, error, value);
          await notice(pressed, "failed");
        }
      };
    };

    const checked = await within(submitDeadlineMs, check());
    // A check that finishes later is dropped: nothing is answered for a
    // form Slack was told to keep open.
    if (checked === "late") {
      return keepOpen("late", SLACK_PROMPT_MESSAGES[locale].retry);
    }
    if (typeof checked !== "function") return checked;
    defer(checked);
    return ok("accepted", CLEAR);
  }

  return {
    async receive(
      request: SlackSignedRequest,
    ): Promise<SlackInteractionOutcome> {
      const receivedAt = performance.now();
      const lookup = admitSecretLookup(deps, request.agentId);
      if (!lookup.ok) {
        return { kind: "rate_limited", retryAfter: lookup.retryAfter };
      }
      const verified = await verifySlackRequest(deps, request, now);
      if (verified === null) return { kind: "unauthorized" };
      const { agentId, app } = verified;
      // Only a signed press is counted, so a forged one takes no one's room.
      const admitted = await deps.gate.admit({ agentId, bot: false });
      if (!admitted.ok) {
        return { kind: "rate_limited", retryAfter: admitted.retryAfter };
      }

      let body: unknown;
      try {
        const form = new URLSearchParams(
          new TextDecoder("utf-8", { fatal: true }).decode(request.rawBody),
        );
        body = JSON.parse(form.get("payload") ?? "");
      } catch {
        return { kind: "bad_request" };
      }
      const parsed = slackInteractionPayloadSchema.safeParse(body);
      if (!parsed.success) return { kind: "bad_request" };
      const target = {
        workspaceId: app.workspaceId,
        slackAppId: app.slackAppId,
        appId: app.appId,
      };
      received.set(target, receivedAt);
      // First: a press on a message one person alone sees may carry no
      // `message`, and is never one of the cards below.
      const alone = slackEphemeralBlockActionsPayloadSchema.safeParse(
        parsed.data,
      );
      if (alone.success) {
        if (alone.data.api_app_id !== app.appId) return ok("app_mismatch");
        return pressAlone(agentId, target, alone.data);
      }
      const home = slackHomeActionsPayloadSchema.safeParse(parsed.data);
      if (home.success) {
        if (home.data.api_app_id !== app.appId) return ok("app_mismatch");
        const view = await withReadNote(home.data.view, deps.viewSeals);
        if (view === null) {
          const { id: viewId } = home.data.view;
          defer(async () => {
            const botToken = await deps.botToken(
              target.workspaceId,
              target.slackAppId,
            );
            if (botToken === null) return;
            await deps.slack.updateView(botToken, {
              viewId,
              view: await unreadableView(agentId, target, home.data),
            });
          });
          return ok("refused:view_note");
        }
        const over =
          view.callback_id === SLACK_REQUEST_CALLBACK
            ? requests.press
            : pressHome;
        return over(agentId, target, { ...home.data, view });
      }
      const actions = slackBlockActionsPayloadSchema.safeParse(parsed.data);
      if (actions.success) {
        if (actions.data.api_app_id !== app.appId) return ok("app_mismatch");
        const pressed = await pressInCodeChannel(deps, target, actions.data);
        return onAction(agentId, target, pressed);
      }
      const submit = slackViewSubmissionPayloadSchema.safeParse(parsed.data);
      if (submit.success) {
        if (submit.data.api_app_id !== app.appId) {
          return ok("app_mismatch", CLEAR);
        }
        const view = await withReadNote(submit.data.view, deps.viewSeals);
        if (view === null) {
          return ok("refused:view_note", {
            response_action: "update",
            view: await unreadableView(agentId, target, submit.data),
          });
        }
        return onSubmit(agentId, target, { ...submit.data, view });
      }
      const chosen = slackMessageActionPayloadSchema.safeParse(parsed.data);
      if (chosen.success) {
        return (chosen.data.api_app_id ?? app.appId) === app.appId
          ? pressAskMenu(agentId, target, chosen.data)
          : ok("app_mismatch");
      }
      if (
        parsed.data.type === "block_actions" ||
        parsed.data.type === "view_submission"
      ) {
        return { kind: "bad_request" };
      }
      return ok("ignored");
    },
  };
}
