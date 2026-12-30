import {
  BEFORE_INPUT_TURN_REASONS,
  CUT_OFF_TURN_REASONS,
  LOST_WORKER_TURN_REASONS,
  type ReceiptActor,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_INTERRUPTED_BEFORE_INPUT_REASON,
  TURN_STORAGE_UNAVAILABLE_REASON,
  TURN_TAKEN_ALONG_REASON,
} from "@werft-ai/contracts";
import { REQUEST_DENIED } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { controlledByWriter } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { CARRIED_BY_BOUNDARY_STOP } from "./boundary-stop.ts";

// A session rests once a call of it was denied, or a person or a key stopped
// its work: only the word that waits for takes the work on. What waits that
// out is not in the queue (taken-along.ts), so whoever reads queued turns
// reads what will run.

/** The platform lost the turn's worker or its save; nobody stopped the work. */
const LOST_TURN_REASONS = [
  ...LOST_WORKER_TURN_REASONS,
  TURN_STORAGE_UNAVAILABLE_REASON,
] as const;

/** Whether turn `t` is a routine's run, or goes on from one. */
const ofRoutine = (t: SQL) => sql`coalesce(
  ${t}.requester_auth -> 'root' ->> 'requester_kind', ${t}.requester_kind, ''
) = 'routine'`;

/** Whether turn `t` is a routine's new run, and goes on from nothing. */
const newRun = (t: SQL) => sql`(${t}.requester_kind = 'routine'
  AND ${t}.requester_auth -> 'carried_from' IS NULL)`;

/**
 * Whether turn `t` asks to undo what was done for a message its person took
 * out. It runs while the session rests, and leaves it resting.
 */
export const undoing = (t: SQL) =>
  sql`(${t}.requester_auth -> 'undoes' IS NOT NULL)`;

/**
 * Whether turn `t` is of a message its person took out of the work, however
 * the turn ended, or has yet to; with `before`, whether it was by then.
 */
export const takenOut = (t: SQL, before?: SQL) => sql`EXISTS (
  SELECT 1 FROM session_stops ts WHERE ts.session_id = ${t}.session_id
    AND ts.taken_out = coalesce(${t}.asked_sequence, ${t}.sequence)
    ${before === undefined ? sql`` : sql`AND ts.created_at < ${before}`})`;

/**
 * Whether turn `t` is a word as the hold `d` waits for: a person's, sent here
 * or to the thread and handed on from it, or, where a key's it was, the same
 * key's. What another agent passed on (`via`) is that agent's word, and a turn
 * carried on from another says nothing new, nor does one that only undoes.
 */
const spoken = (t: SQL, d: SQL) => sql`(
  ${t}.requester_auth -> 'carried_from' IS NULL
  AND NOT ${undoing(t)}
  AND coalesce(${t}.requester_auth -> 'via', '[]'::jsonb) = '[]'::jsonb
  AND (${t}.sent_by_person OR ${t}.from_person_message
    OR (${t}.requester_kind = 'api_key' AND ${d}.held_by #>> '{principal,id}' = ${t}.requester_id)))`;

/** The same, and not taken out, by the time `before` where it is given. */
const wordFor = (t: SQL, d: SQL, before?: SQL) => sql`(${spoken(t, d)}
  AND NOT ${takenOut(t, before)})`;

/** Whether turn `t` goes on from a call that was allowed, a question answered. */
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

/** Whether a run of turn `t` was handed out before the hold `d`. */
const handedBefore = (t: SQL, d: SQL) => sql`EXISTS (SELECT 1 FROM turns r
  WHERE r.session_id = ${t}.session_id AND r.sequence IN ${runsOf(t)}
    AND r.delivery_started_at <= ${d}.held_at)`;

/**
 * Whether turn `t` is the word `d` waits for, said since: words handed out
 * before it are none, however late a run of them is.
 */
const saidSince = (
  t: SQL,
  d: SQL,
  before?: SQL,
) => sql`(${wordFor(t, d, before)}
  AND NOT ${handedBefore(t, d)})`;

/**
 * What ever held `session`: its denied calls, but a routine's run rests on
 * none, and the stops of its work, whose `request_id` is null.
 */
const holdsOf = (session: SQL) => sql`(
  SELECT dr.request_id, dr.session_id, dr.answered_at AS held_at,
    dr.answered_by AS held_by
  FROM pending_requests dr JOIN turns dt ON dt.id = dr.turn_id
  WHERE dr.session_id = ${session} AND dr.settled_reason = ${REQUEST_DENIED}
    AND NOT ${ofRoutine(sql.raw("dt"))}
  UNION ALL
  SELECT NULL, st.session_id, st.created_at, st.held_by
  FROM session_stops st
  WHERE st.session_id = ${session} AND st.held_by IS NOT NULL)`;

