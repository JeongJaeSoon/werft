import { ApiError } from "@werft-ai/client";
import type {
  DmMessage,
  DmNotStartedReason,
  DmTaskRefused,
  DmThread,
  DmTurn,
  DmTurnEndReason,
} from "@werft-ai/contracts";
import { reasonCode } from "../components/refusal.ts";
import type { MessageKey, Translate } from "../i18n/i18n.tsx";

/** How often a conversation is read again while a turn waits or runs. */
export const DM_REFETCH_MS = 3_000;

/** The pace after a read again failed, unless the server asks for longer. */
export const DM_FAILED_REFETCH_MS = 30_000;

/** The longest a Retry-After is waited out: the header comes from outside. */
export const DM_LONGEST_REFETCH_MS = 5 * 60_000;

/** A turn waiting this long behind others gets the "earlier requests" line. */
export const QUEUED_NOTICE_MS = 10_000;

/**
 * One-to-one conversations are on unless the server says they are off: an
 * older server leaves the field out and still answers them.
 */
export function dmOn(
  answer: { readonly dm_enabled?: boolean | undefined } | undefined,
): boolean {
  return answer?.dm_enabled !== false;
}

/**
 * A new message's turn may start: what a sent one's `rollout_not_on` says
 * after it, read before. An older server leaves the field out: on.
 */
export function rolloutOn(
  answer: { readonly rollout_on?: boolean | undefined } | undefined,
): boolean {
  return answer?.rollout_on !== false;
}

/**
 * The pace to read again at: only while some turn waits or runs, and slower
 * after the last read failed: its Retry-After, between 30 seconds and 5
 * minutes.
 */
export function refetchWhileOpen(
  open: boolean,
  error: unknown = null,
): number | false {
  if (!open) return false;
  if (error === null || error === undefined) return DM_REFETCH_MS;
  return retryWaitMs(error);
}

/** How long to wait after a failure: its Retry-After, between 30 seconds and 5 minutes. */
export function retryWaitMs(error: unknown): number {
  const asked = error instanceof ApiError ? error.retryAfterMs : undefined;
  return Math.min(
    Math.max(asked ?? DM_FAILED_REFETCH_MS, DM_FAILED_REFETCH_MS),
    DM_LONGEST_REFETCH_MS,
  );
}

/**
 * What a failed send means for the next one. `retry`: it may have been kept
 * (the connection dropped, a timeout, the server down), so it is sent again
 * as it was, under the same key. The others: nothing was kept and the same
 * send gets the same answer, until the agent's setting changes for `dmOff`
 * and `budgetZero`.
 */
export type SendFailure = "retry" | "dmOff" | "budgetZero" | "refused";

export function sendFailure(error: unknown): SendFailure {
  if (!(error instanceof ApiError)) return "retry";
  if (error.code === "AGENT_NOT_RUNNABLE") {
    const reason = reasonCode(error);
    if (reason === "dm_off") return "dmOff";
    if (reason === "agent_budget_zero") return "budgetZero";
  }
  return error.code === "NETWORK_ERROR" ||
    error.status === 408 ||
    error.status === 429 ||
    error.status >= 500
    ? "retry"
    : "refused";
}

/** Why a turn ended without deciding, as one line under the message. */
export const END_REASON: Readonly<
  Record<Exclude<DmTurnEndReason, "decided">, MessageKey>
> = {
  deleted: "dm.ended.deleted",
  budget: "dm.ended.budget",
  budget_zero: "dm.ended.budgetZero",
  unknown_price_tokens: "dm.ended.unknownPrice",
  model_call_limit: "dm.ended.modelCalls",
  tool_call_limit: "dm.ended.toolCalls",
  time_limit: "dm.ended.time",
  not_taken: "dm.ended.notTaken",
  lease_expired: "dm.ended.leaseExpired",
  stopped: "dm.ended.stopped",
  dm_turned_off: "dm.ended.dmTurnedOff",
  output_blocked: "dm.ended.outputBlocked",
  failed: "dm.ended.failed",
};

export const NOT_STARTED: Readonly<Record<DmNotStartedReason, MessageKey>> = {
  agent_deleted: "dm.notStarted.agentDeleted",
  agent_archived: "dm.notStarted.agentArchived",
  agent_paused: "dm.notStarted.agentPaused",
  dm_off: "dm.notStarted.dmOff",
  rollout_not_on: "dm.notStarted.notOn",
  no_active_settings: "dm.notStarted.noSettings",
  connection_unavailable: "dm.notStarted.connection",
  too_long: "dm.notStarted.tooLong",
  can_start: "dm.notStarted.canStart",
};

export const TASK_REFUSED: Readonly<Record<DmTaskRefused, MessageKey>> = {
  no_right: "dm.taskRefused.noRight",
  budget: "dm.taskRefused.budget",
  stopped: "dm.taskRefused.stopped",
  unclear: "dm.taskRefused.unclear",
  late: "dm.taskRefused.late",
  failed: "dm.taskRefused.failed",
};

export function taskRefusedKey(reason: string): MessageKey {
  return Object.hasOwn(TASK_REFUSED, reason)
    ? TASK_REFUSED[reason as DmTaskRefused]
    : "dm.taskRefused.failed";
}

// A newer server may send a reason this page does not know yet.
export function endedKey(reason: string): MessageKey {
  return Object.hasOwn(END_REASON, reason)
    ? END_REASON[reason as keyof typeof END_REASON]
    : "dm.ended.failed";
}

export function notStartedKey(reason: string): MessageKey {
  return Object.hasOwn(NOT_STARTED, reason)
    ? NOT_STARTED[reason as DmNotStartedReason]
    : "dm.notStarted.unknown";
}

