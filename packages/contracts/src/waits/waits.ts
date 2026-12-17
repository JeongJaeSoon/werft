// A wait: a line an agent sets in its work to carry on once something
// happens outside (a pull request's checks end, a review comes, a person
// answers in a thread). The server watches for it and wakes the work that
// set it; one line goes from being set to its end, through every wake.

export {
  WAIT_HELD_REASON_VALUES,
  type WaitHeldReason,
} from "./wait-states.ts";

/** What a wait waits for. */
export const WAIT_TARGET_KIND_VALUES = [
  "pr_checks",
  "pr_review",
  "pr_merged",
  "slack_reply",
] as const;
export type WaitTargetKind = (typeof WAIT_TARGET_KIND_VALUES)[number];

/**
 * Where a wait is: `waiting` until what it waits for comes, `waking` while
 * the turn it woke runs (back to `waiting` when that turn sets it again),
 * `held` until a person or a reopened budget lets it go on, `ended` for
 * good.
 */
export const WAIT_STATE_VALUES = [
  "waiting",
  "waking",
  "held",
  "ended",
] as const;
export type WaitState = (typeof WAIT_STATE_VALUES)[number];

/** Why a wait ended. */
export const WAIT_END_REASON_VALUES = [
  // The turn it woke ended without setting it again.
  "done",
  "expired",
  "cancelled_by_person",
  "cancelled_by_agent",
  // The session or thread it would wake is gone or closed.
  "place_gone",
  // The person who set it can no longer reach the agent or the thread.
  "asker_left",
] as const;
export type WaitEndReason = (typeof WAIT_END_REASON_VALUES)[number];

/** How long a wait lasts when no one says, in days from when it is set. */
export const WAIT_DEFAULT_DAYS = 7;

/** How many failure shapes a wait keeps, newest last. */
export const WAIT_FAILURE_SHAPES_KEPT = 5;
