import { z } from "zod";
import { SLACK_UNHEARD_REASON_VALUES } from "../surface/slack/slack-audience.ts";
import { TASK_INTERPRETATION_TEXT_MAX } from "./task.ts";

// A follow-up: a line an agent sets in a turn to look at its thread again
// later. When its time comes it wakes a turn of the agent's own in that
// thread; it never opens or hands on a task itself.

export {
  FOLLOW_UP_CHAIN_HOLD_VALUES,
  FOLLOW_UP_END_REASON_VALUES,
  FOLLOW_UP_HOLD_REASON_VALUES,
  FOLLOW_UP_NOTE_KEPT,
  FOLLOW_UP_STATE_VALUES,
  type FollowUpChainHold,
  type FollowUpEndReason,
  type FollowUpHoldReason,
  type FollowUpState,
} from "../conversations/follow-up-states.ts";

/** Why a turn may not set a follow-up where it is. */
export const FOLLOW_UP_SET_REFUSAL_VALUES = [
  // Not a person's call nor a woken turn: a Slack bot's, an unasked one's, a
  // routine's, an operator's.
  "tool_not_allowed",
  // A DM, in Slack or the web; only channel threads take one for now.
  "dm_not_supported",
  ...SLACK_UNHEARD_REASON_VALUES,
  "budget_refused",
  "waits_for_person",
  // No person posted in the thread for a week.
  "thread_quiet",
  // A person cancelled the follow-up that woke the turn: their cancel ends
  // the chain.
  "cancelled_by_person",
  // Someone else asked for the thread's open one: it is neither replaced nor
  // cancelled for this person.
  "set_by_another",
  // Asked past `FOLLOW_UP_LATEST_MINUTES`.
  "too_far",
  // A woken turn's own next one, sooner than `FOLLOW_UP_WOKEN_EARLIEST_MINUTES`.
  "too_soon",
] as const;
export type FollowUpSetRefusal = (typeof FOLLOW_UP_SET_REFUSAL_VALUES)[number];

/** The earliest a follow-up wakes, in minutes from when it is set. */
export const FOLLOW_UP_EARLIEST_MINUTES = 1;

/** The earliest a turn a follow-up woke may set the next one, in minutes. */
export const FOLLOW_UP_WOKEN_EARLIEST_MINUTES = 60;

/** The farthest ahead a follow-up is set: 365 days, in minutes. */
export const FOLLOW_UP_LATEST_MINUTES = 365 * 24 * 60;

/** The latest time a JavaScript Date holds, in epoch ms. */
const LATEST_DATE_MS = 8.64e15;

/**
 * When a follow-up set at `now` wakes: the asked time, raised to the earliest
 * when it is sooner. Null for a time no Date holds.
 */
export function followUpDueAt(now: number, afterMinutes: number): Date | null {
  const askedMs = Math.round(afterMinutes * 60_000);
  const at = now + Math.max(askedMs, FOLLOW_UP_EARLIEST_MINUTES * 60_000);
  return Number.isSafeInteger(at) && at <= LATEST_DATE_MS ? new Date(at) : null;
}

/** The one follow-up tool: it sets the thread's follow-up, or cancels it. */
export const FOLLOW_UP_TOOL = "set_follow_up";

export const followUpToolArgsSchema = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("set"),
      // A sooner time than the earliest is raised to it, not refused.
      after_minutes: z
        .number()
        .positive()
        .refine((minutes) => followUpDueAt(0, minutes) !== null),
      // What to look at then, in the agent's own words.
      note: z.string().trim().min(1).max(TASK_INTERPRETATION_TEXT_MAX),
    })
    .strict(),
  z.object({ action: z.literal("cancel") }).strict(),
]);
export type FollowUpToolArgs = z.infer<typeof followUpToolArgsSchema>;
