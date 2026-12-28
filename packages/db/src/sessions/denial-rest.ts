import { REQUEST_DENIED } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { attempts, queueMessages, sessions, turns } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/** Whether turn `t` is a routine's run, or goes on from one. */
const ofRoutine = (t: SQL) => sql`coalesce(
  ${t}.requester_auth -> 'root' ->> 'requester_kind', ${t}.requester_kind, ''
) = 'routine'`;

/**
 * Whether turn `t` lifts a rest: a person's words, sent here or to the thread
 * and handed on from it, or a routine's run. What another agent passed on
 * (`via`) is that agent's word, though a person's message began it.
 */
const lifts = (t: SQL) => sql`(${t}.sent_by_person
  OR (${t}.from_person_message
    AND coalesce(${t}.requester_auth -> 'via', '[]'::jsonb) = '[]'::jsonb)
  OR ${ofRoutine(t)})`;

/** The denials of `session` no turn that lifts a rest was handed out since. */
const standingDenials = (session: SQL) => sql`
  SELECT 1 FROM pending_requests dr
  JOIN turns dt ON dt.id = dr.turn_id
  WHERE dr.session_id = ${session} AND dr.settled_reason = ${REQUEST_DENIED}
    AND NOT ${ofRoutine(sql.raw("dt"))}
    AND NOT EXISTS (
      SELECT 1 FROM turns lt
      WHERE lt.session_id = dr.session_id AND ${lifts(sql.raw("lt"))}
        AND lt.delivery_started_at > dr.answered_at)`;

/**
 * Whether `session` rests where a person denied a call: only what they send
 * takes it on, and whatever else waits in its queue stays there until then.
 * Read from the denial and the turns alone, so it holds whichever worker, or
 * none, the session has. A routine's run neither rests nor is held.
 */
export const restsOnDenial = (session: SQL) => sql<boolean>`(
  EXISTS (${standingDenials(session)})
  AND NOT EXISTS (
    SELECT 1 FROM turns wt
    WHERE wt.session_id = ${session} AND wt.status = 'queued'
      AND ${lifts(sql.raw("wt"))}))`;

export async function sessionRests(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ rests: boolean }>(
    await tx.execute(
      sql`SELECT ${restsOnDenial(sql`${sessionId}::uuid`)} AS rests`,
    ),
  );
  return row?.rests === true;
}

/** The head of a session's queue, or none while the session rests on it. */
export async function unlessResting<
  T extends { turn: { status: string; sessionId: string } },
>(tx: Database, head: T | undefined): Promise<T | undefined> {
  return head?.turn.status === "queued" &&
    (await sessionRests(tx, head.turn.sessionId))
    ? undefined
    : head;
}

/**
 * The same of the joined `sessions` and `attempts` row without its locks:
 * whether the head is still queued and no rest holds it, or is a turn the
 * attempt already holds.
 */
export const headDeliverable = () => sql<boolean | null>`(
  SELECT ${turns.attemptId} = ${attempts.id}
    OR (${turns.status} = 'queued' AND NOT ${restsOnDenial(sql`${sessions.id}`)})
  FROM ${queueMessages}
  INNER JOIN ${turns} ON ${turns.id} = ${queueMessages.turnId}
  WHERE ${queueMessages.sessionId} = ${sessions.id}
    AND ${queueMessages.kind} = 'message'
  ORDER BY ${queueMessages.id}
  LIMIT 1
)`;

/**
 * Whether a session paused on a call that was then denied has input to go on
 * with: its last turn ended on the denial, and nothing else wakes it.
 */
export async function goesOnFromDenial(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const session = sql`${sessionId}::uuid`;
  const [row] = rowsOf<{ goes: boolean }>(
    await tx.execute(sql`
      SELECT EXISTS (
          SELECT 1 FROM pending_requests dr
          JOIN turns dt ON dt.id = dr.turn_id
          WHERE dr.session_id = ${session}
            AND dr.settled_reason = ${REQUEST_DENIED}
            AND NOT EXISTS (
              SELECT 1 FROM turns lt WHERE lt.session_id = dr.session_id
                AND lt.delivery_started_at > dt.delivery_started_at))
        AND EXISTS (
          SELECT 1 FROM turns q
          WHERE q.session_id = ${session} AND q.status = 'queued')
        AND NOT ${restsOnDenial(session)} AS goes`),
  );
  return row?.goes === true;
}

/**
 * What goes ahead of an input that waited out a rest: turns run in the order
 * they came, so it is handed out before the person's message that ended it.
 */
export async function heldInputLine(
  tx: Database,
  turn: { id: number },
): Promise<string | null> {
  const [row] = rowsOf<{ held: boolean }>(
    await tx.execute(sql`
      SELECT NOT ${lifts(sql.raw("t"))}
        AND EXISTS (${standingDenials(sql`t.session_id`)}) AS held
      FROM turns t WHERE t.id = ${turn.id}`),
  );
  return row?.held === true
    ? "This input came while your work was stopped by a person's refusal. They have written to you since, and their message is one of your next inputs. Start no work on this one: end this turn without an answer, and take it up only as their message says."
    : null;
}
