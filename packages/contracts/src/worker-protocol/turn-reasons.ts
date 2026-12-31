/**
 * The terminal reason of a turn the budget ended mid-turn: the engine ran out
 * of what the claim gave it (`remaining_budget_usd`), or finalize found the
 * session already spent when the engine reported a provider failure. Its
 * receipt fails with BUDGET_EXCEEDED rather than INTERNAL_ERROR.
 */
export const TURN_BUDGET_EXCEEDED_REASON = "budget_exceeded";

export const TURN_WORKSPACE_QUOTA_EXCEEDED_REASON = "workspace_quota_exceeded";

/**
 * The terminal reason of a turn a worker of an earlier release cut for its
 * tool call count. No worker ends a turn with it now; it is kept so those
 * turns still read and show as they did.
 */
export const TURN_TOOL_CALL_LIMIT_REASON = "tool_call_limit";

/**
 * The terminal reason of a turn its worker cut after `stall_after_sec` with
 * no model request and no tool output. Only the turn ends: the session takes
 * its next input as after any failed turn.
 */
export const TURN_STALLED_REASON = "turn_stalled";

/**
 * The terminal reason of a turn failed because its worker lost the lease
 * mid-turn: the session stays and goes on from its last checkpoint.
 */
export const TURN_WORKER_OWNERSHIP_LOST_REASON = "worker_ownership_lost";

/**
 * The terminal reason of a turn failed because its worker went away mid-turn
 * with no word of a lease given up and no person having asked for the stop
 * (killed, out of memory, its node gone, replaced past a drain deadline):
 * the session stays and goes on from its last checkpoint.
 */
export const TURN_WORKER_GONE_REASON = "worker_gone";

/**
 * The terminal reason of a turn an emergency stop of its Slack channel cut
 * off (POST /v1/agents/{id}/slack-bindings/{binding_id}/emergency-stop): the
 * session is paused and goes on from its last checkpoint only when a person
 * continues the turn. The next turn is told of its input, never to run it by
 * itself.
 */
export const TURN_EMERGENCY_STOPPED_REASON = "emergency_stopped";

/**
 * The terminal reason of a turn the deletion of its agent ended, running or
 * still queued. The session is only read from then on, so it is no cut-off
 * reason a person may go on from.
 */
export const TURN_AGENT_DELETED_REASON = "agent_deleted";

/**
 * The terminal reason of a turn, running or still queued, that ended as an
 * owner hid its conversation. Brought back, nothing starts by itself: the
 * session goes on from its last checkpoint with the next message.
 */
export const TURN_CONVERSATION_HIDDEN_REASON = "conversation_hidden";

/**
 * The terminal reason of a turn, running or still queued, that whoever asked
 * for it could not ask for now: their permission, key or link was taken back.
 */
export const TURN_PERMISSION_REVOKED_REASON = "permission_revoked";

/**
 * The terminal reason of a turn, running or still queued, of a session one of
 * whose sources Slack deleted. Nothing brings that session back.
 */
export const TURN_SOURCE_DELETED_REASON = "source_deleted";

/**
 * The terminal reason of a turn, running or still queued, of a person who was
 * disabled.
 */
export const TURN_REQUESTER_DISABLED_REASON = "requester_disabled";

/**
 * The terminal reason of a turn, running or still queued, whose code channel
 * was archived in Slack by someone who may not stop the work, or by no one
 * known. The session stays, and its thread's next message goes on with it.
 */
export const TURN_CODE_CHANNEL_ARCHIVED_REASON = "code_channel_archived";

/**
 * The terminal reason of a turn a person stopped by denying a call it asked
 * about. The session stays, and a person's next message goes on with it.
 */
export const TURN_REQUEST_DENIED_REASON = "request_denied";

/**
 * The terminal reason of a queued turn no person sent, that waited while a
 * denial held its session: it never runs, and its input went to the agent as
 * material with the turn of the person's next message.
 */
export const TURN_TAKEN_ALONG_REASON = "taken_along";

/** What the platform itself interrupts a running turn for. */
export type PlatformInterruptReason =
  | typeof TURN_REQUEST_DENIED_REASON
  | typeof TURN_CODE_CHANNEL_ARCHIVED_REASON
  | typeof TURN_PERMISSION_REVOKED_REASON
  | typeof TURN_REQUESTER_DISABLED_REASON
  | typeof TURN_SOURCE_DELETED_REASON;

/**
 * The reason a DM turn not started yet ends with when its agent's one-to-one
 * conversations are turned off: it is not tried again.
 */
export const DM_TURNED_OFF_REASON = "dm_turned_off";

/**
 * A cut-off turn whose worker went away mid-turn, where no person stopped
 * it: the turn failed, the session stays, and only a person continues it.
 * Each is a cut-off reason too, written out there rather than spread in,
 * which would carry this list into every bundle that reads that one.
 */
export const LOST_WORKER_TURN_REASONS = [
  TURN_WORKER_OWNERSHIP_LOST_REASON,
  TURN_WORKER_GONE_REASON,
] as const;

