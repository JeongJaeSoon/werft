import type {
  ConversationTopicId,
  WaitEndReason,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import {
  askedByPerson,
  conversationTurnHoldsPlace,
  ofSessionThread,
  stopUnstartedTry,
} from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { wokenTurnDone } from "./stop-holds.ts";
import {
  dropOpenEvent,
  moveWait,
  noteAfterTurn,
  reviewDealtWith,
} from "./wait-store.ts";

// The waits that end with what they rest on: their session's start-over, a
// deleted post, a closed Slack app.

/** Whether wait `w` is of the session, or of the thread it is the work of. */
export const waitOfSession = (sessionId: string) => sql`(
  w.session_id = ${sessionId}::uuid OR ${ofSessionThread("w", sessionId)})`;

/**
 * Ends the turn the wait woke last in its thread, if it has not started. The
 * wait's row is the caller's, locked before.
 */
export async function stopWokenTry(
  tx: Database,
  id: WaitId,
  topicId: ConversationTopicId,
): Promise<void> {
  const [woke] = rowsOf<{ id: string; woken_turn_id: string }>(
    await tx.execute(sql`
      SELECT e.id::text AS id, e.conversation_turn_id::text AS woken_turn_id
      FROM inbound_events e
      WHERE e.target_id = ${id}::uuid AND e.conversation_turn_id IS NOT NULL
      ORDER BY e.settled_at DESC LIMIT 1`),
  );
  if (woke === undefined) return;
  await stopUnstartedTry(tx, { ...woke, topic_id: topicId });
}

/**
 * Ends the open waits that `which` (SQL over `w`) names, with what had come
 * in for each, and the turn one woke in a thread that has not started.
 */
async function endOpenWaits(
  tx: Database,
  which: SQL,
  reason: WaitEndReason,
  now: Date,
): Promise<void> {
  const open = rowsOf<{
    id: WaitId;
    workspace_id: WorkspaceId;
    topic_id: ConversationTopicId | null;
  }>(
    await tx.execute(sql`
      SELECT w.id, w.workspace_id, w.topic_id FROM agent_waits w
      WHERE w.state <> 'ended' AND ${which}
      ORDER BY w.id
      FOR UPDATE`),
  );
  for (const { id, workspace_id: workspaceId, topic_id: topicId } of open) {
    if (topicId !== null) await stopWokenTry(tx, id, topicId);
    await moveWait(tx, workspaceId, id, { to: "ended", reason, now });
    await dropOpenEvent(tx, workspaceId, id, "target_ended", now);
  }
}

/** Deletes the notes a restart left for whoever arms their wait again. */
const forgetKeptNotes = (tx: Database, which: SQL) =>
  tx.execute(sql`
    UPDATE agent_waits w SET note = NULL
    WHERE w.state = 'ended' AND w.note IS NOT NULL AND ${which}`);

/**
 * Ends every open wait of the session, and of the thread it is the work of,
 * as its person starts it over, at the time of the restart. Under the
 * session's lock, as a turn arms one and a pass wakes one: a result read
 * after finds no open wait.
 */
export async function endWaitsOfRestart(
  tx: Database,
  { sessionId, now }: { sessionId: string; now: Date },
): Promise<void> {
  const which = waitOfSession(sessionId);
  // One armed again goes on after the last review dealt with, as a stop's does.
  await tx.execute(sql`
    UPDATE agent_waits SET note = ${noteAfterTurn}, baseline = ${reviewDealtWith}
    WHERE id IN (SELECT w.id FROM agent_waits w
      WHERE ${which} AND w.follows_reviews AND ${wokenTurnDone()})`);
  await endOpenWaits(tx, which, "restarted", now);
}

/**
 * Ends every open wait the session armed itself, as the work another agent
 * handed it ends while it is cut off: none wakes it for work that is over.
 * Under the session's lock, as `endWaitsOfRestart`.
 */
export const endWaitsOfHandedWork = async (tx: Database, sessionId: string) =>
  endOpenWaits(
    tx,
    sql`w.session_id = ${sessionId}::uuid`,
    "place_gone",
    await dbNow(tx),
  );

/**
 * Ends the waits armed in a thread that rest on a post Slack deleted: the
 * mention, or a post their arming turn read. In the mark's transaction,
 * before it takes any outbox or buffer row, as its follow-ups are dropped.
 */
export async function endWaitsOfSource(
  tx: Database,
  mark: { workspaceId: string; teamId: string; channelId: string; ts: string },
): Promise<void> {
  const resting = sql`w.workspace_id = ${mark.workspaceId}::uuid
    AND EXISTS (SELECT 1 FROM conversation_topics tp
      JOIN conversations c ON c.id = tp.conversation_id
      WHERE tp.id = w.topic_id AND c.team_id = ${mark.teamId}
        AND c.channel_id = ${mark.channelId})
    AND (w.source_ts = ${mark.ts} OR EXISTS (
      SELECT 1 FROM conversation_turns ct
      WHERE ct.id = w.armed_turn_id AND ct.sources IS NOT NULL
        AND ${conversationTurnHoldsPlace(mark)}))`;
  await endThoseGone(tx, resting);
}

/**
 * Ends an agent's waits armed in threads once its Slack app is closed: no
 * channel is left to wake in. Beside `dropFollowUpsOfAgent`, for its reasons.
 */
export async function endThreadWaitsOfAgent(
  tx: Database,
  agent: { workspaceId: string; agentId: string },
): Promise<void> {
  await endThoseGone(tx, sql`${waitOfAgent(agent)} AND w.topic_id IS NOT NULL`);
}

/** Ends every wait of an agent being deleted, in its sessions and in threads. */
export const endWaitsOfAgent = (
  tx: Database,
  agent: { workspaceId: string; agentId: string },
): Promise<void> => endThoseGone(tx, waitOfAgent(agent));

const waitOfAgent = (agent: { workspaceId: string; agentId: string }) =>
  sql`w.workspace_id = ${agent.workspaceId}::uuid
    AND w.agent_id = ${agent.agentId}::uuid`;

/**
 * Ends every wait a person asked for, as they are disabled; one a restart
 * ended is not armed again. Under the locks of the sessions they are in.
 */
export const endWaitsOfPerson = (
  tx: Database,
  person: { workspaceId: string; userId: string },
): Promise<void> =>
  endThoseGone(
    tx,
    sql`w.workspace_id = ${person.workspaceId}::uuid
      AND ${askedByPerson(sql`w.asked_by_kind`, sql`w.asked_by_id`, person)}`,
    "asker_gone",
  );

async function endThoseGone(
  tx: Database,
  which: SQL,
  reason: WaitEndReason = "place_gone",
): Promise<void> {
  await forgetKeptNotes(tx, which);
  await endOpenWaits(tx, which, reason, await dbNow(tx));
}
