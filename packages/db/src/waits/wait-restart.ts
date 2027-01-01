import { randomUUID } from "node:crypto";
import type {
  PushRoot,
  RearmBlock,
  SessionId,
  WaitId,
} from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { endedByRestartOf, threadWorkOver } from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  armWait,
  isSessionWait,
  isTopicWait,
  recordOf,
  repliesSince,
  type SessionWait,
  type TopicWait,
  type WaitNotices,
  type WaitRow,
} from "./wait-store.ts";

// The waits that starting a session over ended (wait-ends.ts), and arming
// one again.

/**
 * What keeps wait `w`, ended by a restart, from being armed again. A merge
 * waited for that has happened wakes the agent at once; a pull request over
 * in any other way has nothing left to wait for. One of a thread always has
 * a note, till the post it rests on is deleted.
 */
const waitBlock = sql<RearmBlock | null>`CASE
  WHEN EXISTS (SELECT 1 FROM agent_waits again
    WHERE again.rearmed_from = w.id) THEN 'rearmed'
  WHEN coalesce(w.due_at, w.expires_at) <= now() THEN 'past'
  -- An earlier version's, on a push that nothing sends any more.
  WHEN w.due_at IS NULL AND w.repository_id IS NOT NULL
    AND w.pull_request_number IS NULL THEN 'past'
  WHEN w.topic_id IS NOT NULL AND w.note IS NULL THEN 'note_deleted'
  WHEN EXISTS (SELECT 1 FROM session_outcomes o
    WHERE o.session_id = w.session_id AND o.type = 'github_pull_request'
      AND o.repository_id = w.repository_id
      AND o.external_id = w.pull_request_number::text
      AND (o.state = 'closed'
        OR (o.state = 'merged' AND w.target_kind <> 'pr_merged')))
    THEN 'pull_request_closed'
  WHEN EXISTS (SELECT 1 FROM agent_waits open
    WHERE coalesce(open.session_id, open.topic_id) = coalesce(w.session_id, w.topic_id)
      AND open.state <> 'ended'
      AND open.target_kind = w.target_kind
      AND (open.slack_thread_key = w.slack_thread_key
        OR (open.repository_id = w.repository_id
          AND open.pull_request_number = w.pull_request_number))) THEN 'taken'
END`;

/** Whether wait `w` is one a restart of the session ended. */
const endedByItsRestart = (sessionId: SessionId) => sql`(
  (w.session_id = ${sessionId}::uuid AND w.end_reason = 'restarted')
  OR ${endedByRestartOf("w", sessionId)})`;

export type RestartedWait = {
  wait: SessionWait | TopicWait;
  /** Null for a wait for a reply. */
  repository: string | null;
  block: RearmBlock | null;
};

/** The session's waits its restarts ended. */
export async function restartedWaits(
  db: Database,
  sessionId: SessionId,
): Promise<RestartedWait[]> {
  const rows = rowsOf<
    WaitRow & { repository: string | null; block: RearmBlock | null }
  >(
    await db.execute(sql`
      SELECT w.*, coalesce(r.owner || '/' || r.name, w.repository_id) AS repository,
        ${waitBlock} AS block
      FROM agent_waits w
      LEFT JOIN catalog_repositories r ON r.id = w.repository_id
      WHERE ${endedByItsRestart(sessionId)}
      ORDER BY w.created_at, w.id`),
  );
  return rows.flatMap(({ repository, block, ...row }) => {
    const wait = recordOf(row);
    return isSessionWait(wait) || isTopicWait(wait)
      ? [{ wait, repository, block }]
      : [];
  });
}

/**
 * Arms a wait a restart ended again, for the person asking and as `askerRoot`
 * from then on: a new row with its baseline, end date and note, which leaves
 * the ended one. Read at once, so what happened meanwhile wakes the agent
 * now; a reply is one posted from now on. Null when the session has none of
 * that id. Under the session's lock.
 */
export async function rearmWait(
  tx: Database,
  input: {
    sessionId: SessionId;
    id: WaitId;
    userId: string;
    askerRoot: PushRoot;
  },
  tell: WaitNotices,
): Promise<{ block: RearmBlock } | { id: WaitId } | null> {
  const [row] = rowsOf<WaitRow & { block: RearmBlock | null }>(
    await tx.execute(sql`
      SELECT w.*, ${waitBlock} AS block FROM agent_waits w
      WHERE w.id = ${input.id}::uuid
        AND ${endedByItsRestart(input.sessionId)}`),
  );
  if (row === undefined) return null;
  if (row.block !== null) return { block: row.block };
  const ended = recordOf(row);
  const now = await dbNow(tx);
  const wait = await armWait(tx, {
    id: randomUUID() as WaitId,
    workspaceId: ended.workspaceId,
    agentId: ended.agentId,
    place: ended.place,
    target: ended.target,
    baseline:
      ended.target.kind === "slack_reply" ? repliesSince(now) : ended.baseline,
    note: ended.note,
    followsReviews: ended.followsReviews,
    unasked: ended.unasked,
    askedBy: { kind: "user", id: input.userId },
    expiresAt: ended.expiresAt,
    byWokenTurn: false,
    nextCheckAt: now,
    now,
    rearmed: { from: ended.id, askerRoot: input.askerRoot },
  });
  if (wait === null || !(isSessionWait(wait) || isTopicWait(wait))) {
    throw new Error(`wait ${ended.id} was not armed again`);
  }
  await tx.execute(sql`
    UPDATE agent_waits SET note = NULL WHERE id = ${ended.id}::uuid`);
  await tell(tx, wait, { is: "armed" }, now);
  return { id: wait.id };
}

/**
 * Deletes the notes of ended waits no one may use any more: the end date has
 * come, or the session closed, or the thread's. Answers how many.
 */
export async function forgetWaitNotes(db: Database): Promise<number> {
  return rowsOf(
    await db.execute(sql`
      UPDATE agent_waits w SET note = NULL
      WHERE w.state = 'ended' AND w.note IS NOT NULL
        AND (w.expires_at <= now() OR EXISTS (
          SELECT 1 FROM sessions s WHERE s.id = w.session_id
            AND s.admission_state IN ('closing', 'closed'))
          OR ${threadWorkOver(sql`w.agent_id`, sql`w.topic_id`)})
      RETURNING w.id`),
  ).length;
}

/** Deletes the notes a restart left on the ended waits of the sessions. */
export async function forgetNotesOf(
  tx: Database,
  sessionIds: readonly string[],
): Promise<void> {
  await tx.execute(sql`
    UPDATE agent_waits SET note = NULL
    WHERE session_id = ANY(${`{${sessionIds.join(",")}}`}::uuid[])
      AND state = 'ended' AND note IS NOT NULL`);
}

/** Deletes the waits the turns `turns` names armed. */
export async function deleteWaitsArmedBy(
  tx: Database,
  turns: SQL,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM agent_waits WHERE armed_turn_id IN (${turns})`);
}
