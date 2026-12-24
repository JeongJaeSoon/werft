import { randomUUID } from "node:crypto";
import type {
  PushRoot,
  RearmBlock,
  SessionId,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  armWait,
  dropOpenEvent,
  isSessionWait,
  moveWait,
  recordOf,
  type SessionWait,
  type WaitNotices,
  type WaitRow,
} from "./wait-store.ts";

// The waits that starting a session over ended, and arming one again.

/**
 * Ends every open wait of the session as its person starts it over, with
 * what had come in for each, at the time of the restart. Under the session's
 * lock, as a turn arms one and a pass wakes one: a result read after finds
 * no open wait.
 */
export async function endWaitsOfRestart(
  tx: Database,
  { sessionId, now }: { sessionId: string; now: Date },
): Promise<void> {
  const open = rowsOf<{ id: WaitId; workspace_id: WorkspaceId }>(
    await tx.execute(sql`
      SELECT id, workspace_id FROM agent_waits
      WHERE session_id = ${sessionId}::uuid AND state <> 'ended'
      ORDER BY id
      FOR UPDATE`),
  );
  for (const { id, workspace_id: workspaceId } of open) {
    await moveWait(tx, workspaceId, id, {
      to: "ended",
      reason: "restarted",
      now,
    });
    await dropOpenEvent(tx, workspaceId, id, "target_ended", now);
  }
}

/**
 * What keeps wait `w`, ended by a restart, from being armed again. A merge
 * waited for that has happened wakes the agent at once; a pull request over
 * in any other way has nothing left to wait for.
 */
const waitBlock = sql<RearmBlock | null>`CASE
  WHEN EXISTS (SELECT 1 FROM agent_waits again
    WHERE again.rearmed_from = w.id) THEN 'rearmed'
  WHEN w.expires_at <= now() THEN 'past'
  WHEN EXISTS (SELECT 1 FROM session_outcomes o
    WHERE o.session_id = w.session_id AND o.type = 'github_pull_request'
      AND o.repository_id = w.repository_id
      AND o.external_id = w.pull_request_number::text
      AND (o.state = 'closed'
        OR (o.state = 'merged' AND w.target_kind <> 'pr_merged')))
    THEN 'pull_request_closed'
  WHEN EXISTS (SELECT 1 FROM agent_waits open
    WHERE open.session_id = w.session_id AND open.state <> 'ended'
      AND open.target_kind = w.target_kind
      AND open.repository_id = w.repository_id
      AND (open.pull_request_number = w.pull_request_number
        OR open.push_branch = w.push_branch)) THEN 'taken'
END`;

export type RestartedWait = {
  wait: SessionWait;
  repository: string;
  block: RearmBlock | null;
};

/** The session's waits its restarts ended. */
export async function restartedWaits(
  db: Database,
  sessionId: SessionId,
): Promise<RestartedWait[]> {
  const rows = rowsOf<
    WaitRow & { repository: string; block: RearmBlock | null }
  >(
    await db.execute(sql`
      SELECT w.*, coalesce(r.owner || '/' || r.name, w.repository_id) AS repository,
        ${waitBlock} AS block
      FROM agent_waits w
      LEFT JOIN catalog_repositories r ON r.id = w.repository_id
      WHERE w.session_id = ${sessionId}::uuid AND w.end_reason = 'restarted'
      ORDER BY w.created_at, w.id`),
  );
  return rows.flatMap(({ repository, block, ...row }) => {
    const wait = recordOf(row);
    return isSessionWait(wait) ? [{ wait, repository, block }] : [];
  });
}

/**
 * Arms a wait a restart ended again, for the person asking and as `askerRoot`
 * from then on: a new row with its baseline, end date and note, which leaves
 * the ended one. Read at once, so what happened meanwhile wakes the agent
 * now. Null when the session has none of that id. Under the session's lock.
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
        AND w.session_id = ${input.sessionId}::uuid
        AND w.end_reason = 'restarted'`),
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
    baseline: ended.baseline,
    note: ended.note,
    askedBy: { kind: "user", id: input.userId },
    expiresAt: ended.expiresAt,
    byWokenTurn: false,
    nextCheckAt: now,
    now,
    rearmed: { from: ended.id, askerRoot: input.askerRoot },
  });
  if (wait === null || !isSessionWait(wait)) {
    throw new Error(`wait ${ended.id} was not armed again`);
  }
  await tx.execute(sql`
    UPDATE agent_waits SET note = NULL WHERE id = ${ended.id}::uuid`);
  await tell(tx, wait, { is: "armed" }, now);
  return { id: wait.id };
}

/**
 * Deletes the notes of ended waits no one may use any more: the end date has
 * come, or the session closed. Answers how many.
 */
export async function forgetWaitNotes(db: Database): Promise<number> {
  return rowsOf(
    await db.execute(sql`
      UPDATE agent_waits w SET note = NULL
      WHERE w.state = 'ended' AND w.note IS NOT NULL
        AND (w.expires_at <= now() OR EXISTS (
          SELECT 1 FROM sessions s WHERE s.id = w.session_id
            AND s.admission_state IN ('closing', 'closed')))
      RETURNING w.id`),
  ).length;
}
