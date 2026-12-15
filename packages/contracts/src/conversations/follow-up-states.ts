// The words a follow-up's state and end reason are written in. They sit apart
// from follow-ups.ts so a schema that names them does not carry that file's
// tool arguments and time rules into every bundle of the core's schemas.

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
