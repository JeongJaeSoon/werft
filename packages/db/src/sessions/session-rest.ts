import {
  BEFORE_INPUT_TURN_REASONS,
  CUT_OFF_TURN_REASONS,
  LOST_WORKER_TURN_REASONS,
  TURN_STORAGE_UNAVAILABLE_REASON,
} from "@werft-ai/contracts";
import { REQUEST_DENIED } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { CARRIED_BY_BOUNDARY_STOP } from "./boundary-stop.ts";

// A session rests once a call of it was denied: only the word the denial waits
// for takes the work on. What waits that out is not in the queue
// (taken-along.ts), so whoever reads queued turns reads what will run.

/** The platform lost the turn's worker or its save; nobody stopped the work. */
const LOST_TURN_REASONS = [
  ...LOST_WORKER_TURN_REASONS,
  TURN_STORAGE_UNAVAILABLE_REASON,
] as const;

/** Whether turn `t` is a routine's run, or goes on from one. */
const ofRoutine = (t: SQL) => sql`coalesce(
  ${t}.requester_auth -> 'root' ->> 'requester_kind', ${t}.requester_kind, ''
) = 'routine'`;

/**
 * Whether turn `t` is the word the denial `d` waits for: a person's, sent here
 * or to the thread and handed on from it, or, where a key denied, the same
 * key's. What another agent passed on (`via`) is that agent's word, and a turn
 * carried on from another says nothing new.
 */
const wordFor = (t: SQL, d: SQL) => sql`(
  ${t}.requester_auth -> 'carried_from' IS NULL
  AND coalesce(${t}.requester_auth -> 'via', '[]'::jsonb) = '[]'::jsonb
  AND (${t}.sent_by_person OR ${t}.from_person_message
    OR (${t}.requester_kind = 'api_key' AND ${d}.answered_by #>> '{principal,id}' = ${t}.requester_id)))`;

/** Whether turn `t` goes on from a call that was allowed or a question answered. */
const allowed = (t: SQL) => sql`(
  ${t}.requester_auth #>> '{carried_from,reason}' = 'continuation'
  AND EXISTS (
    SELECT 1 FROM turns pt JOIN pending_requests ar ON ar.turn_id = pt.id
    WHERE pt.session_id = ${t}.session_id
      AND pt.sequence::text = ${t}.requester_auth #>> '{carried_from,turn}'
      AND ar.answered_at IS NOT NULL
      AND ar.settled_reason IS DISTINCT FROM ${REQUEST_DENIED}))`;

/**
 * The sequences of turn `t` and of the turns whose work it is once more: the
 * platform cut them off, and runs their input again or has them go on.
 */
const runsOf = (t: SQL) => sql`(
  WITH RECURSIVE run (sequence) AS (
    SELECT ${t}.sequence
    UNION
    SELECT earlier.sequence FROM run
    JOIN turns later ON later.session_id = ${t}.session_id
      AND later.sequence = run.sequence
    JOIN turns earlier ON earlier.session_id = later.session_id
      AND earlier.sequence < later.sequence
      AND earlier.sequence::text = CASE
        WHEN later.prepend_skip_reason = 'retry' THEN later.prepended_turn::text
        WHEN later.requester_auth #>> '{carried_from,reason}' = ${CARRIED_BY_BOUNDARY_STOP}
          THEN later.requester_auth #>> '{carried_from,turn}' END)
  SELECT run.sequence FROM run)`;

/**
 * Whether what turn `t` was handed is lost to the session: it was cancelled,
 * or cut off, which goes on from the save before it, or its input never
 * reached the engine.
 */
export const handedInVain = (t: SQL) => sql`(${t}.status = 'cancelled'
  OR (${t}.status = 'failed'
    AND ${t}.terminal_reason IN (${sqlLiterals(CUT_OFF_TURN_REASONS)}))
  OR coalesce(${t}.terminal_reason, '')
    IN (${sqlLiterals(BEFORE_INPUT_TURN_REASONS)}))`;

/**
 * Whether turn `t` was lost with its worker and no run of its own follows, by
 * the platform or a person's [Continue]: what waits behind it, or comes next,
 * goes on from it (cut-off-input.ts).
 */
