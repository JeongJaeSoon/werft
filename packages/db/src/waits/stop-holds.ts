import type { WaitHeldReason, WaitState } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  personWaitsOnTurn,
  type SubmittedTurn,
  submitterStands,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { wokenTurnCause } from "./held-cause.ts";
import { askerReaches } from "./topic-arm.ts";
import type { SessionWait, TopicWait } from "./wait-store.ts";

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

/** Whether the turn `w` woke last did its work, so the wait is over. */
const wokenTurnDone = sql`(w.state = 'waking' AND coalesce(
  CASE WHEN w.topic_id IS NOT NULL THEN (
    SELECT t.state = 'decided' FROM conversation_turns t
    WHERE t.id = ${lastWoken})
  ELSE (
    SELECT t.status = 'completed' AND ${wokenTurnCause} IS NULL
    FROM turns t
    WHERE t.session_id = w.session_id
      AND t.requester_auth ->> 'method' = 'wait'
      AND t.requester_auth ->> 'wait_id' = w.id::text
    ORDER BY t.sequence DESC LIMIT 1) END, false))`;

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
    UPDATE agent_waits w SET state = 'held',
      held_reason = 'emergency_stopped', held_at = clock_timestamp(),
      next_check_at = NULL
    WHERE ${open} AND NOT ${wokenTurnDone}`);
  return ended;
}

/** Turns of session wait `w` a person sent since the stop held it. */
const sentSinceStop = () => sql`FROM turns
  WHERE turns.session_id = w.session_id AND turns.created_at > w.held_at
    AND ${personWaitsOnTurn}`;

/** The resumes of its session a person asked for since. */
const resumedSinceStop = sql`FROM receipts r
  JOIN sessions rs ON rs.id = w.session_id
  WHERE r.owner_id IN (rs.owner_id, rs.workspace_id::text)
    AND r.created_at > w.held_at AND r.operation = 'resume'
    AND r.status <> 'failed'
    AND r.target_ref ->> 'session_id' = w.session_id::text
    AND r.actor ->> 'actor_user_id' IS NOT NULL`;

/** Whether a person went on with the session of the stop-held `w`. */
export const sessionGoneOnSinceStop = () => sql<boolean>`(
  EXISTS (SELECT 1 ${sentSinceStop()})
  OR EXISTS (SELECT 1 ${resumedSinceStop}))`;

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
          turns.requester_auth ${sentSinceStop()}
        UNION ALL
        SELECT NULL, 'user', r.actor ->> 'actor_user_id', NULL
        ${resumedSinceStop}) asked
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
 * The turns people called the agent for in the thread of the stop-held `w`
 * since, that are over: what one asked for goes before the wait.
 */
const calledSinceStop = sql`FROM conversation_turns ct
  WHERE ct.topic_id = w.topic_id AND ct.agent_id = w.agent_id
    AND ct.requester_kind = 'user' AND ct.created_at > w.held_at
    AND ct.state NOT IN ('received', 'running')`;

/** Whether a person called the agent there since. */
export const threadCalledSinceStop = sql<boolean>`EXISTS (
  SELECT 1 ${calledSinceStop})`;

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
      SELECT called.* FROM agent_waits w
      CROSS JOIN LATERAL (
        SELECT ct.requester_id AS user_id, min(ct.created_at) AS at
        ${calledSinceStop} GROUP BY ct.requester_id) called
      WHERE w.id = ${wait.id}::uuid ORDER BY called.at`),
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
