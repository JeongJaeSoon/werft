import {
  TURN_CODE_CHANNEL_ARCHIVED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_INTERRUPTED_BEFORE_INPUT_REASON,
  TURN_TIMEOUT_BEFORE_INPUT_REASON,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { type StoppedBy, takenOut, undoing } from "./session-rest.ts";

/**
 * How a request ended that no engine was given: why, as the turn after it is
 * told, and what stopped it, which stops what it was to go on with too.
 */
export type Unstarted = { why: string; stoppedBy: StoppedBy };

const BY_PERSON: Unstarted = {
  why: "a person stopped it",
  stoppedBy: "person",
};
const NOT_STARTED: Unstarted = {
  why: "it could not be started",
  stoppedBy: null,
};

/**
 * By the reason it ended with. One that is not here took the request back for
 * good: whoever asked lost the right to, or its message is gone.
 */
const UNSTARTED = {
  stop_requested: BY_PERSON,
  own_input_stopped: BY_PERSON,
  terminated: {
    why: "this whole session was stopped, by an emergency stop or by someone who runs it",
    stoppedBy: "stopped",
  },
  launch_failed: NOT_STARTED,
  catalog_mismatch: NOT_STARTED,
  variables_refused: NOT_STARTED,
  [TURN_CODE_CHANNEL_ARCHIVED_REASON]: {
    why: "its Slack channel was archived",
    stoppedBy: "stopped",
  },
  [TURN_CONVERSATION_HIDDEN_REASON]: {
    why: "its conversation was hidden for a while",
    stoppedBy: "stopped",
  },
  [TURN_EMERGENCY_STOPPED_REASON]: {
    why: "an emergency stop stopped it",
    stoppedBy: "emergency",
  },
  [TURN_TIMEOUT_BEFORE_INPUT_REASON]: {
    why: "its time ran out before it began",
    stoppedBy: null,
  },
} as const satisfies Record<string, Unstarted>;

const REASONS = sqlLiterals(Object.keys(UNSTARTED));

/** Whether no engine was given the input of turn `t`, which has ended. */
export const neverGiven = (t: SQL) => sql<boolean>`(
  ${t}.delivery_started_at IS NULL
  OR coalesce(${t}.terminal_reason, '') IN (${sqlLiterals([
    TURN_INTERRUPTED_BEFORE_INPUT_REASON,
    TURN_TIMEOUT_BEFORE_INPUT_REASON,
  ])}))`;

/**
 * Whether turn `t` is a person's or a key's own request that still stands: its
 * message was not taken out, and the session was not started over since.
 */
const stands = (t: SQL) => sql`(
  (${t}.sent_by_person OR ${t}.from_person_message
    OR coalesce(${t}.requester_kind, '') = 'api_key')
  AND ${t}.requester_auth -> 'carried_from' IS NULL
  AND coalesce(${t}.prepend_skip_reason, '') NOT IN ('retry', 'continuation')
  AND NOT ${undoing(t)} AND NOT ${takenOut(t)}
  AND ${t}.sequence > coalesce((
    SELECT reset.context_reset_turn_sequence FROM sessions reset
    WHERE reset.id = ${t}.session_id), 0)
  AND NOT EXISTS (SELECT 1 FROM session_stops over
    WHERE over.session_id = ${t}.session_id
      AND over.through_turn >= ${t}.sequence))`;

/** What an interrupt of turn `t` came from: a person's reads as a stop. */
const interruptedFor = (t: SQL) => sql`(
  SELECT CASE WHEN bool_or(r.actor IS NOT NULL) THEN 'stop_requested'
    ELSE max(r.result ->> 'reason') END
  FROM control_intents c JOIN receipts r ON r.id = c.receipt_id
  WHERE c.target_turn_id = ${t}.id AND c.kind = 'interrupt')`;

/**
 * The key of `UNSTARTED` for turn `t`, a request that ended before an engine
 * was given it and that the next turn is told of; null for any other turn.
 */
export const unstartedReason = (t: SQL) => sql<keyof typeof UNSTARTED | null>`(
  SELECT ended.reason FROM (SELECT CASE
    WHEN ${t}.terminal_reason = ${TURN_INTERRUPTED_BEFORE_INPUT_REASON}
      THEN ${interruptedFor(t)}
    ELSE ${t}.terminal_reason END AS reason) ended
  WHERE ${t}.status IN ('cancelled', 'failed', 'interrupted')
    AND ended.reason IN (${REASONS}) AND ${neverGiven(t)} AND ${stands(t)})`;

/** How the session's turn ended unstarted; null for one that did not. */
export async function unstartedTurn(
  tx: Database,
  turn: { sessionId: string; sequence: number },
): Promise<Unstarted | null> {
  const [row] = rowsOf<{ reason: keyof typeof UNSTARTED | null }>(
    await tx.execute(sql`
      SELECT ${unstartedReason(sql.raw("t"))} AS reason FROM turns t
      WHERE t.session_id = ${turn.sessionId}::uuid
        AND t.sequence = ${turn.sequence}`),
  );
  return row?.reason == null ? null : UNSTARTED[row.reason];
}

/** The lines before the input of one such turn, and of several. */
export const unstartedInputLines = (why: string): readonly [string, string] => [
  `The request before this one ended before you were given it: ${why}. Nothing of it was done. Do not take it up by yourself: only if the new request asks for it, as one to go on does. If the new request asks for something else, do only that. Do not say of this one that it was done, or that it was cancelled. It was:`,
  `The requests before this one ended before you were given them. Of each, ${why}. Nothing of them was done. Do not take them up by yourself: only if the new request asks for it, as one to go on does. If the new request asks for something else, do only that. Do not say of these that they were done, or that they were cancelled. They were, oldest first:`,
];
