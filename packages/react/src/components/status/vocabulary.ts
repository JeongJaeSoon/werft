import type {
  ExecutionState,
  ReceiptStatus,
  SessionSummary,
  TurnStatus,
} from "@werft-ai/contracts";
import {
  type SessionState,
  type SessionStateFacts,
  type SessionStateReason,
  sessionStateOf,
  sessionStateReasonOf,
} from "@werft-ai/contracts/session-state";
import type { StatusDotStatus } from "@werft-ai/ui";

import {
  defaultMessages,
  type ModuleMessageKey,
  type ModuleMessages,
} from "../../messages/index.ts";

/**
 * session·turn·receipt·execution are separate axes and are never merged into
 * one badge. A tone is a meaning; the hex lives in tokens.css.
 */
export const STATUS_AXIS_VALUES = [
  "session",
  "turn",
  "receipt",
  "execution",
] as const;
export type StatusAxis = (typeof STATUS_AXIS_VALUES)[number];

export const STATUS_TONE_VALUES = [
  "neutral",
  "progress",
  "attention",
  "caution",
  "danger",
  "unknown",
  "positive",
] as const;
export type StatusTone = (typeof STATUS_TONE_VALUES)[number];

export type StatusStateOf<A extends StatusAxis> = A extends "session"
  ? SessionState
  : A extends "turn"
    ? TurnStatus
    : A extends "receipt"
      ? ReceiptStatus
      : ExecutionState;

export interface StatusDescriptor {
  readonly tone: StatusTone;
  /** True while the platform is still moving; drives the spinner. */
  readonly inFlight: boolean;
}

/*
 * What the session is at. `idle` is not a finished turn: the session is open
 * and waiting for the next message, so it reads as rest, not success.
 */
const session: Record<SessionState, StatusDescriptor> = {
  ended: { tone: "neutral", inFlight: false },
  ending: { tone: "neutral", inFlight: true },
  stopping: { tone: "neutral", inFlight: true },
  stopped: { tone: "neutral", inFlight: false },
  resuming: { tone: "progress", inFlight: true },
  needs_approval: { tone: "attention", inFlight: false },
  needs_input: { tone: "attention", inFlight: false },
  needs_look: { tone: "danger", inFlight: false },
  // Someone has to write again for it to go on.
  cut_off: { tone: "attention", inFlight: false },
  background: { tone: "progress", inFlight: true },
  idle: { tone: "neutral", inFlight: false },
  queued: { tone: "neutral", inFlight: false },
  running: { tone: "progress", inFlight: true },
};

const turn: Record<TurnStatus, StatusDescriptor> = {
  queued: { tone: "neutral", inFlight: false },
  running: { tone: "progress", inFlight: true },
  needs_input: { tone: "attention", inFlight: false },
  completed: { tone: "positive", inFlight: false },
  failed: { tone: "danger", inFlight: false },
  interrupted: { tone: "neutral", inFlight: false },
  cancelled: { tone: "neutral", inFlight: false },
  outcome_unknown: { tone: "unknown", inFlight: false },
};

/*
 * `accepted` is deliberately not positive: 접수와 완료를 구분한다. Only
 * `succeeded` — the server's own confirmation — earns the success tone.
 */
const receipt: Record<ReceiptStatus, StatusDescriptor> = {
  accepted: { tone: "progress", inFlight: true },
  succeeded: { tone: "positive", inFlight: false },
  failed: { tone: "danger", inFlight: false },
  unknown: { tone: "unknown", inFlight: false },
};

const execution: Record<ExecutionState, StatusDescriptor> = {
  pending: { tone: "neutral", inFlight: true },
  running: { tone: "progress", inFlight: true },
  suspended: { tone: "caution", inFlight: false },
  terminating: { tone: "neutral", inFlight: true },
  terminated: { tone: "neutral", inFlight: false },
  unknown: { tone: "unknown", inFlight: false },
};

export const STATUS_VOCABULARY = {
  session,
  turn,
  receipt,
  execution,
} as const;

export function describeStatus<A extends StatusAxis>(
  axis: A,
  state: StatusStateOf<A>,
): StatusDescriptor {
  const axisVocabulary: Record<string, StatusDescriptor> =
    STATUS_VOCABULARY[axis];
  // `hasOwn`, not a plain lookup: the state comes from the server, and
  // "__proto__" would hand back Object.prototype — no tone.
  if (Object.hasOwn(axisVocabulary, state)) {
    return axisVocabulary[state] as StatusDescriptor;
  }
  // A state the server added and this build has not learned yet: say so
  // rather than guessing a tone that might read as success.
  return { tone: "unknown", inFlight: false };
}

// The session list already names its own; the rest live in status.ts.
const LABEL_PREFIX: Record<StatusAxis, string> = {
  session: "sessions.status.",
  turn: "status.turn.",
  receipt: "status.receipt.",
  execution: "status.execution.",
};

/** What a person reads for a state; a state this build does not know reads as sent. */
export function statusLabel<A extends StatusAxis>(
  axis: A,
  state: StatusStateOf<A>,
  messages: ModuleMessages = defaultMessages.ko,
): string {
  if (!Object.hasOwn(STATUS_VOCABULARY[axis], state)) return state;
  return messages[`${LABEL_PREFIX[axis]}${state}` as ModuleMessageKey];
}

/** The axis name a screen reader hears before the state. */
export function statusAxisLabel(
  axis: StatusAxis,
  messages: ModuleMessages = defaultMessages.ko,
): string {
  return messages[`status.axis.${axis}`];
}

// The dot's colour once the state stands still; a moving state turns the ring.
const TONE_DOT: Record<StatusTone, StatusDotStatus> = {
  attention: "wait",
  caution: "wait",
  progress: "run",
  positive: "done",
  danger: "failed",
  neutral: "idle",
  unknown: "idle",
};

/**
 * The dot every screen draws for a state, from its tone; no screen keeps a
 * table of its own. `stopped` is neutral, so it rests rather than reading
 * as a success: a stopped session can be resumed.
 */
export function statusDot<A extends StatusAxis>(
  axis: A,
  state: StatusStateOf<A>,
): StatusDotStatus {
  return TONE_DOT[describeStatus(axis, state).tone];
}

export type SessionStateFields = SessionStateFacts &
  Partial<
    Pick<
      SessionSummary,
      "state" | "state_reason" | "closed_unfinished" | "wait_reason"
    >
  >;

/** What the session is at: the server's word, judged here for an older one. */
export const sessionStateName = (session: SessionStateFields): SessionState =>
  session.state ?? sessionStateOf(session);

/** Why it is at that, for the few whose word alone does not say. */
export const sessionStateReason = (
  session: SessionStateFields,
): SessionStateReason | null =>
  session.state_reason === undefined
    ? sessionStateReasonOf(sessionStateName(session), session)
    : session.state_reason;

/**
 * A session's dot and the message its state reads as. The message is null for
 * a status this build does not know: it comes from the server, and the
 * sidebar is on every screen.
 */
export function sessionState(session: SessionStateFields): {
  readonly dot: StatusDotStatus;
  readonly label: `sessions.status.${SessionState}` | null;
} {
  const name = sessionStateName(session);
  return {
    dot: statusDot("session", name),
    label: Object.hasOwn(STATUS_VOCABULARY.session, name)
      ? `sessions.status.${name}`
      : null,
  };
}
