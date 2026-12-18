import { z } from "zod";

// The words a wait is written in: something the agent hangs on to carry on
// with its work once an outside thing happens.

export const waitIdSchema = z.guid().brand<"WaitId">();
export type WaitId = z.infer<typeof waitIdSchema>;

/**
 * Where a wait is. One row goes from arming to its end: a woken turn that
 * arms again puts the same row back to `waiting`, so who asked, the end date
 * and the failures seen carry over without being copied.
 */
export const WAIT_STATE_VALUES = [
  "waiting",
  "waking",
  "held",
  "ended",
] as const;
export type WaitState = (typeof WAIT_STATE_VALUES)[number];

/** What a wait waits for. */
export const WAIT_TARGET_KIND_VALUES = [
  "pr_checks",
  "pr_review",
  "pr_merged",
  "slack_reply",
] as const;
export type WaitTargetKind = (typeof WAIT_TARGET_KIND_VALUES)[number];

/** Why a wait stopped short of waking; it stays listed until a person acts. */
export const WAIT_HELD_REASON_VALUES = [
  // Woken turns failed the same way three times.
  "same_failure",
  // The agent's month reached the share its own work may spend.
  "budget",
  // Its session waits on a person, stopped, or has a turn cut off.
  "work_stopped",
] as const;
export type WaitHeldReason = (typeof WAIT_HELD_REASON_VALUES)[number];

/** Why a wait ended. */
export const WAIT_END_REASON_VALUES = [
  // The woken turn ended without arming again.
  "done",
  // Its end date passed, waiting or held.
  "expired",
  "cancelled_by_person",
  "cancelled_by_agent",
  // Its session closed, or the person who asked can no longer reach it.
  "place_gone",
] as const;
export type WaitEndReason = (typeof WAIT_END_REASON_VALUES)[number];
