import { ApiError } from "@werft-ai/client";
import type {
  DmMessage,
  DmNotStartedReason,
  DmTopicItem,
  DmTurn,
  DmTurnEndReason,
} from "@werft-ai/contracts";
import type { StatusDotStatus } from "@werft-ai/ui";
import { reasonCode } from "../components/refusal.ts";
import type { MessageKey } from "../i18n/i18n.tsx";

/** How often a topic, or the topic list, is read again while a turn waits or runs. */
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

export type TopicStatus =
  | "answering"
  | "answered"
  | "noReply"
  | "handedToTask"
  | "dmTurnedOff"
  | "failed"
  | "none";

export const TOPIC_STATUS: Readonly<
  Record<
    TopicStatus,
    { readonly label: MessageKey; readonly dot: StatusDotStatus }
  >
> = {
  answering: { label: "dm.status.answering", dot: "run" },
  answered: { label: "dm.status.answered", dot: "done" },
  noReply: { label: "dm.status.noReply", dot: "idle" },
  handedToTask: { label: "dm.status.handedToTask", dot: "done" },
  dmTurnedOff: { label: "dm.status.dmTurnedOff", dot: "idle" },
  failed: { label: "dm.status.failed", dot: "failed" },
  none: { label: "dm.status.none", dot: "idle" },
};

/** A topic's state in the list, from its newest turn. */
export function topicStatus(
  // An API from before task_session_id leaves it out.
  item: Pick<DmTopicItem, "open" | "last_turn"> &
    Partial<Pick<DmTopicItem, "task_session_id">>,
): TopicStatus {
  const turn = item.last_turn;
  if (item.open || (turn !== null && turn.state !== "ended")) {
    return "answering";
  }
  if (turn === null) return item.task_session_id ? "handedToTask" : "none";
  if (turn.end_reason === "dm_turned_off") return "dmTurnedOff";
  if (turn.end_reason !== "decided") return "failed";
  if (turn.decision === "reply") return "answered";
  if (turn.decision === "no_reply") return "noReply";
  return "handedToTask";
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
  failed: "dm.ended.failed",
};

export const NOT_STARTED: Readonly<Record<DmNotStartedReason, MessageKey>> = {
  agent_deleted: "dm.notStarted.agentDeleted",
  agent_archived: "dm.notStarted.agentArchived",
  agent_paused: "dm.notStarted.agentPaused",
  dm_off: "dm.notStarted.dmOff",
  rollout_not_on: "dm.notStarted.notOn",
  no_active_release: "dm.notStarted.noRelease",
  connection_unavailable: "dm.notStarted.connection",
  too_long: "dm.notStarted.tooLong",
  can_start: "dm.notStarted.canStart",
};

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
  | {
      readonly kind: "ended";
      readonly reason: Exclude<DmTurnEndReason, "decided">;
      /**
       * A `budget` end the call's reserve alone caused: what it reserved and
       * what was left, each null when the reader is not told.
       */
      readonly short?: {
        readonly cost: string | null;
        readonly left: string | null;
      };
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
    if (turn.decision !== null) return { kind: "handedToTask" };
    return { kind: "ended", reason: "failed" };
  }
  // An older server tells the cost alone, or neither: then the turn reads as
  // limit reached.
  const cost = turn.refusal_reserve_cost_usd ?? null;
  return turn.end_reason === "budget" && (turn.budget_short || cost !== null)
    ? {
        kind: "ended",
        reason: "budget",
        short: { cost, left: turn.budget_left_usd ?? null },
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

/** A topic's first line in the list. */
export function topicTitle(
  first: DmTopicItem["first_message"],
): { readonly text: string } | { readonly key: MessageKey } {
  if (first === null) return { key: "dm.topic.noMessage" };
  if (first.source === "slack") return { key: "dm.topic.fromSlack" };
  if (first.preview === null) return { key: "dm.topic.webUnavailable" };
  return { text: first.preview };
}