/**
 * The holds of `session` that stand, as rows of `d`: no word they wait for
 * was handed out since, or in vain; with `before`, as it was at that time.
 * Words the platform lost end it still, where the next turn goes on from them.
 */
export const standingHolds = (session: SQL, before?: SQL) => sql`
  FROM ${holdsOf(session)} d
  WHERE ${before === undefined ? sql`true` : sql`d.held_at < ${before}`}
    AND NOT EXISTS (
      SELECT 1 FROM turns lt
      WHERE lt.session_id = d.session_id
        AND lt.delivery_started_at > d.held_at
        ${before === undefined ? sql`` : sql`AND lt.delivery_started_at < ${before}`}
        AND (NOT ${handedInVain(sql.raw("lt"))} OR ${leftToNext(sql.raw("lt"))})
        AND ${saidSince(sql.raw("lt"), sql.raw("d"), before)})`;

/** Whether `session` rests: nothing but the word a hold waits for wakes it. */
export const sessionRests = (session: SQL) =>
  sql<boolean>`EXISTS (SELECT 1 ${standingHolds(session)})`;

/**
 * Whether session `s` rests where input is taken: what comes for it without a
 * person is set aside at once, whatever still runs there, and goes with the
 * word that ends the rest.
 */
export const takesSetAside = (s: "s") => sql<boolean>`(
  (${sql.raw(s)}.admission_state = 'active'
    OR (${sql.raw(s)}.admission_state = 'paused'
      AND ${sql.raw(s)}.pause_reason = 'awaiting_input'))
  AND ${sessionRests(sql`${sql.raw(s)}.id`)})`;

