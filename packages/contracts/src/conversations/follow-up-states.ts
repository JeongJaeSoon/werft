// The words a follow-up's state and end reason are written in. They sit apart
// from follow-ups.ts so a schema that names them does not carry that file's
// tool arguments and time rules into every bundle of the core's schemas.

/**
 * Where a follow-up is. `pending` and `held` are open, one per thread: a
 * held one waits for a person with its note kept, and wakes no turn. It
 * ends once: `woken` (its turn was queued), `cancelled`, `replaced` (another
 * was set in its thread) or `dropped` (it could not wake).
 */
export const FOLLOW_UP_STATE_VALUES = [
  "pending",
  "woken",
  "cancelled",
  "replaced",
  "dropped",
  "held",
] as const;
export type FollowUpState = (typeof FOLLOW_UP_STATE_VALUES)[number];

/** Why a follow-up was cancelled, dropped or held. */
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
  // Another organization shares its channel, or is invited to.
  "channel_shared",
  // Slack would not say whether one does until its time was past.
  "sharing_unconfirmed",
  // The agent's conversation switch is off.
  "conversation_off",
  "budget_refused",
  // Its time passed while the model provider refused the agent's connection.
  "provider_refused",
  // Woken turns came back the same way three times with no person between.
  "waits_for_person",
  // Its time passed by more than the grace while the server was down.
  "server_down",
  // No person posted in its thread for a week.
  "thread_quiet",
  // A person started its thread's session over. They may set it again.
  "restarted",
] as const;
export type FollowUpEndReason = (typeof FOLLOW_UP_END_REASON_VALUES)[number];

/**
 * Why a chain of woken turns stops to wait for a person: it is held, not
 * ended. The same shape three times with no person between, or no person's
 * post in the thread for a week. A follow-up a person set is never held.
 */
export const FOLLOW_UP_HOLD_REASON_VALUES = [
  "waits_for_person",
  "thread_quiet",
] as const;
export type FollowUpHoldReason = (typeof FOLLOW_UP_HOLD_REASON_VALUES)[number];

/**
 * Whether the pass wakes turns. `record`: it reads and judges each due
 * follow-up as it would and writes nothing, the judgment in its log alone, and
 * no screen names one: a promise nobody keeps is not shown.
 */
export const FOLLOW_UP_WAKING: "record" | "on" = "record";
