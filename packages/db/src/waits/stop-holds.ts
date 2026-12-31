import {
  UNFINISHED_TURN_STATUSES,
  type WaitHeldReason,
  type WaitState,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { askerReaches, threadAttachedSession } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  personWaitsOnTurn,
  type SubmittedTurn,
  submitterStands,
  takenOut,
  takesUpEarlierMessage,
  undoing,
} from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { didItsWork, lastWokenTurnOf } from "./held-cause.ts";
import {
  nextLookColumns,
  noteAfterTurn,
  reviewDealtWith,
  type SessionWait,
  type TopicWait,
} from "./wait-store.ts";

// The waits an emergency stop holds. Turning on again what was stopped lifts
// none of them: each goes on once a person who may have the agent work there
// now asks it for more in the wait's own thread or session. Its end date runs
// on, and past it the wait ends with no word in the thread.

/** Whether an emergency stop holds the wait, as its row says. */
export const heldByStop = (wait: {
  state: WaitState;
  heldReason: WaitHeldReason | null;
}): boolean => wait.state === "held" && wait.heldReason === "emergency_stopped";

/** The same of the outer `w`. */
export const waitHeldByStop = sql<boolean>`(
  w.state = 'held' AND w.held_reason = 'emergency_stopped')`;

/** The turn wait `w` woke last, of a thread. */
export const lastWoken = sql`(
  SELECT e.conversation_turn_id FROM inbound_events e
  WHERE e.target_id = w.id AND e.conversation_turn_id IS NOT NULL
  ORDER BY e.settled_at DESC LIMIT 1)`;

/**
 * Whether the turn `w` woke last did its work, so the wait is over. So is one
 * for a time that a person's words were told of, though they stopped those.
 */
export const wokenTurnDone = () => sql`(w.state = 'waking' AND coalesce(
  CASE WHEN w.topic_id IS NOT NULL THEN (
    SELECT t.state = 'decided' FROM conversation_turns t
    WHERE t.id = ${lastWoken})
  ELSE ${lastWokenTurnOf(
    sql.raw("w"),
    sql`(${didItsWork} OR (w.due_at IS NOT NULL
      AND t.status = 'interrupted' AND t.taken_along))`,
  )} END, false))`;

/**
 * Held from now; once it goes on, its writers are asked of anew too. Built at
 * each use, as an import cycle can load this file before `wait-store.ts`.
 */
const holdForStop = () => sql`state = 'held',
  held_reason = 'emergency_stopped', held_at = clock_timestamp(),
  ${nextLookColumns(null)}, author_check_at = NULL, author_checks = 0`;

/**
 * Holds the open waits that `which` (SQL over `w`) names for an emergency
 * stop, in its transaction, around `endTurns`, which ends the conversation
 * turns it covers. The waits are locked first: whoever ends or judges one
 * holds it before the line of turns. The caller holds what an arming or a
 * wake reads the stop from, so none comes between; one that came before is
 * held here, with the turn it woke already ended. A wait held already is held
 * anew from now, for this stop.
 */
export async function holdWaitsOfStop<T>(
  tx: Database,
  which: SQL,
  endTurns: () => Promise<T>,
): Promise<T> {
  const open = sql`w.state <> 'ended' AND ${which}`;
  await tx.execute(sql`
    SELECT 1 FROM agent_waits w WHERE ${open} ORDER BY w.id FOR UPDATE`);
  const ended = await endTurns();
  await tx.execute(sql`
    UPDATE agent_waits w SET ${holdForStop()}
    WHERE ${open} AND NOT ${wokenTurnDone()}`);
  // One that follows reviews is not over with the one it dealt with.
  await tx.execute(sql`
    UPDATE agent_waits SET ${holdForStop()}, note = ${noteAfterTurn},
      baseline = ${reviewDealtWith}
    WHERE id IN (SELECT w.id FROM agent_waits w
      WHERE ${open} AND w.follows_reviews AND ${wokenTurnDone()})`);
  return ended;
}

/**
 * Holds the waits that woke `turnIds`, thread turns whose decision the same
 * stop gave up: what they were woken for was not done. Within the stop's
 * transaction, after `holdWaitsOfStop`, which locked them.
 */
export async function holdWaitsGivenUp(
  tx: Database,
  turnIds: readonly string[],
): Promise<void> {
  if (turnIds.length === 0) return;
  await tx.execute(sql`
    UPDATE agent_waits w SET ${holdForStop()}
    WHERE w.state = 'waking' AND w.id IN (
      SELECT e.target_id FROM inbound_events e
      WHERE e.target_kind = 'wait'
        AND e.conversation_turn_id = ANY(${`{${turnIds.join(",")}}`}::uuid[]))`);
}

/**
 * The turns people sent `session` since the stop held `w`. One that takes up
 * a message from before by itself is nobody's word since, nor is one its person
 * took out, or that only undoes such a message.
 */
const sentSinceStop = (session: SQL) => sql`FROM turns
  WHERE turns.session_id = ${session} AND turns.created_at > w.held_at
    AND ${personWaitsOnTurn} AND NOT ${takesUpEarlierMessage()}
    AND NOT ${undoing(sql.raw("turns"))} AND NOT ${takenOut(sql.raw("turns"))}`;

