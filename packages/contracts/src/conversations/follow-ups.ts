import { z } from "zod";
import { TASK_INTERPRETATION_TEXT_MAX } from "../domain/task.ts";
import { SLACK_UNHEARD_REASON_VALUES } from "../surface/slack/slack-audience.ts";

// A follow-up: a line an agent sets in a turn to look at its thread again
// later. When its time comes it wakes a turn of the agent's own in that
// thread; it never opens or hands on a task itself.

/**
 * Where a follow-up is. It leaves `pending` once: `woken` (its turn was
 * queued), `cancelled`, `replaced` (another was set in its thread) or
 * `dropped` (it could not wake).
 */
export const FOLLOW_UP_STATE_VALUES = [
  "pending",
  "woken",
  "cancelled",
  "replaced",
  "dropped",
] as const;
export type FollowUpState = (typeof FOLLOW_UP_STATE_VALUES)[number];

/** Why a follow-up was cancelled or dropped. */
export const FOLLOW_UP_END_REASON_VALUES = [
  "cancelled_by_person",
  "cancelled_by_agent",
  // The turn that set it ended with no decision, or was voided.
  "arming_turn_unfinished",
  // A message the turn that set it read was deleted.
  "source_deleted",
  "agent_stopped",
  "no_admin",
  "channel_unreachable",
  // The agent's conversation switch is off.
  "conversation_off",
  "budget_refused",
  // Woken turns came back the same way three times with no person between.
  "waits_for_person",
  // Its time passed by more than the grace while the server was down.
  "server_down",
] as const;
export type FollowUpEndReason = (typeof FOLLOW_UP_END_REASON_VALUES)[number];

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
  // A person cancelled the follow-up that woke the turn: their cancel ends
  // the chain.
  "cancelled_by_person",
] as const;
export type FollowUpSetRefusal = (typeof FOLLOW_UP_SET_REFUSAL_VALUES)[number];

/** The earliest a follow-up wakes, in minutes from when it is set. */
export const FOLLOW_UP_EARLIEST_MINUTES = 1;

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
