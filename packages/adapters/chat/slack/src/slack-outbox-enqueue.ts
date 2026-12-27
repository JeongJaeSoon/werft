import {
  agentBudgetUrl,
  BUDGET_ACCOUNT_NOTICE,
  type BudgetZeroReader,
  budgetReserveNotice,
  budgetZeroNotice,
  costUsdSchema,
  DEFAULT_USER_LOCALE,
  egressDeniedText,
  eventText,
  eventToolCall,
  finalReplyText,
  inBudgetTimeZone,
  isLostWorkerTurnReason,
  ownAccountsUnusedText,
  SLACK_NOTICE_MESSAGES,
  type SlackNoticeMessage,
  type SlackSaid,
  slackMirrorCorrelationIdSchema,
  slackNoticeSaid,
  slackNoticeText,
  TURN_STALLED_REASON,
  TURN_STORAGE_UNAVAILABLE_REASON,
  TURN_TOOL_CALL_LIMIT_REASON,
  type UserLocale,
} from "@werft-ai/contracts";
import type {
  SurfaceAfterTurnReply,
  SurfaceCapacityWait,
  SurfaceOutboxBody,
  SurfaceOutboxDue,
  SurfaceOutboxEntry,
  SurfaceOutboxWriter,
  SurfacePendingPrompt,
  SurfaceProgressDue,
  SurfaceUnansweredTurn,
  SurfaceUnpostedInstruction,
  SurfaceWorkReportDue,
  UnmirroredWebInput,
} from "@werft-ai/platform";
import {
  askAgainAfter,
  asWerftNotice,
  wentOnFromSaveText,
} from "@werft-ai/platform";
import {
  SlackApiError,
  type SlackDirectMessageApi,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import {
  endedRow,
  enqueueEachOrThrow,
  type SlackEnqueueEach,
  type SlackEnqueueErrors,
} from "./slack-enqueue-each.ts";
import { slackHideBlocks } from "./slack-hide-ask.ts";
import type { SlackInboxLogger } from "./slack-inbox.ts";
import type {
  SlackNoticeSink,
  SlackThreadNoticeEntry,
  SlackThreadNoticeRecord,
} from "./slack-notice-sink.ts";
import {
  SLACK_OUTBOX_MESSAGES,
  sessionUrl,
  slackInstructionSender,
  slackOutboxGuard,
} from "./slack-outbox-render.ts";
import { slackProgressBody } from "./slack-progress-message.ts";
import { slackPromptSays } from "./slack-prompt-said.ts";
import {
  consoleLink,
  escapeMrkdwn,
  mention,
  plain,
  slackOwnershipLostNotice,
  slackPromptMessage,
} from "./slack-prompts.ts";
import { slackRestartedBlocks } from "./slack-restart-notice.ts";
import { slackWerftSaid } from "./slack-werft-said.ts";

/** Enqueues the instructions sent from the web or the API, once each. */
export async function enqueueSlackInstructions(deps: {
  outbox: Pick<SurfaceOutboxDue, "unpostedInstructions"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  limit: number;
}): Promise<number> {
  const keyOf = (turn: SurfaceUnpostedInstruction) =>
    `instruction:${turn.sessionLinkId}:${turn.turnId}`;
  const put = async (turn: SurfaceUnpostedInstruction) => {
    const username = slackInstructionSender(
      turn.channel,
      turn.senderName,
      turn.locale ?? DEFAULT_USER_LOCALE,
    );
    await deps.outbox.enqueue({
      workspaceId: turn.workspaceId,
      agentId: turn.agentId,
      appId: turn.slackAppId,
      installationId: turn.installationId,
      kind: "instruction",
      channelId: turn.channelId,
      threadTs: turn.threadTs,
      surfaceUserId: null,
      sessionId: turn.sessionId,
      sessionLinkId: turn.sessionLinkId,
      body: {
        text: turn.message,
        sender:
          turn.senderSlackUserId === null
            ? { username }
            : { username, slack_user_id: turn.senderSlackUserId },
      },
      dedupeKey: keyOf(turn),
      sources: turn.sources,
      sourcesTurn: turn.turnId,
    });
    return true;
  };
  return (deps.each ?? enqueueEachOrThrow)({
    name: "instructions",
    limit: deps.limit,
    read: (limit) => deps.outbox.unpostedInstructions(limit),
    endsAs: (turn) =>
      endedRow(turn, { kind: "instruction", dedupeKey: keyOf(turn) }),
    put,
  });
}

/**
 * Until when no DM is opened after `conversations.open` failed, and how many
 * times in a row it did: kept across passes by the role, as a judgment's
 * wait is (`askAgainAfter`).
 */
export type SlackDmOpenWait = { until: number; streak: number };

/**
 * Enqueues each web input owed a Slack mirror, once: shown as an instruction
 * from the web is, its sources the input itself. A DM no topic placed yet is
 * opened first, for this person's own message alone; one the app may not
 * open, or Slack refused to, or a DM turned off, leaves the input on the web.
 * Slack not answering, or rate-limiting, leaves it for a later pass, until
 * the outbox's hold ends it: no DM is opened until `dmOpenWait` is over.
 */
export async function enqueueSlackInputMirrors(deps: {
  outbox: Pick<SurfaceOutboxDue, "unmirroredInputs" | "dropInputMirror"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  slack: SlackDirectMessageApi;
  /** Null without a master key: a DM is not opened, and the input waits. */
  botToken:
    | ((workspaceId: string, slackAppId: string) => Promise<string | null>)
    | null;
  logger: Pick<SlackInboxLogger, "warn">;
  limit: number;
  dmOpenWait: SlackDmOpenWait;
  now: () => number;
}): Promise<number> {
  const wait = deps.dmOpenWait;
  const put = async (input: UnmirroredWebInput) => {
    if (input.place === "web_only") {
      await deps.outbox.dropInputMirror(input.inputId);
      return false;
    }
    let place: { channelId: string; threadTs: string };
    if (input.place === "known") place = input;
    else {
      if (deps.now() < wait.until) return false;
      const token =
        deps.botToken === null
          ? null
          : await deps.botToken(input.workspaceId, input.slackAppId);
      if (token === null) return false;
      try {
        place = {
          channelId: await deps.slack.openDirectMessage(token, input.dmUserId),
          threadTs: "",
        };
        wait.streak = 0;
      } catch (error) {
        const refused =
          error instanceof SlackApiError &&
          error.answered &&
          !(error instanceof SlackRateLimitedError);
        // A rate limit waits as it asked; no answer, one unread or a 5xx
        // from 10 s, doubling to 5 min.
        if (!refused) {
          wait.streak += 1;
          wait.until =
            deps.now() +
            askAgainAfter(
              wait.streak,
              error instanceof SlackRateLimitedError && error.retryAfterStated
                ? error.retryAfterSeconds * 1000
                : 0,
            );
        }
        deps.logger.warn(
          refused
            ? "Slack refused to open a person's DM; their web input stays on the web"
            : "Slack DM could not be opened; the web input waits for the next pass",
          {
            input_id: input.inputId,
            error_code: error instanceof SlackApiError ? error.code : null,
          },
        );
        if (refused) await deps.outbox.dropInputMirror(input.inputId);
        return false;
      }
    }
    const username = slackInstructionSender(
      "web",
      input.senderName,
      input.locale ?? DEFAULT_USER_LOCALE,
    );
    await deps.outbox.enqueue({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      appId: input.slackAppId,
      installationId: input.installationId,
      kind: "input_mirror",
      channelId: place.channelId,
      threadTs: place.threadTs,
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: {
        text: input.body,
        sender:
          input.senderSlackUserId === null
            ? { username }
            : { username, slack_user_id: input.senderSlackUserId },
      },
      dedupeKey: `input_mirror:${input.inputId}`,
      sources: { direct: [{ input_id: input.inputId }], inherited: [] },
      inputId: input.inputId,
      correlationId: slackMirrorCorrelationIdSchema.parse(crypto.randomUUID()),
    });
    return true;
  };
  return (deps.each ?? enqueueEachOrThrow)({
    name: "input_mirrors",
    limit: deps.limit,
    read: (limit) => deps.outbox.unmirroredInputs(limit),
    endsAs: (input) =>
      endedRow(input, {
        kind: "input_mirror",
        dedupeKey: `input_mirror:${input.inputId}`,
        inputId: input.inputId,
      }),
    put,
    // It stays on the web, and what waited for its thread closes.
    end: (input) => deps.outbox.dropInputMirror(input.inputId),
  });
}

/** One outbox row per turn and kind: what makes a turn answered. */
export function slackTurnDedupeKey(
  state: SurfaceUnansweredTurn["state"],
  sessionLinkId: string,
  turnId: number,
): string {
  return `${state === "completed" ? "reply" : "failure"}:${sessionLinkId}:${turnId}`;
}

/**
 * A budget account's refusal of a session's call: what is left being too
 * little for it when its reserve alone took the account over its line, or
 * other calls holding it, with no amount; else whose limit it is. A refusal
 * an older image kept has no cost and reads as the limit reached.
 */
function budgetRefusalSaid(
  locale: UserLocale,
  refusal: NonNullable<SurfaceUnansweredTurn["budgetRefusal"]>,
  /** Who reads a refusal over no budget; null outside the workspace. */
  zeroReader: BudgetZeroReader | null,
  /** Whether the thread may be told why the budget refused. */
  tellable: boolean,
): SlackSaid {
  if (refusal.zero) {
    return slackNoticeSaid(locale, budgetZeroNotice(zeroReader));
  }
  if (!tellable) return slackNoticeSaid(locale, { message: "budgetUntold" });
  const message = costUsdSchema.safeParse(refusal.reserveCost).success
    ? budgetReserveNotice(tellable, false, refusal.held)
    : BUDGET_ACCOUNT_NOTICE[refusal.owner];
  const { tells, text } = slackNoticeSaid(locale, { message });
  return {
    tells,
    text: inBudgetTimeZone(text, refusal.timeZone, refusal.liftsOn),
  };
}

export function slackPromptDedupeKey(
  sessionLinkId: string,
  requestId: string,
): string {
  return `prompt:${sessionLinkId}:${requestId}`;
}

/**
 * The last thing the model wrote between its last two questions, the events
 * ending with the later one's tool call: its answer to what came in between.
 */
export function saidBetweenQuestions(
  events: SurfaceUnansweredTurn["events"],
): string {
  const calls = events.map(({ payload }) => eventToolCall(payload)?.name);
  const asks = calls.filter((name) => name !== undefined).at(-1);
  if (asks === undefined) return "";
  const end = calls.lastIndexOf(asks);
  let parts: string[] = [];
  let after = true;
  for (const [index, { payload }] of events.slice(0, end).entries()) {
    const text = eventText(payload);
    if (calls[index] !== undefined) {
      after = true;
      if (calls[index] === asks) parts = [];
    } else if (text !== null && text.trim() !== "") {
      parts = after ? [text] : [...parts, text];
      after = false;
    }
  }
  return parts.join("\n\n").trim();
}

/**
 * The start of the outbox keys the cleanup's lines carry. The outbox's claim
 * takes such a failure notice to a muted thread too; it compares this same
 * spelling (packages/db session-cleanup-notice.ts).
 */
export const SESSION_CLEANUP_NOTICE_KEY_PREFIX = "session_cleanup_notice:";

/**
 * The outbox key of a thread line said once per `onceKey`. A cleanup line's
 * `onceKey` already starts as its key must, so it is the key as it is.
 */
export function slackThreadNoticeDedupeKey(onceKey: string): string {
  return onceKey.startsWith(SESSION_CLEANUP_NOTICE_KEY_PREFIX)
    ? onceKey
    : `thread_notice:${onceKey}`;
}

const noticeLines = (
  locale: UserLocale,
  { notice, more = [] }: Pick<SlackThreadNoticeRecord, "notice" | "more">,
) => [notice, ...more].map((line) => slackNoticeText(locale, line)).join(" ");

/** The lines that say the agent is stopped, no longer true once it is not. */
const SAYS_STOPPED: readonly SlackNoticeMessage[] = [
  "agentInactive",
  "workspaceStopped",
];

const underStop = ({
  notice,
  unasked,
}: Pick<SlackThreadNoticeRecord, "notice" | "unasked">): Pick<
  SurfaceOutboxBody,
  "under_stop"
> =>
  unasked
    ? {}
    : { under_stop: SAYS_STOPPED.includes(notice.message) ? "only" : "goes" };

/**
 * Refusal notices become ephemeral outbox rows, one per onceKey, in the
 * language of the user the reader's Slack account is linked to, else the
 * one the agent's card fixes, as the thread's lines are.
 */
export function createOutboxSlackNoticeSink(
  outbox: SurfaceOutboxWriter,
): SlackNoticeSink {
  const threadEntry = async (notice: SlackThreadNoticeRecord) =>
    slackThreadNoticeEntry(
      notice,
      notice.locale ??
        (notice.readerSlackUserId === undefined
          ? null
          : await outbox.readerLocale({
              workspaceId: notice.workspaceId,
              teamId: notice.teamId,
              surfaceUserId: notice.readerSlackUserId,
              agentId: notice.agentId,
            })) ??
        DEFAULT_USER_LOCALE,
    );
  return {
    async record(notice) {
      const locale =
        notice.locale ??
        (await outbox.readerLocale({
          workspaceId: notice.workspaceId,
          teamId: notice.teamId,
          surfaceUserId: notice.slackUserId,
          agentId: notice.agentId,
        })) ??
        DEFAULT_USER_LOCALE;
      const {
        message: tells,
        count: _count,
        time: _time,
        ...link
      } = notice.notice;
      const hideBlocks = slackHideBlocks(
        locale,
        notice.notice,
        notice.threadTs,
      );
      await outbox.enqueue({
        workspaceId: notice.workspaceId,
        agentId: notice.agentId,
        appId: notice.slackAppId,
        installationId: notice.installationId,
        kind: "notice",
        channelId: notice.channelId,
        threadTs: notice.threadTs,
        surfaceUserId: notice.slackUserId,
        sessionId: null,
        sessionLinkId: null,
        body: {
          tells,
          text: noticeLines(locale, notice),
          locale,
          ...underStop(notice),
          ...link,
          ...(hideBlocks === undefined ? {} : { blocks: hideBlocks }),
          ...(notice.threadIfRefused ? { thread_if_refused: true } : {}),
          ...(notice.aloneInChannel ? { alone_in_channel: true } : {}),
        },
        dedupeKey: notice.unlessThreadLine
          ? slackThreadNoticeDedupeKey(notice.onceKey)
          : `notice:${notice.onceKey}`,
      });
    },
    async recordInThread(notice) {
      await outbox.enqueue(await threadEntry(notice));
    },
    threadEntry,
  };
}

/**
 * A thread line's outbox row, posted like a turn that could not go on: in
 * the thread, for everyone there, in `locale`. The kind is the thread
 * notice's, a stop's line too: nothing counts a failure by kind, only by
 * how the send went.
 */
export function slackThreadNoticeEntry(
  notice: SlackThreadNoticeRecord,
  locale: UserLocale,
): SlackThreadNoticeEntry {
  const { message: tells, count: _count, time: _time, ...link } = notice.notice;
  const text = noticeLines(locale, notice);
  // A connect card: the words over [connectInConsole]. Without a link it is
  // safe to show, the words go as the thread's line.
  const [button] = notice.connectCard
    ? consoleLink(SLACK_NOTICE_MESSAGES[locale].connectInConsole, link.link_url)
    : [];
  const card =
    button !== undefined
      ? [
          ...(slackWerftSaid(tells, escapeMrkdwn(text)) ?? []),
          { type: "actions", elements: [button] },
        ]
      : notice.restarted?.items.length
        ? [
            ...(slackWerftSaid(tells, text) ?? []),
            ...slackRestartedBlocks(locale, notice.restarted),
          ]
        : null;
  return {
    workspaceId: notice.workspaceId,
    agentId: notice.agentId,
    appId: notice.slackAppId,
    installationId: notice.installationId,
    kind: "failure_notice",
    channelId: notice.channelId,
    threadTs: notice.threadTs,
    surfaceUserId: null,
    sessionId: notice.sessionId,
    sessionLinkId: notice.sessionLinkId,
    body: {
      tells,
      text,
      locale,
      ...underStop(notice),
      ...link,
      ...(card === null ? {} : { blocks: card }),
      ...(notice.held === undefined
        ? {}
        : {
            held_from_ts: notice.held.fromTs,
            held_turns: notice.held.turns,
            ...(notice.held.hidden ? { held_kind: "hidden" } : {}),
            ...(notice.held.bots ? { held_kind: "bot_talk" } : {}),
          }),
    },
    dedupeKey: slackThreadNoticeDedupeKey(notice.onceKey),
  };
}

/** How long a worker waits for room before its thread hears of it. */
export const SLACK_CAPACITY_WAIT_NOTICE_MS = 30_000;

/** A progress link's one progress message, for the task's whole life. */
export function slackProgressKey(sessionLinkId: string): string {
  return `progress:${sessionLinkId}`;
}

/** Update `update` (1-based) of a link's progress message, showing `state`. */
export function slackProgressDedupeKey(
  sessionLinkId: string,
  update: number,
  state: string,
): string {
  return `progress:${sessionLinkId}:${update}:${state}`;
}

/**
 * Puts up, or updates, each progress link's progress message when what it
 * should show changed: the first update posts it in the link's thread, the
 * start notice of the work, and later ones edit it in place, which notifies
 * no one. A worker's wait for room shows there instead of its own notice.
 */
export async function enqueueSlackProgress(deps: {
  outbox: Pick<SurfaceOutboxDue, "progressDue"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  consoleOrigin: string | null;
  limit: number;
}): Promise<number> {
  const progressDue = deps.outbox.progressDue;
  if (progressDue === undefined) return 0;
  const each = deps.each ?? enqueueEachOrThrow;
  let enqueued = 0;
  // Until none is owed, so a link that closes this pass is not left showing
  // an old stage behind a full batch of others; a round that adds nothing
  // (its rows refused or already in) ends it.
  for (let round = 0; round < SLACK_PROGRESS_ROUNDS; round += 1) {
    let owed = 0;
    const added = await each({
      name: "progress",
      limit: deps.limit,
      read: async (limit) => {
        const due = await progressDue.call(
          deps.outbox,
          limit,
          SLACK_CAPACITY_WAIT_NOTICE_MS,
        );
        owed = due.length;
        return due;
      },
      endsAs: (row) => endedRow(row, progressRowOf(row)),
      put: async (row) => (await enqueueProgress(deps, row)) === "enqueued",
    });
    enqueued += added;
    if (owed < deps.limit || added === 0) break;
  }
  return enqueued;
}

/** At most this many batches of progress updates a pass. */
export const SLACK_PROGRESS_ROUNDS = 10;

const progressRowOf = (row: SurfaceProgressDue) => ({
  kind: "progress" as const,
  dedupeKey: slackProgressDedupeKey(
    row.sessionLinkId,
    row.updates + 1,
    row.state,
  ),
  progressKey: slackProgressKey(row.sessionLinkId),
});

function enqueueProgress(
  deps: {
    outbox: Pick<SurfaceOutboxWriter, "enqueue">;
    consoleOrigin: string | null;
  },
  row: SurfaceProgressDue,
) {
  return deps.outbox.enqueue({
    workspaceId: row.workspaceId,
    agentId: row.agentId,
    appId: row.slackAppId,
    installationId: row.installationId,
    channelId: row.channelId,
    threadTs: row.threadTs,
    surfaceUserId: null,
    sessionId: row.sessionId,
    sessionLinkId: row.sessionLinkId,
    body: slackProgressBody({
      row,
      locale: row.locale ?? DEFAULT_USER_LOCALE,
      linkUrl: sessionUrl(deps.consoleOrigin, row.sessionId),
      nowSeconds: Date.now() / 1000,
    }),
    sources: row.sources,
    sourcesTurn: row.sourcesTurn,
    ...progressRowOf(row),
  });
}

/** One line per link and report: a start once, a person needed once a wait. */
export function slackWorkReportDedupeKey(
  sessionLinkId: string,
  report: SurfaceWorkReportDue["report"],
  turnId: number | null,
  round: number | null,
): string {
  if (report === "started") return `work_start:${sessionLinkId}`;
  // One wait on a person, whichever way it reads.
  const wait = report === "unanswered" ? "recovery" : report;
  const key = `needs_person:${sessionLinkId}:${wait}:${turnId}`;
  return round === null ? key : `${key}:${round}`;
}

const WORK_REPORT_MESSAGES = {
  started: "workStarted",
  needs_input: "needsPersonInput",
  recovery: "needsPersonRecovery",
  unanswered: "startFresh",
} as const satisfies Record<SurfaceWorkReportDue["report"], SlackNoticeMessage>;

/**
 * Enqueues what a link that hears only of its work's ends says beside its
 * turns' replies: a `notify_only` thread's start line, and a person needed
 * where no card asks, calling whoever started the work.
 */
export async function enqueueSlackWorkReports(deps: {
  outbox: Pick<SurfaceOutboxDue, "workReportsDue"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  consoleOrigin: string | null;
  limit: number;
}): Promise<number> {
  const workReportsDue = deps.outbox.workReportsDue;
  if (workReportsDue === undefined) return 0;
  const keyOf = (row: SurfaceWorkReportDue) =>
    slackWorkReportDedupeKey(
      row.sessionLinkId,
      row.report,
      row.turnId,
      row.round,
    );
  const put = async (row: SurfaceWorkReportDue) => {
    const link_url = sessionUrl(deps.consoleOrigin, row.sessionId);
    const locale = row.locale ?? DEFAULT_USER_LOCALE;
    const asker = row.report === "started" ? null : row.requesterSlackUserId;
    await deps.outbox.enqueue({
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      appId: row.slackAppId,
      installationId: row.installationId,
      // A thread notice for everyone there, like a wait for room.
      kind: "failure_notice",
      channelId: row.channelId,
      threadTs: row.threadTs,
      surfaceUserId: null,
      sessionId: row.sessionId,
      sessionLinkId: row.sessionLinkId,
      body: {
        tells: WORK_REPORT_MESSAGES[row.report],
        // The allowlist lets the mention through; the text has to hold it.
        text: `${asker === null ? "" : `${mention(asker)} `}${SLACK_NOTICE_MESSAGES[locale][WORK_REPORT_MESSAGES[row.report]]}`,
        locale,
        ...(link_url === undefined ? {} : { link_url }),
        ...(asker === null ? {} : { mention_user_ids: [asker] }),
      },
      dedupeKey: keyOf(row),
    });
    return true;
  };
  return (deps.each ?? enqueueEachOrThrow)({
    name: "work_reports",
    limit: deps.limit,
    read: (limit) => workReportsDue.call(deps.outbox, limit),
    endsAs: (row) =>
      endedRow(row, { kind: "failure_notice", dedupeKey: keyOf(row) }),
    put,
  });
}

/** One notice per thread per launch that waits: a wait is told once. */
export function slackCapacityWaitDedupeKey(
  sessionLinkId: string,
  executionId: string,
  generation: number,
): string {
  return `capacity_wait:${sessionLinkId}:${executionId}:${generation}`;
}

/**
 * Tells each thread, once, that its session's worker waits for room. Nothing
 * says when room is found; if none is, the failed turns' notice says so.
 */
export async function enqueueSlackCapacityWaits(deps: {
  outbox: Pick<SurfaceOutboxDue, "capacityWaits"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  consoleOrigin: string | null;
  limit: number;
}): Promise<number> {
  const capacityWaits = deps.outbox.capacityWaits;
  if (capacityWaits === undefined) return 0;
  const keyOf = (wait: SurfaceCapacityWait) =>
    slackCapacityWaitDedupeKey(
      wait.sessionLinkId,
      wait.executionId,
      wait.generation,
    );
  const put = async (wait: SurfaceCapacityWait) => {
    const link_url = sessionUrl(deps.consoleOrigin, wait.sessionId);
    const locale = wait.locale ?? DEFAULT_USER_LOCALE;
    await deps.outbox.enqueue({
      workspaceId: wait.workspaceId,
      agentId: wait.agentId,
      appId: wait.slackAppId,
      installationId: wait.installationId,
      // A thread notice for everyone there, like a failed turn's.
      kind: "failure_notice",
      channelId: wait.channelId,
      threadTs: wait.threadTs,
      surfaceUserId: null,
      sessionId: wait.sessionId,
      sessionLinkId: wait.sessionLinkId,
      body: {
        ...slackNoticeSaid(locale, { message: "capacityWait" }),
        locale,
        ...(link_url === undefined ? {} : { link_url }),
      },
      dedupeKey: keyOf(wait),
    });
    return true;
  };
  return (deps.each ?? enqueueEachOrThrow)({
    name: "capacity_waits",
    limit: deps.limit,
    read: (limit) =>
      capacityWaits.call(deps.outbox, limit, SLACK_CAPACITY_WAIT_NOTICE_MS),
    endsAs: (wait) =>
      endedRow(wait, { kind: "failure_notice", dedupeKey: keyOf(wait) }),
    put,
  });
}

// Where a person signs in to the accounts of their own.
const ownAccountsUrl = (consoleOrigin: string | null) =>
  consoleOrigin === null
    ? undefined
    : new URL("/account#linked-accounts", consoleOrigin).toString();

// The agent's connections tab, where its admin sees blocked addresses and
// asks for them.
const agentAccessUrl = (consoleOrigin: string | null, agentId: string) =>
  consoleOrigin === null
    ? undefined
    : new URL(
        `/agents/${encodeURIComponent(agentId)}?tab=connect#con-addr`,
        consoleOrigin,
      ).toString();

/**
 * A cut-off turn's notice with whose routine's run it was, after the
 * routine's name, under what happened and above the button.
 */
function withOutsideRoutine(
  notice: ReturnType<typeof slackOwnershipLostNotice>,
  locale: UserLocale,
  routine: SurfaceUnansweredTurn["outsideRoutine"],
): typeof notice {
  if (routine === undefined) return notice;
  const copy = SLACK_NOTICE_MESSAGES[locale];
  const whose =
    routine.by === "guest"
      ? copy.cutRoutineOfGuest
      : copy.cutRoutineUnconfirmed;
  const line = routine.name === null ? whose : `'${routine.name}' · ${whose}`;
  const [happened, ...rest] = notice.blocks;
  return {
    tells:
      routine.by === "guest" ? "cutRoutineOfGuest" : "cutRoutineUnconfirmed",
    // Read as mrkdwn, unlike the plain block: a routine's name is a person's.
    text: `${notice.text}\n${escapeMrkdwn(line)}`,
    blocks: [happened, { type: "section", text: plain(line) }, ...rest],
  };
}

const TOOLS_SKIPPED = {
  shared_channel: "workspaceToolsSharedChannel",
  requester: "workspaceToolsRequester",
  unconfirmed: "workspaceToolsUnconfirmed",
  earlier_requester: "workspaceToolsEarlierRequester",
  agent_turn: "workspaceToolsAgentTurn",
} as const;

/** Enqueues the reply or failure notice of turns that lack one. */
export async function enqueueSlackTurnAnswers(deps: {
  outbox: Pick<SurfaceOutboxDue, "unansweredTurns"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  /** The lines beside an answer still to go in; the role's, over passes. */
  notes?: SlackEnqueueErrors["notes"];
  consoleOrigin: string | null;
  limit: number;
}): Promise<number> {
  const each = deps.each ?? enqueueEachOrThrow;
  const notes = deps.notes ?? new Map<string, SurfaceOutboxEntry>();
  // Its turn is answered by then, so no read finds such a line again.
  const putNotes = () =>
    each({
      name: "answer_notes",
      limit: deps.limit,
      read: async () => [...notes.values()],
      endsAs: (note) => ({
        ...note,
        body: { text: "" },
        givenUp: true as const,
      }),
      put: async (note) => {
        await deps.outbox.enqueue(note);
        return notes.delete(note.dedupeKey);
      },
      end: async (note) => notes.delete(note.dedupeKey),
    });
  const put = async (turn: SurfaceUnansweredTurn) => {
    const link_url = sessionUrl(deps.consoleOrigin, turn.sessionId);
    const locale = turn.locale ?? DEFAULT_USER_LOCALE;
    // How the turn ended decides its notice: one its worker's going away
    // ended says so, whatever was refused before the worker went, and so
    // does one its worker ended for a store it could not reach.
    const ownershipLost =
      turn.state === "failed" &&
      (isLostWorkerTurnReason(turn.terminalReason) ||
        turn.terminalReason === TURN_STORAGE_UNAVAILABLE_REASON);
    // After a turn of unknown outcome with no save point before it, the
    // thread's next message starts over.
    const startFresh = !ownershipLost && turn.startFreshOffered === true;
    const refusal =
      turn.state === "completed" || ownershipLost || startFresh
        ? null
        : turn.budgetRefusal;
    // One of the session's own limits: the owner's Session rules lift it,
    // not waiting, so it is told in place of "try again".
    const sessionLimit =
      turn.state === "completed" || ownershipLost || startFresh
        ? null
        : (turn.sessionLimit ?? null);
    // A budget account's later refusal goes to the person who asked alone;
    // the first, and every one in a direct message, to the thread.
    const alone =
      refusal != null &&
      (!refusal.first || refusal.zero === true) &&
      !turn.channelId.startsWith("D") &&
      turn.requesterSlackUserId !== null
        ? turn.requesterSlackUserId
        : null;
    // A cut-off turn the platform runs again by itself says only that, once:
    // there is nothing for a person to press.
    const retrying = ownershipLost && turn.cutTurnRetry === "again";
    // A turn its worker's lost lease ended says so in place of "try again",
    // with the button that goes on from it; the last run of a cut-off turn's
    // input says it was tried.
    const card =
      ownershipLost && !retrying
        ? withOutsideRoutine(
            slackOwnershipLostNotice({
              locale,
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              reason: turn.terminalReason,
              ...(turn.cutTurnRetry === "gave_up" ? { gaveUp: true } : {}),
              ...(turn.reachedOutside ? { reachedOutside: true } : {}),
              ...(link_url === undefined ? {} : { linkUrl: link_url }),
            }),
            locale,
            turn.outsideRoutine,
          )
        : null;
    // A workspace admin reading a budget line no one else does is given the
    // page that sets the budget, in place of the session's link.
    const budgetUrl =
      refusal != null &&
      turn.budgetZeroReader?.role === "admin" &&
      (alone !== null || turn.channelId.startsWith("D")) &&
      (refusal.zero === true ||
        (turn.budgetTellable === true &&
          refusal.owner === "agent" &&
          !costUsdSchema.safeParse(refusal.reserveCost).success))
        ? agentBudgetUrl(deps.consoleOrigin, turn.agentId)
        : undefined;
    const answer =
      turn.state === "completed" ? finalReplyText(turn.events) : "";
    const notice = (message: SlackNoticeMessage) =>
      slackNoticeSaid(locale, { message });
    /** What Werft says in an answer's place; null for an answer. */
    const said: SlackSaid | null =
      turn.state === "completed"
        ? answer !== ""
          ? null
          : {
              tells: "answer.empty",
              text: SLACK_OUTBOX_MESSAGES[locale].emptyReply,
            }
        : retrying
          ? notice("cutTurnRetrying")
          : card !== null
            ? { tells: card.tells, text: card.text }
            : startFresh
              ? notice("startFresh")
              : refusal != null
                ? budgetRefusalSaid(
                    locale,
                    refusal,
                    turn.budgetZeroReader ?? null,
                    turn.budgetTellable ?? false,
                  )
                : sessionLimit !== null
                  ? notice(
                      sessionLimit === "spend"
                        ? "sessionLimitSpend"
                        : "sessionLimitUnknownPrice",
                    )
                  : turn.terminalReason === "no_capacity"
                    ? notice(
                        turn.sessionPaused ? "noCapacityPaused" : "noCapacity",
                      )
                    : turn.terminalReason === TURN_TOOL_CALL_LIMIT_REASON
                      ? notice("toolCallLimit")
                      : turn.terminalReason === TURN_STALLED_REASON
                        ? notice("turnStalled")
                        : notice("failed");
    const text = said?.text ?? answer;
    // Said once: in a channel to the person who asked alone, and of a turn
    // no one asked for only in the session's record; in a direct message,
    // where no one else reads, under the turn's own answer.
    const skipped =
      turn.workspaceToolsSkipped == null ||
      card !== null ||
      retrying ||
      alone !== null
        ? null
        : notice(TOOLS_SKIPPED[turn.workspaceToolsSkipped]);
    const githubRefused =
      turn.githubRefused !== true || card !== null || retrying || alone !== null
        ? null
        : notice("githubRefused");
    const otherAccount: SlackSaid | null =
      !turn.ownAccountsUnused?.length ||
      card !== null ||
      retrying ||
      alone !== null
        ? null
        : {
            tells: "ownAccountSignIn",
            text: ownAccountsUnusedText(
              locale,
              turn.ownAccountsUnused,
              ownAccountsUrl(deps.consoleOrigin),
            ),
          };
    const blocked =
      !turn.egressDenied?.length || card !== null || retrying || alone !== null
        ? null
        : turn.egressDenied;
    const addresses =
      blocked === null || turn.egressWithheld
        ? null
        : egressDeniedText(
            locale,
            blocked,
            agentAccessUrl(deps.consoleOrigin, turn.agentId),
          );
    const direct = turn.channelId.startsWith("D");
    const denied =
      blocked === null
        ? null
        : direct && addresses !== null
          ? addresses
          : SLACK_NOTICE_MESSAGES[locale].egressDeniedWithheld;
    const unused = [skipped, githubRefused, otherAccount].filter(
      (line) => line !== null,
    );
    const [unusedFirst] = unused;
    const unusedText = unused.map((line) => line.text);
    const below = [...(direct ? unusedText : []), denied].filter(
      (line) => line !== null,
    );
    // The first answer after an attempt that gave none, or after the session
    // went back to its last save, says so once, first.
    const above =
      turn.state !== "completed" || turn.startedOver == null
        ? turn.state === "completed" && turn.wentOnFrom !== undefined
          ? [wentOnFromSaveText(locale, turn.wentOnFrom)]
          : []
        : [
            [
              SLACK_NOTICE_MESSAGES[locale].startedFresh,
              ...(turn.startedOver.outsideUnknown
                ? [SLACK_NOTICE_MESSAGES[locale].startedFreshOutsideUnknown]
                : []),
            ].join(locale === "ja" ? "" : " "),
          ];
    const called =
      turn.state === "completed" &&
      turn.endsWait === true &&
      turn.requesterSlackUserId !== null
        ? `${mention(turn.requesterSlackUserId)} `
        : "";
    const place = {
      workspaceId: turn.workspaceId,
      agentId: turn.agentId,
      appId: turn.slackAppId,
      installationId: turn.installationId,
      channelId: turn.channelId,
      threadTs: turn.threadTs,
      sessionId: turn.sessionId,
      sessionLinkId: turn.sessionLinkId,
    };
    const body = {
      text: `${called}${[...above, text, ...below].join("\n\n")}`,
      ...(below.length === 0 ? {} : { tail: below.join("\n\n") }),
      // In a channel the addresses are the only line below an answer.
      ...(direct || addresses === null ? {} : { for_members: addresses }),
      locale,
      ...(link_url === undefined ? {} : { link_url }),
      ...(budgetUrl === undefined ? {} : { link_url: budgetUrl }),
      ...(card === null ? {} : { blocks: card.blocks }),
      ...(retrying ? { progress_only: true as const } : {}),
      // Nothing is asked of whoever asked while the turn runs again.
      ...(turn.requesterSlackUserId === null || alone !== null || retrying
        ? {}
        : { mention_user_ids: [turn.requesterSlackUserId] }),
    };
    await deps.outbox.enqueue({
      ...place,
      ...(said === null
        ? { kind: "reply", body }
        : turn.state === "completed"
          ? // No answer to show: the line in its place is Werft's own.
            {
              kind: "reply",
              body: asWerftNotice({ ...body, tells: said.tells }),
            }
          : {
              kind: alone === null ? "failure_notice" : "notice",
              body: { ...body, tells: said.tells },
            }),
      surfaceUserId: alone,
      dedupeKey: slackTurnDedupeKey(
        turn.state,
        turn.sessionLinkId,
        turn.turnId,
      ),
      sources: turn.sources,
      sourcesTurn: turn.turnId,
    });
    if (unusedFirst && !direct && turn.requesterSlackUserId !== null) {
      const dedupeKey = `workspace_tools:${turn.sessionLinkId}:${turn.turnId}`;
      notes.set(dedupeKey, {
        ...place,
        kind: "notice",
        surfaceUserId: turn.requesterSlackUserId,
        body: {
          tells: unusedFirst.tells,
          text: unusedText.join("\n\n"),
          locale,
        },
        dedupeKey,
      });
      await putNotes();
    }
    return true;
  };
  if (notes.size > 0) await putNotes();
  return each({
    name: "answers",
    limit: deps.limit,
    read: (limit) => deps.outbox.unansweredTurns(limit),
    endsAs: (turn) =>
      endedRow(turn, {
        kind: turn.state === "completed" ? "reply" : "failure_notice",
        dedupeKey: slackTurnDedupeKey(
          turn.state,
          turn.sessionLinkId,
          turn.turnId,
        ),
      }),
    put,
  });
}

/** One follow-up per thread for each answer an engine gave after its turn. */
export function slackAfterTurnDedupeKey(
  sessionLinkId: string,
  turnId: number,
  resultSequence: number,
): string {
  return `after_turn:${sessionLinkId}:${turnId}:${resultSequence}`;
}

// Pages a pass reads past answers the store took for ones with something to
// say and finalReplyText finds empty (its last 500 events hold no text).
const AFTER_TURN_PAGES_MAX = 20;

/** Whether a follow-up mentions whoever asked for its turn, as the turn's reply does. */
export const SLACK_AFTER_TURN_MENTIONS_REQUESTER = true;

/**
 * Enqueues, under the turn's reply, what the engine said on its own after
 * the turn ended: once per answer, with the turn's sources, link and
 * reader. An answer with no text to show posts nothing.
 */
export async function enqueueSlackAfterTurnReplies(deps: {
  outbox: Pick<SurfaceOutboxDue, "afterTurnReplies"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  consoleOrigin: string | null;
  limit: number;
}): Promise<number> {
  return (deps.each ?? enqueueEachOrThrow)({
    name: "after_turn_replies",
    limit: deps.limit,
    pages: AFTER_TURN_PAGES_MAX,
    read: (limit, after: SurfaceAfterTurnReply | undefined) =>
      deps.outbox.afterTurnReplies(limit, after?.resultId),
    endsAs: (reply) =>
      endedRow(reply, {
        kind: "reply",
        dedupeKey: slackAfterTurnDedupeKey(
          reply.sessionLinkId,
          reply.turnId,
          reply.resultSequence,
        ),
      }),
    put: (reply) => enqueueAfterTurnReply(deps, reply),
  });
}

async function enqueueAfterTurnReply(
  deps: Pick<
    Parameters<typeof enqueueSlackAfterTurnReplies>[0],
    "outbox" | "consoleOrigin"
  >,
  reply: SurfaceAfterTurnReply,
): Promise<boolean> {
  const said = finalReplyText(reply.events);
  if (said === "") return false;
  const link_url = sessionUrl(deps.consoleOrigin, reply.sessionId);
  const locale = reply.locale ?? DEFAULT_USER_LOCALE;
  // It comes after the requester has moved on, so it calls them by name.
  const asker =
    SLACK_AFTER_TURN_MENTIONS_REQUESTER && reply.requesterSlackUserId !== null
      ? reply.requesterSlackUserId
      : null;
  const who = asker === null ? "" : mention(asker);
  const result = await deps.outbox.enqueue({
    workspaceId: reply.workspaceId,
    agentId: reply.agentId,
    appId: reply.slackAppId,
    installationId: reply.installationId,
    kind: "reply",
    channelId: reply.channelId,
    threadTs: reply.threadTs,
    surfaceUserId: null,
    sessionId: reply.sessionId,
    sessionLinkId: reply.sessionLinkId,
    body: {
      text: `${who === "" ? "" : `${who} `}${SLACK_OUTBOX_MESSAGES[locale].afterTurn}\n\n${said}`,
      locale,
      ...(link_url === undefined ? {} : { link_url }),
      ...(asker === null ? {} : { mention_user_ids: [asker] }),
    },
    dedupeKey: slackAfterTurnDedupeKey(
      reply.sessionLinkId,
      reply.turnId,
      reply.resultSequence,
    ),
    sources: reply.sources,
    sourcesTurn: reply.turnId,
  });
  return result === "enqueued";
}

export async function enqueueSlackPrompts(deps: {
  outbox: Pick<SurfaceOutboxDue, "unpromptedRequests"> &
    Pick<SurfaceOutboxWriter, "enqueue">;
  each?: SlackEnqueueEach;
  consoleOrigin: string | null;
  limit: number;
}): Promise<number> {
  const keyOf = (row: SurfacePendingPrompt) =>
    slackPromptDedupeKey(row.sessionLinkId, row.prompt.requestId);
  const put = async (row: SurfacePendingPrompt) => {
    const locale = row.locale ?? DEFAULT_USER_LOCALE;
    const link_url = sessionUrl(deps.consoleOrigin, row.sessionId);
    // A card is the agent's words, never a person's own, so the outbox guard
    // applies to it.
    const { guard } = slackOutboxGuard({
      kind: "input_notice",
      channelId: row.channelId,
      conversationScope: row.conversationScope ?? null,
    });
    const { requesterSlackUserId: asker } = row;
    const mentionUserIds =
      row.mentionUserIds ?? (asker === null ? [] : [asker]);
    const message = slackPromptMessage(
      { ...row.prompt, sessionId: row.sessionId },
      {
        locale,
        requesterSlackUserId: row.requesterSlackUserId,
        mentionUserIds,
        ...(link_url === undefined ? {} : { linkUrl: link_url }),
        guard,
      },
    );
    const place = {
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      appId: row.slackAppId,
      installationId: row.installationId,
      channelId: row.channelId,
      threadTs: row.threadTs,
      surfaceUserId: null,
      sessionId: row.sessionId,
      sessionLinkId: row.sessionLinkId,
      sources: row.sources,
      sourcesTurn: row.sourcesTurn,
    };
    // Ahead of the question: once that is in, the request is not read again.
    const said = saidBetweenQuestions(row.events ?? []);
    if (said !== "") {
      await deps.outbox.enqueue({
        ...place,
        kind: "reply",
        body: {
          text: said,
          locale,
          ...(link_url === undefined ? {} : { link_url }),
          ...(asker === null ? {} : { mention_user_ids: [asker] }),
        },
        dedupeKey: `${slackTurnDedupeKey("completed", row.sessionLinkId, row.sourcesTurn ?? 0)}:${row.prompt.requestId}`,
      });
    }
    await deps.outbox.enqueue({
      ...place,
      kind: "input_notice",
      body: {
        text: message.text,
        locale,
        blocks: message.blocks,
        ...slackPromptSays(row.prompt),
        ...(link_url === undefined ? {} : { link_url }),
        ...(mentionUserIds.length === 0
          ? {}
          : { mention_user_ids: mentionUserIds }),
      },
      dedupeKey: keyOf(row),
    });
    return true;
  };
  return (deps.each ?? enqueueEachOrThrow)({
    name: "prompts",
    limit: deps.limit,
    read: (limit) => deps.outbox.unpromptedRequests(limit),
    endsAs: (row) =>
      endedRow(row, { kind: "input_notice", dedupeKey: keyOf(row) }),
    put,
  });
}