/** What people did since to put it back to work: a resume, or a recovery. */
const resumedSinceStop = (session: SQL) => sql`FROM receipts r
  JOIN sessions rs ON rs.id = ${session}
  WHERE r.owner_id IN (rs.owner_id, rs.workspace_id::text)
    AND r.created_at > w.held_at
    AND (r.operation = 'resume' OR (r.operation = 'recovery_decision'
      AND r.result ->> 'resulting_admission_state' = 'active'))
    AND r.status <> 'failed'
    AND r.target_ref ->> 'session_id' = rs.id::text
    AND r.actor ->> 'actor_user_id' IS NOT NULL`;

const OWN_SESSION = sql`w.session_id`;

/** Whether a person went on with the session of the stop-held `w`. */
export const sessionGoneOnSinceStop = () => sql<boolean>`(
  EXISTS (SELECT 1 ${sentSinceStop(OWN_SESSION)})
  OR EXISTS (SELECT 1 ${resumedSinceStop(OWN_SESSION)}))`;

/** The same, by one of them who may have the agent go on there now. */
export async function mayGoOnAfterStop(
  tx: Database,
  wait: SessionWait,
): Promise<boolean> {
  const asked = rowsOf<{
    actor_id: string | null;
    requester_kind: string | null;
    requester_id: string | null;
    requester_auth: SubmittedTurn["requesterAuth"];
  }>(
    await tx.execute(sql`
      SELECT asked.* FROM agent_waits w
      CROSS JOIN LATERAL (
        SELECT turns.actor_id, turns.requester_kind, turns.requester_id,
          turns.requester_auth ${sentSinceStop(OWN_SESSION)}
        UNION ALL
        SELECT NULL, 'user', r.actor ->> 'actor_user_id', NULL
        ${resumedSinceStop(OWN_SESSION)}) asked
      WHERE w.id = ${wait.id}::uuid`),
  );
  const session = { id: wait.place.sessionId, workspaceId: wait.workspaceId };
  for (const by of asked) {
    const stands = await submitterStands(tx, session, wait.agentId, {
      actorId: by.actor_id,
      requesterKind: by.requester_kind,
      requesterId: by.requester_id,
      requesterAuth: by.requester_auth,
    });
    if (stands) return true;
  }
  return false;
}

/**
 * Who called the agent in the thread of the stop-held `w` since, and when: in
 * a turn of the thread's own, in one of the work the thread is bound to (sent
 * there, or a post of the thread it took in with another's), or by putting
 * that work back to work. Only what is over: what one asked for goes before
 * the wait. A key's call is none in a thread, and a task opened there says
 * nothing more than the turn that opened it.
 */
const calledSinceStop = () => {
  const work = threadAttachedSession(sql`w.agent_id`, sql`w.topic_id`);
  const unfinished = sqlLiterals(UNFINISHED_TURN_STATUSES);
  return sql`(
    SELECT ct.requester_id AS user_id, ct.created_at AS at
    FROM conversation_turns ct
    WHERE ct.topic_id = w.topic_id AND ct.agent_id = w.agent_id
      AND ct.requester_kind = 'user' AND ct.created_at > w.held_at
      AND ct.state NOT IN ('received', 'running')
    UNION ALL
    SELECT turns.requester_id, turns.created_at ${sentSinceStop(work)}
      AND turns.sent_by_person AND turns.status NOT IN (${unfinished})
      AND turns.requester_auth ->> 'method' <> 'personal_key'
    UNION ALL
    SELECT i.requester_id, it.created_at FROM conversation_inputs i
    JOIN turns it ON it.id = i.turn_id
    WHERE i.topic_id = w.topic_id AND i.requester_kind = 'user'
      AND it.created_at > w.held_at AND it.status NOT IN (${unfinished})
    UNION ALL
    SELECT r.actor ->> 'actor_user_id', r.created_at ${resumedSinceStop(work)}
      AND r.actor #>> '{principal,kind}' <> 'api_key'
      AND NOT EXISTS (SELECT 1 FROM turns rt
        WHERE rt.session_id = rs.id AND rt.status IN (${unfinished})))`;
};

/** Whether a person called the agent there since. */
export const threadCalledSinceStop = () => sql<boolean>`EXISTS (
  SELECT 1 FROM ${calledSinceStop()} called)`;

/**
 * When the first of them who may have the agent go on with the wait there now
 * called it; null while no one has.
 */
export async function calledAfterStopAt(
  tx: Database,
  wait: TopicWait,
  channelId: string,
): Promise<Date | null> {
  const calls = rowsOf<{ user_id: string; at: Date | string }>(
    await tx.execute(sql`
      SELECT called.user_id, min(called.at) AS at FROM agent_waits w
      CROSS JOIN LATERAL ${calledSinceStop()} called
      WHERE w.id = ${wait.id}::uuid
      GROUP BY called.user_id ORDER BY min(called.at)`),
  );
  const { target, workspaceId, agentId } = wait;
  for (const call of calls) {
    const reaches = await askerReaches(tx, {
      workspaceId,
      agentId,
      channelId,
      userId: call.user_id,
      repositoryId: target.kind === "slack_reply" ? null : target.repositoryId,
    });
    if (reaches) return new Date(call.at);
  }
  return null;
}