/** Whether a hold stands that a stop by `by` would add nothing to. */
export async function heldFor(
  tx: Database,
  sessionId: string,
  by: ReceiptActor,
): Promise<boolean> {
  const [row] = rowsOf<{ held: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (SELECT 1 ${standingHolds(sql`${sessionId}::uuid`)}
        AND (d.held_by #>> '{principal,kind}' IS DISTINCT FROM 'api_key'
          OR d.held_by #>> '{principal,id}' = ${by.principal.id})) AS held`),
  );
  return row?.held === true;
}

/**
 * Whether the queued turn `t` waits out a rest: a hold stands, and `t` is
 * neither the word it waits for, nor a routine's, nor undoes a message, nor
 * goes on with what was allowed or with a person's work the platform cut off.
 * A stop ends that work too, and a routine's run at work: only words, undoing
 * and runs new since pass it.
 */
const waitsOut = (t: SQL) => sql`EXISTS (
  SELECT 1 ${standingHolds(sql`${t}.session_id`)}
    AND NOT EXISTS (SELECT 1 FROM turns c
      WHERE c.session_id = ${t}.session_id AND c.sequence IN ${runsOf(t)}
        AND CASE WHEN d.request_id IS NULL
          THEN (${wordFor(sql.raw("c"), sql.raw("d"))} OR ${newRun(sql.raw("c"))}
              OR ${allowed(sql.raw("c"))} OR ${undoing(sql.raw("c"))})
            AND NOT ${handedBefore(t, sql.raw("d"))}
          ELSE ${wordFor(sql.raw("c"), sql.raw("d"))}
            OR ${ofRoutine(sql.raw("c"))} OR ${allowed(sql.raw("c"))}
            OR ${undoing(sql.raw("c"))} END))`;

/**
 * Whether no hold stands once the queued turn `t` is handed out; with `before`,
 * of one that was handed out then.
 */
export const leavesNoRest = (t: SQL, before?: SQL) => sql`
  NOT EXISTS (SELECT 1 ${standingHolds(sql`${t}.session_id`, before)}
    AND NOT ${saidSince(t, sql.raw("d"), before)})`;

/**
 * Whether what turn `sequence` of `session` hung on outside is held: someone
 * who may stop that turn and no more stopped it, and since then nobody spoke
 * but people who neither did that, nor asked for the turn, nor may control the
 * session. The session itself rests on no such stop. With `word`, once that
 * queued turn is handed out.
 */
export const heldWithTurn = (
  db: Database,
  session: SQL,
  sequence: SQL,
  word?: SQL,
) => sql<boolean>`EXISTS (
  SELECT 1 FROM (
    SELECT st.session_id, st.created_at AS held_at, st.held_by,
      st.own_input_of::text AS stopper, st.running_turn_id
    FROM session_stops st
    WHERE st.session_id = ${session} AND st.own_input_of IS NOT NULL) d
  JOIN turns stopped ON stopped.session_id = d.session_id
    AND stopped.sequence::text = d.running_turn_id
  WHERE ${sequence} IN ${runsOf(sql.raw("stopped"))}
    AND NOT EXISTS (
      SELECT 1 FROM turns lt
      WHERE lt.session_id = d.session_id
        AND (lt.delivery_started_at > d.held_at
          ${word === undefined ? sql`` : sql`OR lt.id = ${word}.id`})
        AND (NOT ${handedInVain(sql.raw("lt"))} OR ${leftToNext(sql.raw("lt"))})
        AND ${saidSince(sql.raw("lt"), sql.raw("d"))}
        AND EXISTS (
          SELECT 1 FROM users writer
          WHERE ((lt.requester_kind = 'user' AND lt.requester_id = writer.id::text)
              OR EXISTS (SELECT 1 FROM conversation_inputs i
                WHERE i.turn_id = lt.id AND i.requester_kind = 'user'
                  AND i.requester_id = writer.id::text))
            AND (writer.id::text = d.stopper
              OR (stopped.requester_kind = 'user'
                AND writer.id::text = stopped.requester_id)
              OR ${controlledByWriter(db, sql`d.session_id`, sql`writer.id`)}))))`;

/**
 * Whether what the agent set for later in `session` waits for a person's next
 * words, and starts nothing when it comes due: the session rests on a hold from
 * after it was asked for (`askedAt`), or the stop was of the turn alone that set
 * it, one of `setBy` (SQL: the sequences). With `word`, once that queued turn is
 * handed out: what waits no more goes with it.
 */
export const waitsForWord = (
  db: Database,
  session: SQL,
  { setBy, askedAt }: { setBy: SQL; askedAt: SQL },
  word?: SQL,
) => sql<boolean>`(
  EXISTS (SELECT 1 ${standingHolds(session)}
    AND d.held_at >= ${askedAt}
    ${word === undefined ? sql`` : sql`AND NOT ${saidSince(word, sql.raw("d"))}`})
  OR EXISTS (SELECT 1 FROM (${setBy}) set_by (sequence)
    WHERE ${heldWithTurn(db, session, sql`set_by.sequence`, word)}))`;

/**
 * The same of wait `waitId`, armed in its session for a time; false for one on
 * anything else, which a rest alone sets aside. One a person armed again was
 * asked for then.
 */
export const timeWaitsForWord = (
  db: Database,
  waitId: SQL,
  word?: SQL,
) => sql<boolean>`EXISTS (
  SELECT 1 FROM agent_waits aw
  JOIN turns setter ON setter.session_id = aw.session_id
    AND setter.sequence = aw.armed_turn_sequence
  WHERE aw.id = ${waitId} AND aw.due_at IS NOT NULL
    AND ${waitsForWord(
      db,
      sql`aw.session_id`,
      {
        setBy: sql`SELECT aw.armed_turn_sequence`,
        askedAt: sql`CASE WHEN aw.asker_root IS NULL
          THEN setter.created_at ELSE aw.created_at END`,
      },
      word,
    )})`;

/** The wait for a time whose turn `t` is; null for any other turn. */
export const timeOf = (t: SQL) => sql`(SELECT aw.id FROM agent_waits aw
  WHERE aw.due_at IS NOT NULL AND aw.id = CASE
    WHEN ${t}.requester_auth ->> 'method' = 'wait'
      AND ${t}.requester_auth #>> '{carried_from,reason}' = 'wait'
    THEN (${t}.requester_auth ->> 'wait_id')::uuid END)`;

/** Whether the queued turn `t` does not run, and goes with the next words. */
export const goesWithWord = (db: Database, t: SQL) => sql`(
  CASE WHEN ${timeOf(t)} IS NOT NULL THEN ${timeWaitsForWord(db, timeOf(t))}
  ELSE ${waitsOut(t)} END)`;

/** The turn whose input turn `t` runs again or goes on with, by its sequence. */
const runsFor = (t: SQL) => sql`CASE
  WHEN ${t}.prepend_skip_reason IN ('retry', 'continuation')
    THEN ${t}.prepended_turn
  ELSE (${t}.requester_auth #>> '{carried_from,turn}')::int END`;

/**
 * The turns of the session that go on with work a stop left unfinished, each
 * with the turn that was stopped, at work or waiting for an answer: the first
 * word that came since, and the next one too where every run of that was
 * handed out in vain, or it was taken out before it was done. A word came when
 * it was first sent, however late a run of it is; one sent after the session
 * was started over goes on with nothing from before.
 *
 * A stop is what a person or a key asked for. An interrupt of theirs has its
 * idempotency key, which none of the platform's own has: not a denied call's,
 * nor that of a right taken back, a person who left, a source deleted or a
 * channel archived. A stop in a thread names the turn at work before it
 * interrupts it: that turn is stopped from then, however it ends short of
 * done, and whether the interrupt comes or not. It also takes back what waits
 * for an answer. One that nobody asked for is a channel archived.
 */
export async function wordsAfterStop(
  db: Database,
  sessionId: string,
): Promise<{ stopped: number; word: number }[]> {
  const [t, d] = [sql.raw("t"), sql.raw("d")];
  const id = sql`${sessionId}::uuid`;
  return rowsOf(
    await db.execute(sql`
      WITH RECURSIVE stop (stopped, held_at, held_by) AS (
        SELECT w.sequence, r.created_at, r.actor
        FROM sessions s
        JOIN idempotency_keys k ON k.principal = s.owner_id
          AND k.operation = 'interrupt' AND k.resource = s.id::text
        JOIN receipts r ON r.id = k.receipt_id
        JOIN turns w ON w.session_id = s.id
          AND w.sequence::text = r.target_ref ->> 'turn_id'
        LEFT JOIN session_stops half ON half.session_id = s.id
          AND half.idempotency_key = k.key
        WHERE s.id = ${id} AND half.taken_out IS NULL
          AND w.status <> 'completed'
          AND (EXISTS (SELECT 1 FROM control_intents ci
              WHERE ci.receipt_id = r.id)
            OR EXISTS (SELECT 1 FROM pending_requests pr
              WHERE pr.session_id = s.id AND pr.turn_id = w.id
                AND pr.settled_at = r.created_at))
        UNION ALL
        SELECT w.sequence, st.created_at, st.held_by
        FROM session_stops st
        JOIN turns w ON w.session_id = st.session_id
          AND w.sequence::text = st.running_turn_id
        WHERE st.session_id = ${id} AND st.taken_out IS NULL
          AND st.asked_by IS NOT NULL AND w.status <> 'completed'
        UNION ALL
        SELECT w.sequence, st.created_at, st.held_by
        FROM session_stops st
        JOIN pending_requests pr ON pr.session_id = st.session_id
          AND pr.parked_at < st.created_at
          AND pr.settled_at >= date_trunc('milliseconds', st.created_at)
        JOIN turns w ON w.id = pr.turn_id
        WHERE st.session_id = ${id} AND st.kind = 'stop'
          AND st.own_input_of IS NULL AND st.asked_by IS NOT NULL),
      d AS MATERIALIZED (
        SELECT DISTINCT ON (stopped) stopped, held_at, held_by FROM stop
        ORDER BY stopped, held_at),
      run (sequence, word) AS (
        SELECT t.sequence, t.sequence FROM turns t
        WHERE t.session_id = ${id} AND ${runsFor(t)} IS NULL
        UNION ALL
        SELECT t.sequence, run.word FROM run
        JOIN turns t ON t.session_id = ${id}
          AND ${runsFor(t)} = run.sequence),
      word AS MATERIALIZED (
        SELECT run.word AS sequence, bool_or(NOT ${handedInVain(t)}
          AND (t.status = 'completed' OR NOT ${takenOut(t)})) AS taken_on
        FROM run JOIN turns t ON t.session_id = ${id}
          AND t.sequence = run.sequence
        GROUP BY run.word)
      SELECT stopped, word FROM (
        SELECT d.stopped, t.sequence AS word, bool_or(word.taken_on) OVER (
          PARTITION BY d.stopped ORDER BY t.sequence
          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS taken_on
        FROM d JOIN turns t ON t.session_id = ${id}
          AND t.created_at > d.held_at
        JOIN word ON word.sequence = t.sequence
        WHERE ${spoken(t, d)}
          AND NOT EXISTS (SELECT 1 FROM session_stops over
            WHERE over.session_id = ${id} AND over.through_turn IS NOT NULL
              AND over.through_turn >= d.stopped
              AND over.through_turn < t.sequence)) said
      WHERE taken_on IS NOT TRUE`),
  );
}

/**
 * Whether anything ever held the session, or what a turn of it set for later:
 * with nothing, no rest is judged.
 */
export async function everHeld(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ held: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (SELECT 1 FROM ${holdsOf(sql`${sessionId}::uuid`)} d)
        OR EXISTS (SELECT 1 FROM session_stops own
          WHERE own.session_id = ${sessionId}::uuid
            AND own.own_input_of IS NOT NULL) AS held`),
  );
  return row?.held === true;
}

/**
 * Whether a stop names turn `sequence` of `session` as the one it ended: from
 * when the stop is written, which may be before the interrupt is.
 */
export const stopNames = (session: SQL, sequence: SQL) => sql<boolean>`EXISTS (
  SELECT 1 FROM session_stops st WHERE st.session_id = ${session}
    AND st.kind <> 'restart' AND st.running_turn_id = ${sequence}::text)`;

/** The same of one turn. */
export async function namedByStop(
  tx: Database,
  turnRowId: number,
): Promise<boolean> {
  const [row] = rowsOf<{ named: boolean }>(
    await tx.execute(sql`
      SELECT ${stopNames(sql`t.session_id`, sql`t.sequence`)} AS named
      FROM turns t WHERE t.id = ${turnRowId}`),
  );
  return row?.named === true;
}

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
 * What stopped a turn that was not to go on: `stopped` where the platform did,
 * or nothing says who.
 */
export type StoppedBy = "denied" | "person" | "emergency" | "stopped" | null;

// What waits is set aside only where a person stopped the work or a call of it.
const PERSON_STOPS = sqlLiterals([
  "stop_requested",
  "own_input_stopped",
  TURN_TAKEN_ALONG_REASON,
]);

/** Whether an interrupt of turn `t` was asked for; with `byPerson`, by one. */
const interruptOf = (t: SQL, byPerson: boolean) => sql`EXISTS (
  SELECT 1 FROM control_intents ci JOIN receipts ir ON ir.id = ci.receipt_id
  WHERE ci.target_turn_id = ${t}.id AND ci.kind = 'interrupt'
    ${byPerson ? sql`AND ir.actor IS NOT NULL` : sql``})`;

/**
 * Whether a call of the turn was denied, or a stop of it was asked for:
 * settled or not, and however the turn then ended. A run of its input again
 * that was stopped before it had it is a stop of it too.
 */
export async function turnStoppedBy(
  tx: Database,
  turn: { sessionId: string; sequence: number },
): Promise<StoppedBy> {
  if (await callDenied(tx, turn)) return "denied";
  const [t, again] = [sql.raw("t"), sql.raw("again")];
  const [row] = rowsOf<{ by: StoppedBy }>(
    await tx.execute(sql`
      SELECT CASE
        WHEN t.terminal_reason = ${TURN_EMERGENCY_STOPPED_REASON}
          THEN 'emergency'
        WHEN ${interruptOf(t, true)}
          OR ${stopNames(sql`t.session_id`, sql`t.sequence`)} THEN 'person'
        WHEN ${interruptOf(t, false)} THEN 'stopped'
        ELSE (
          SELECT CASE
            WHEN bool_or(again.terminal_reason IN (${PERSON_STOPS})
              OR ${interruptOf(again, true)}) THEN 'person'
            WHEN count(*) > 0 THEN 'stopped' END
          FROM turns again
          WHERE again.session_id = t.session_id
            AND again.prepended_turn = t.sequence
            AND again.prepend_skip_reason IN ('retry', 'continuation')
            AND (again.status = 'cancelled' OR again.terminal_reason
              = ${TURN_INTERRUPTED_BEFORE_INPUT_REASON})) END AS by
      FROM turns t
      WHERE t.session_id = ${turn.sessionId}::uuid
        AND t.sequence = ${turn.sequence}`),
  );
  return row?.by ?? null;
}

/**
 * Whether a session paused on a call that was then denied, or stopped while
 * it was, has input to go on with: its last turn ended on that, and nothing
 * else wakes it.
 */
export async function goesOnFromHold(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ goes: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (
          SELECT 1 FROM turns dt
          WHERE dt.session_id = ${sessionId}::uuid
            AND (EXISTS (SELECT 1 FROM pending_requests dr
                WHERE dr.turn_id = dt.id
                  AND dr.settled_reason = ${REQUEST_DENIED})
              OR EXISTS (SELECT 1 FROM session_stops st
                WHERE st.session_id = dt.session_id AND st.held_by IS NOT NULL
                  AND st.created_at > dt.delivery_started_at))
            AND NOT EXISTS (
              SELECT 1 FROM turns lt WHERE lt.session_id = dt.session_id
                AND lt.delivery_started_at > dt.delivery_started_at))
        AND EXISTS (
          SELECT 1 FROM turns q
          WHERE q.session_id = ${sessionId}::uuid AND q.status = 'queued')
        AS goes`),
  );
  return row?.goes === true;
}