export function isLostWorkerTurnReason(reason: string | null | undefined) {
  return (LOST_WORKER_TURN_REASONS as readonly unknown[]).includes(reason);
}

/**
 * The terminal reason of a turn its worker ended because the object store
 * stayed unreachable past the time a transcript batch is held for it: what
 * the turn did cannot be checkpointed, so the worker goes and the session
 * goes on from its last checkpoint. The worker closes the turn itself, so
 * it is no lost-worker turn, and nothing runs it again by itself.
 */
export const TURN_STORAGE_UNAVAILABLE_REASON = "storage_unavailable";

/** A turn that ended before its result: a person may go on from it. */
export const CUT_OFF_TURN_REASONS = [
  TURN_WORKER_OWNERSHIP_LOST_REASON,
  TURN_WORKER_GONE_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_STORAGE_UNAVAILABLE_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
] as const;

export function isCutOffTurnReason(reason: string | null | undefined) {
  return (CUT_OFF_TURN_REASONS as readonly unknown[]).includes(reason);
}

/** An interrupt that came before the turn's input reached the engine. */
export const TURN_INTERRUPTED_BEFORE_INPUT_REASON = "interrupted_before_input";
/** The turn's time ran out before its input reached the engine. */
export const TURN_TIMEOUT_BEFORE_INPUT_REASON = "turn_timeout_before_input";

/**
 * A turn that ended before its input reached the engine: nothing of it ran,
 * so it needs no checkpoint, and none has to cover it.
 */
export const BEFORE_INPUT_TURN_REASONS = [
  TURN_INTERRUPTED_BEFORE_INPUT_REASON,
  TURN_TIMEOUT_BEFORE_INPUT_REASON,
] as const;

/**
 * The terminal reason of a turn interrupted to park it on unanswered
 * requests. Its requests stay open, and the checkpoint it commits is what an
 * answer resumes from, so it is only ever an `interrupted` turn with one.
 */
export const TURN_INPUT_WAIT_PARKED_REASON = "input_wait_parked";

/**
 * The terminal reason of a turn its worker interrupted because a request it
 * held live, having no checkpoint to park on, expired unanswered: the model
 * is not left to go on without the answer. Nothing of it stays open; a
 * person's next message carries the session on.
 */
export const TURN_INPUT_WAIT_EXPIRED_REASON = "input_wait_expired";

/**
 * Why the platform asks a running turn to stop between two model requests:
 * `yield` gives its slot to a session ahead of it in line. The turn goes on
 * by itself in a new turn; no person is asked.
 */
export const BOUNDARY_STOP_REASON_VALUES = ["yield"] as const;
export type BoundaryStopReason = (typeof BOUNDARY_STOP_REASON_VALUES)[number];

/**
 * The terminal reason of a turn that stopped between two model requests to
 * give its slot up. Always an `interrupted` turn, and one that ran: a turn
 * queued in the same transaction carries it on. With a checkpoint its worker
 * goes; without one (the capture failed after the cut) the same worker
 * carries it on and the slot stays.
 */
export const TURN_SLOT_YIELDED_REASON = "slot_yielded";

/** The terminal reason a boundary stop asked for `reason` ends its turn with. */
export const BOUNDARY_STOP_TURN_REASONS = {
  yield: TURN_SLOT_YIELDED_REASON,
} as const satisfies Record<BoundaryStopReason, string>;

/**
 * The terminal reason of a turn its own worker stopped between two model
 * requests because it had run the turn time the worker was started with
 * (`WORKER_MAX_TURN_SEC`). The platform asked for none of it: nothing is
 * written to the turn's ask and no control carries it. Always an
 * `interrupted` turn, and one that ran: a turn queued in the same
 * transaction carries it on, in the same worker. The stop keeps the slot;
 * the turn that carries on, once a checkpoint covers its session, may hand
 * it to a session waiting in line as it starts. Nothing failed.
 */
export const TURN_RAN_LONG_REASON = "ran_long";

/**
 * The terminal reason of a turn its own worker stopped between two model
 * requests because the worker was told to stop (a termination signal: a node
 * drained or reclaimed, a Pod deleted). The platform asked for none of it.
 * Always an `interrupted` turn, and one that ran: a turn queued in the same
 * transaction carries it on, in another worker, from the checkpoint this one
 * committed. Without one the session goes to recovery once the worker has
 * gone. Nothing failed. A control host from before it reads it as a plain
 * interrupt: nothing carries the turn on.
 */
export const TURN_WORKER_DRAINED_REASON = "worker_drained";

/**
 * The subtype of the system event a session records when server shutdowns kept
 * cutting a turn and it waits for a person.
 */
export const TURN_DRAIN_HELD = "turn_drain_held";

/**
 * `details.reason_code` of the egress authorizer's refusal of an attempt's
 * call once the turn it was handed last was stopped, or a stop of it was
 * accepted: nothing more goes out for that turn. A person's stop, not a
 * failure of the worker or the platform.
 */
export const EGRESS_TURN_STOPPED_REASON = "turn_stopped";
