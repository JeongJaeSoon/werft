import { ENDED_ADMISSION_STATES } from "@werft-ai/contracts";
import {
  type AgentEmergencyStopStore,
  type EmergencyStopAgentResult,
  IN_FLIGHT_STATUSES,
  REQUEST_CANCELLED_BY_AGENT_STOP,
  type ReenableAgentResult,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { callerHoldsRight } from "../access-control/index.ts";
import { transactionWithBindingRetry, UUID } from "../control-shared.ts";
import { stopAgentConversationTurns } from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { cancelWaitingRequests } from "../sessions/index.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import { cancelAgentPosts, stopAgentSessions } from "../surface/index.ts";
import { holdWaitsOfStop } from "../waits/index.ts";

type StopInput = Parameters<AgentEmergencyStopStore["stop"]>[0];

type AgentRow = {
  status: string;
  stoppedAt: string | null;
  stoppedBy: string | null;
  reason: string | null;
};

// The agent's row as a stop reads it, never another workspace's or a
// deleted one's.
async function readAgent(
  tx: Database,
  input: StopInput,
  lock: "KEY SHARE" | "NO KEY UPDATE",
): Promise<AgentRow | null> {
  const [row] = rowsOf<AgentRow>(
    await tx.execute(sql`
      SELECT status,
        to_char(emergency_stopped_at AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "stoppedAt",
        emergency_stopped_by::text AS "stoppedBy",
        emergency_stop_reason AS reason
      FROM agents
      WHERE id = ${input.agentId}::uuid
        AND workspace_id = ${input.workspaceId}::uuid
        AND deleted_at IS NULL
      FOR ${sql.raw(lock)}`),
  );
  return row ?? null;
}

async function preview(
  db: Database,
  input: { workspaceId: string; agentId: string },
): Promise<{ openSessions: number; runningTurns: number } | null> {
  if (!UUID.test(input.agentId)) return null;
  const open = sql`s.workspace_id = a.workspace_id
    AND s.admission_state NOT IN (${sqlLiterals(ENDED_ADMISSION_STATES)})
    AND s.agent_release_id IN (
      SELECT r.id FROM agent_releases r WHERE r.agent_id = a.id)`;
  const [row] = rowsOf<{ openSessions: number; runningTurns: number }>(
    await db.execute(sql`
      SELECT
        (SELECT count(*)::int FROM sessions s WHERE ${open}) AS "openSessions",
        (SELECT count(*)::int FROM turns t JOIN sessions s ON s.id = t.session_id
          WHERE t.status IN (${sqlLiterals(IN_FLIGHT_STATUSES)}) AND ${open})
        + (SELECT count(*)::int FROM conversation_turns ct
          WHERE ct.agent_id = a.id AND ct.workspace_id = a.workspace_id
            AND ct.state = 'running') AS "runningTurns"
      FROM agents a
      WHERE a.id = ${input.agentId}::uuid
        AND a.workspace_id = ${input.workspaceId}::uuid
        AND a.deleted_at IS NULL AND a.status <> 'archived'`),
  );
  return row ?? null;
}

/**
 * The stop, in one transaction. Its sessions first, each under its own lock
 * before the agent's row is written: an input's acceptance holds its session
 * and then reads the agent, so the agent's row is not held while they are
 * taken. The row's write then waits for a session start that read the agent
 * active, and the sessions that start made are stopped after it; a start
 * after it reads the agent paused. Its conversation turns after the row, as
 * a turn's start reads the agent before the queue, and its open waits held
 * with them.
 */
async function stop(
  db: Database,
  input: StopInput,
): Promise<EmergencyStopAgentResult> {
  if (!UUID.test(input.agentId)) return { outcome: "not_found" };
  const agentId = input.agentId.toLowerCase();
  const scoped = { ...input, agentId };
  return transactionWithBindingRetry(db, async (tx, attempt) => {
    const right = await callerHoldsRight(
      tx,
      input.principal,
      input.workspaceId,
      agentId,
      "agent.emergency_stop",
    );
    if ("outcome" in right) return right;
    const agent = await readAgent(tx, scoped, "KEY SHARE");
    if (agent === null || agent.status === "archived") {
      return { outcome: "not_found" };
    }
    if (agent.stoppedAt !== null) return { outcome: "already_stopped" };
    const place = { workspaceId: input.workspaceId, agentId };
    const now = await dbNow(tx);
    const first = await stopAgentSessions(tx, place, {
      now,
      attempt,
      skip: [],
    });
    await tx.execute(sql`
      UPDATE agents SET status = 'paused',
        emergency_stopped_at = clock_timestamp(),
        emergency_stopped_by = ${right.userId}::uuid,
        emergency_stop_reason = ${input.reason},
        updated_at = clock_timestamp()
      WHERE id = ${agentId}::uuid`);
    const late = await stopAgentSessions(tx, place, {
      now,
      attempt,
      skip: first.ids,
    });
    // Under the sessions' locks the stop took: an answer takes its session
    // before the request.
    const requests = await cancelWaitingRequests(tx, {
      sessionIds: [...first.ids, ...late.ids],
      now,
      principal: input.principal,
      reason: REQUEST_CANCELLED_BY_AGENT_STOP,
    });
    const stopped = {
      sessions: first.sessions + late.sessions,
      turns:
        first.turns +
        late.turns +
        (await holdWaitsOfStop(
          tx,
          sql`w.workspace_id = ${input.workspaceId}::uuid
            AND w.agent_id = ${agentId}::uuid`,
          () => stopAgentConversationTurns(tx, place),
        )),
      posts: await cancelAgentPosts(tx, agentId),
    };
    const receiptId = await writeSucceededReceipt(tx, input.principal, {
      operation: "emergency_stop_agent",
      resource: { kind: "agent", id: agentId },
      workspaceId: input.workspaceId,
      result: {
        reason: input.reason,
        status_before: agent.status,
        stopped,
        cancelled_requests: requests,
      },
    });
    return { outcome: "stopped", receiptId, stopped };
  });
}

/**
 * Ends the stop: the agent is `active` again. What the stop paused stays
 * paused, its waits held, and what it cancelled stays cancelled.
 */
async function reenable(
  db: Database,
  input: StopInput,
): Promise<ReenableAgentResult> {
  if (!UUID.test(input.agentId)) return { outcome: "not_found" };
  const agentId = input.agentId.toLowerCase();
  return db.transaction(async (tx) => {
    const right = await callerHoldsRight(
      tx,
      input.principal,
      input.workspaceId,
      agentId,
      "agent.emergency_stop",
    );
    if ("outcome" in right) return right;
    const agent = await readAgent(tx, { ...input, agentId }, "NO KEY UPDATE");
    if (agent === null || agent.status === "archived") {
      return { outcome: "not_found" };
    }
    if (agent.stoppedAt === null) {
      return { outcome: "reenabled", receiptId: null };
    }
    await tx.execute(sql`
      UPDATE agents SET status = 'active',
        emergency_stopped_at = NULL, emergency_stopped_by = NULL,
        emergency_stop_reason = NULL, updated_at = clock_timestamp()
      WHERE id = ${agentId}::uuid`);
    const receiptId = await writeSucceededReceipt(tx, input.principal, {
      operation: "reenable_agent",
      resource: { kind: "agent", id: agentId },
      workspaceId: input.workspaceId,
      result: {
        reason: input.reason,
        emergency_stop_ended: {
          stopped_at: agent.stoppedAt,
          stopped_by_user_id: agent.stoppedBy,
          reason: agent.reason,
        },
      },
    });
    return { outcome: "reenabled", receiptId };
  });
}

export function createPostgresAgentEmergencyStopStore(
  db: Database,
): AgentEmergencyStopStore {
  return {
    preview: (input) => preview(db, input),
    stop: (input) => stop(db, input),
    reenable: (input) => reenable(db, input),
  };
}

/** The agent stop that paused a session: who, when and why. */
export type SessionAgentStop = {
  readonly stopped_at: string;
  readonly stopped_by: {
    readonly user_id: string;
    readonly name: string;
  } | null;
  readonly reason: string;
};

/**
 * The stop of the session's agent that paused it, while the session is
 * still paused by a stop: the agent's own while it holds, else the one the
 * latest re-enable ended, which its receipt keeps. The stop paused it when
 * the session's last pause receipt is no older than the stop's receipt,
 * whose `created_at` is the start of the transaction that paused it. Not
 * bounded by the stop's time: the stop pauses a session that started as it
 * ran after writing that time. So a session the workspace's or a channel's
 * stop paused before, or one resumed and paused again, names no stop of
 * its agent, and one still pausing names its stop before it has a pause
 * time. Null otherwise.
 */
export async function sessionAgentStopOf(
  db: Database,
  sessionId: string,
): Promise<SessionAgentStop | null> {
  if (!UUID.test(sessionId)) return null;
  // A person's receipt is owned by the workspace (ownerScopeOf) and a
  // platform pause's by the session's owner; each reaches
  // receipts_owner_created_at_idx.
  const result = await db.execute(sql`
    WITH s AS (
      SELECT s.id, s.owner_id, s.workspace_id, s.created_at, ar.agent_id
      FROM sessions s JOIN agent_releases ar ON ar.id = s.agent_release_id
      WHERE s.id = ${sessionId}::uuid AND s.pause_reason = 'emergency_stopped'
    ), paused AS (
      SELECT r.created_at AS at
      FROM s JOIN receipts r ON r.owner_id = s.owner_id
        AND r.created_at >= s.created_at AND r.operation = 'pause'
        AND r.target_ref->>'session_id' = s.id::text
      ORDER BY r.created_at DESC LIMIT 1
    ), held AS (
      SELECT a.emergency_stopped_at AS at, a.emergency_stopped_by AS by, a.emergency_stop_reason AS reason
      FROM s JOIN agents a ON a.id = s.agent_id
      WHERE a.emergency_stopped_at IS NOT NULL
    ), ended AS (
      SELECT (r.result->'emergency_stop_ended'->>'stopped_at')::timestamptz AS at,
        (r.result->'emergency_stop_ended'->>'stopped_by_user_id')::uuid AS by,
        r.result->'emergency_stop_ended'->>'reason' AS reason
      FROM s JOIN paused ON true JOIN receipts r ON r.owner_id = s.workspace_id::text
        AND r.created_at >= paused.at
        AND r.operation = 'reenable_agent' AND r.status = 'succeeded'
        AND r.target_ref->'resource'->>'id' = s.agent_id::text
      WHERE NOT EXISTS (SELECT 1 FROM held)
      ORDER BY r.created_at DESC LIMIT 1
    )
    SELECT stop.at, stop.by::text AS by, stop.reason, u.display_name AS name
    FROM (SELECT * FROM held UNION ALL SELECT * FROM ended) stop
    CROSS JOIN s CROSS JOIN paused
    LEFT JOIN users u ON u.id = stop.by
    WHERE stop.reason IS NOT NULL
      AND paused.at >= (
        SELECT e.created_at FROM receipts e
        WHERE e.owner_id = s.workspace_id::text AND e.created_at <= stop.at
          AND e.operation = 'emergency_stop_agent'
          AND e.target_ref->'resource'->>'id' = s.agent_id::text
        ORDER BY e.created_at DESC LIMIT 1)
    LIMIT 1`);
  const row = rowsOf<{
    at: Date | string;
    by: string | null;
    reason: string;
    name: string | null;
  }>(result)[0];
  if (!row) return null;
  return {
    stopped_at: new Date(row.at).toISOString(),
    stopped_by:
      row.by === null || row.name === null
        ? null
        : { user_id: row.by, name: row.name },
    reason: row.reason,
  };
}