const leftToNext = (t: SQL) => sql`(${t}.status = 'failed'
  AND ${t}.terminal_reason IN (${sqlLiterals(LOST_TURN_REASONS)})
  AND NOT EXISTS (SELECT 1 FROM turns again
    WHERE again.session_id = ${t}.session_id
      AND again.prepended_turn = ${t}.sequence
      AND again.prepend_skip_reason IN ('retry', 'continuation')))`;

/**
 * Whether turn `t` is the word `d` waits for, said since: words handed out
 * before it are none, however late a run of them is.
 */
const saidSince = (t: SQL, d: SQL) => sql`(${wordFor(t, d)}
  AND NOT EXISTS (SELECT 1 FROM turns r
    WHERE r.session_id = ${t}.session_id AND r.sequence IN ${runsOf(t)}
      AND r.delivery_started_at <= ${d}.answered_at))`;

/**
 * The denials of `session` that stand, as rows of `d`: no word they wait for
 * was handed out since, or in vain; with `before`, as it was at that time. Words
 * the platform lost end it still, where the next turn goes on from them. A
 * routine's run rests on none.
 */
export const standingDenials = (session: SQL, before?: SQL) => sql`
  FROM pending_requests d JOIN turns dt ON dt.id = d.turn_id
  WHERE d.session_id = ${session} AND d.settled_reason = ${REQUEST_DENIED}
    AND NOT ${ofRoutine(sql.raw("dt"))}
    ${before === undefined ? sql`` : sql`AND d.answered_at < ${before}`}
    AND NOT EXISTS (
      SELECT 1 FROM turns lt
      WHERE lt.session_id = d.session_id
        AND lt.delivery_started_at > d.answered_at
        ${before === undefined ? sql`` : sql`AND lt.delivery_started_at < ${before}`}
        AND (NOT ${handedInVain(sql.raw("lt"))} OR ${leftToNext(sql.raw("lt"))})
        AND ${saidSince(sql.raw("lt"), sql.raw("d"))})`;

/** Whether `session` rests: nothing but the word a denial waits for wakes it. */
export const sessionRests = (session: SQL) =>
  sql<boolean>`EXISTS (SELECT 1 ${standingDenials(session)})`;

/**
 * Whether the queued turn `t` waits out a rest: a denial stands, and `t` is
 * neither the word it waits for, nor a routine's, nor goes on with what was
 * allowed or with a person's work the platform cut off.
 */
export const waitsOut = (t: SQL) => sql`EXISTS (
  SELECT 1 ${standingDenials(sql`${t}.session_id`)}
    AND NOT EXISTS (SELECT 1 FROM turns c
      WHERE c.session_id = ${t}.session_id AND c.sequence IN ${runsOf(t)}
        AND (${wordFor(sql.raw("c"), sql.raw("d"))}
          OR ${ofRoutine(sql.raw("c"))} OR ${allowed(sql.raw("c"))})))`;

/** Whether no denial stands once the queued turn `t` is handed out. */
export const leavesNoRest = (t: SQL) => sql`
  NOT EXISTS (SELECT 1 ${standingDenials(sql`${t}.session_id`)}
    AND NOT ${saidSince(t, sql.raw("d"))})`;

/** Whether a person or a key denied a call of the turn. */
export async function callDenied(
  tx: Database,
  turn: { sessionId: string; sequence: number },
): Promise<boolean> {
  const [row] = rowsOf<{ denied: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (
        SELECT 1 FROM pending_requests dr JOIN turns dt ON dt.id = dr.turn_id
        WHERE dt.session_id = ${turn.sessionId}::uuid
          AND dt.sequence = ${turn.sequence}
          AND dr.settled_reason = ${REQUEST_DENIED}) AS denied`),
  );
  return row?.denied === true;
}

/**
 * Whether a session paused on a call that was then denied has input to go on
 * with: its last turn ended on the denial, and nothing else wakes it.
 */
export async function goesOnFromDenial(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ goes: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (
          SELECT 1 FROM pending_requests dr
          JOIN turns dt ON dt.id = dr.turn_id
          WHERE dr.session_id = ${sessionId}::uuid
            AND dr.settled_reason = ${REQUEST_DENIED}
            AND NOT EXISTS (
              SELECT 1 FROM turns lt WHERE lt.session_id = dr.session_id
                AND lt.delivery_started_at > dt.delivery_started_at))
        AND EXISTS (
          SELECT 1 FROM turns q
          WHERE q.session_id = ${sessionId}::uuid AND q.status = 'queued')
        AS goes`),
  );
  return row?.goes === true;
}