/** What follows a message: its answer, a wait, or why there is none. */
export type Outcome =
  | {
      readonly kind: "answering";
      /** A later try: an earlier one ended without deciding. */
      readonly retrying: boolean;
      /** Since when it waits in the queue; null once it runs. */
      readonly waitingSince: string | null;
    }
  | { readonly kind: "reply"; readonly answer: string | null }
  | { readonly kind: "noReply" }
  | { readonly kind: "handedToTask" }
  /** The work it asked for did not start; its text and files stay. */
  | { readonly kind: "taskRefused"; readonly reason: DmTaskRefused }
  /** The work it asked for, as the agent took it: its person starts it. */
  | {
      readonly kind: "draft";
      readonly turnId: string;
      readonly draft: NonNullable<DmTurn["task_draft"]>;
    }
  | {
      readonly kind: "ended";
      readonly reason: Exclude<DmTurnEndReason, "decided">;
      /**
       * A `budget` end the call's reserve alone caused: what it reserved and
       * what was left of which share of the budget, each null when the reader
       * is not told.
       */
      readonly short?: {
        readonly cost: string | null;
        readonly left: string | null;
        readonly percent: number | null;
      };
      /** A `budget` end other calls caused, holding what it needed. */
      readonly held?: true;
    }
  | { readonly kind: "notStarted"; readonly reason: DmNotStartedReason }
  | { readonly kind: "none" };

/**
 * Only the last try counts: a try that failed before another took over is
 * not shown as a failure.
 */
export function outcomeOf(
  message: Pick<DmMessage, "turns" | "not_started">,
): Outcome {
  const turn: DmTurn | undefined = message.turns.at(-1);
  if (turn === undefined) {
    return message.not_started === null
      ? { kind: "none" }
      : { kind: "notStarted", reason: message.not_started.reason };
  }
  if (turn.state !== "ended") {
    return {
      kind: "answering",
      retrying: message.turns.length > 1 || (turn.attempt ?? 1) > 1,
      waitingSince:
        turn.state === "waiting" ? (turn.waiting?.since ?? null) : null,
    };
  }
  if (turn.end_reason === null || turn.end_reason === "decided") {
    if (turn.decision === "reply")
      return { kind: "reply", answer: turn.answer };
    if (turn.decision === "no_reply") return { kind: "noReply" };
    if (turn.task_refused !== undefined)
      return { kind: "taskRefused", reason: turn.task_refused };
    if (turn.task_draft !== undefined)
      return { kind: "draft", turnId: turn.id, draft: turn.task_draft };
    if (turn.decision !== null) return { kind: "handedToTask" };
    return { kind: "ended", reason: "failed" };
  }
  if (turn.end_reason === "budget" && turn.budget_held) {
    return { kind: "ended", reason: "budget", held: true };
  }
  // An older server tells the cost alone, or neither: then the turn reads as
  // limit reached.
  const cost = turn.refusal_reserve_cost_usd ?? null;
  return turn.end_reason === "budget" && (turn.budget_short || cost !== null)
    ? {
        kind: "ended",
        reason: "budget",
        short: {
          cost,
          left: turn.budget_left_usd ?? null,
          percent: turn.budget_line_percent ?? null,
        },
      }
    : { kind: "ended", reason: turn.end_reason };
}

/** The wait line under "answering", or none. */
export function waitLine(
  outcome: Extract<Outcome, { kind: "answering" }>,
  now: number,
): MessageKey | null {
  if (outcome.retrying) return "dm.wait.retrying";
  if (outcome.waitingSince === null) return null;
  const since = Date.parse(outcome.waitingSince);
  return Number.isNaN(since) || now - since < QUEUED_NOTICE_MS
    ? null
    : "dm.wait.queued";
}

/** When the queued line is due, if it is still ahead. */
export function queuedLineDueIn(outcome: Outcome, now: number): number | null {
  if (outcome.kind !== "answering" || outcome.retrying) return null;
  if (outcome.waitingSince === null) return null;
  const due = Date.parse(outcome.waitingSince) + QUEUED_NOTICE_MS - now;
  return Number.isNaN(due) || due <= 0 ? null : due;
}

/** A message with no text: why, in words. */
export function missingBody(
  message: Pick<DmMessage, "source" | "body_state">,
): MessageKey {
  switch (message.body_state) {
    case "loading":
      return "dm.body.loading";
    case "deleted":
      return "dm.body.deleted";
    case "not_loaded":
      return "dm.body.notLoaded";
    default:
      return message.source === "slack"
        ? "dm.body.slackUnavailable"
        : "dm.body.webUnavailable";
  }
}

/** A web message's Slack mirror, as a line under it; none when not mirrored. */
export function mirrorLine(
  message: Pick<DmMessage, "source" | "mirror">,
): MessageKey | null {
  if (message.source !== "web") return null;
  if (message.mirror === "pending") return "dm.mirror.pending";
  if (message.mirror === "unconfirmed") return "dm.mirror.unconfirmed";
  return null;
}

/**
 * Some web message's Slack mirror is still on its way: the topic is read
 * again until each is placed, left on the web or unconfirmed, with or without
 * a turn open.
 */
export function mirrorPending(
  messages: readonly Pick<DmMessage, "source" | "mirror">[],
): boolean {
  return messages.some(
    (message) => message.source === "web" && message.mirror === "pending",
  );
}

/** The work's own name, or what the thread began with while it has none. */
export function threadTitle(
  t: Translate,
  thread: Pick<DmThread, "session" | "first_message">,
): string {
  if (thread.session?.title) return thread.session.title;
  const first = thread.first_message;
  if (first === null) return t("dm.talk.thread.noMessage");
  if (first.source === "slack") return t("dm.talk.thread.fromSlack");
  return first.preview ?? t("dm.talk.thread.notKept");
}
