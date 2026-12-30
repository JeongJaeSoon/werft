// The words a follow-up's state and end reason are written in. They sit apart
// from follow-ups.ts so a schema that names them does not carry that file's
// tool arguments and time rules into every bundle of the core's schemas.

export { FOLLOW_UP_WAKING } from "../worker-protocol/follow-up-waking.ts";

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
  // Who asked may not use the agent now, or is not in its private channel.
  "asker_gone",
  // The session of its thread was hidden, or shared with fewer people.
  "thread_left",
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
  // Its time passed by more than the grace with no turn woken, or before the
  // server woke any.
  "server_down",
  // No person posted in its thread for a week.
  "thread_quiet",
  // A person started its thread's session over. They may set it again.
  "restarted",
  // Its time came while the work of its thread was stopped.
  "work_stopped",
  // The stopped work it waited with closed before a person spoke again. What
  // it was to look at stays, for whoever asks the agent anew.
  "work_closed",
] as const;
export type FollowUpEndReason = (typeof FOLLOW_UP_END_REASON_VALUES)[number];

/** The ends that leave a follow-up its note, for whoever sets it again. */
export const FOLLOW_UP_NOTE_KEPT = ["restarted", "work_closed"] as const;

/**
 * Why a chain of woken turns stops to wait for a person: it is held, not
 * ended. The same shape three times with no person between, or no person's
 * post in the thread for a week. A follow-up a person set is never held so.
 */
export const FOLLOW_UP_CHAIN_HOLD_VALUES = [
  "waits_for_person",
  "thread_quiet",
] as const;
export type FollowUpChainHold = (typeof FOLLOW_UP_CHAIN_HOLD_VALUES)[number];

/**
 * Why a follow-up is held. One of `work_stopped` came due while a person had
 * stopped the work of its thread, whoever set it, and is told to the agent
 * with the words that take the work on. Written out: a bundler keeps a list
 * that spreads another where nothing reads either.
 */
export const FOLLOW_UP_HOLD_REASON_VALUES = [
  "waits_for_person",
  "thread_quiet",
  "work_stopped",
] as const satisfies readonly [
  ...typeof FOLLOW_UP_CHAIN_HOLD_VALUES,
  "work_stopped",
];
export type FollowUpHoldReason = (typeof FOLLOW_UP_HOLD_REASON_VALUES)[number];
