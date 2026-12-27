import {
  type EmergencyStopWorkspaceResult,
  REQUEST_CANCELLED_BY_WORKSPACE_STOP,
  type ReenableWorkspaceResult,
  type WorkspaceEmergencyStopStore,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  lockManager,
  setWorkspaceStopped,
  workspaceStopped,
} from "../access-control/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { cancelWaitingRequests } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import {
  cancelWorkspacePosts,
  endWorkspaceStopPosts,
  stopWorkspaceSessions,
  stopWorkspaceTurns,
} from "../surface/index.ts";

type StopInput = Parameters<WorkspaceEmergencyStopStore["stop"]>[0];

const STOP = "emergency_stop_workspace";

// Whether the workspace is stopped, its row held for the write that follows:
// a stop and a turn-on, or two stops, wait for each other and the later
// reads what the earlier committed. Not KEY SHARE, which neither waits on.
async function readStopped(
  tx: Database,
  workspaceId: string,
): Promise<boolean | null> {
  const [row] = rowsOf<{ stopped: boolean }>(
    await tx.execute(sql`
      SELECT ${workspaceStopped(sql`w.settings`)} AS stopped
      FROM workspaces w
      WHERE w.id = ${workspaceId}::uuid
      FOR NO KEY UPDATE`),
  );
  return row?.stopped ?? null;
}

/**
 * The stop, in one transaction. The workspace's row first, held as a
 * turn-on holds it: the read waits for a session start that holds the row
 * shared, so that start's session is among those stopped, and a start after
 * it reads the stop. Then the workspace's sessions, each under its own lock
 * (an input's acceptance reads the workspace with no lock), the row's write,
 * and a second pass for a session that joined the workspace meanwhile. Its
 * conversation turns after the row, as a turn's start reads the workspace
 * before the queue, and its open waits held with them.
 */
async function stop(
  db: Database,
  input: StopInput,
): Promise<EmergencyStopWorkspaceResult> {
  const { workspaceId } = input;
  return transactionWithBindingRetry(db, async (tx, attempt) => {
    if (
      !(await lockManager(
        tx,
        workspaceId,
        input.actorUserId,
        "workspace.emergency_stop",
      ))
    ) {
      return { outcome: "not_found" };
    }
    const before = await readStopped(tx, workspaceId);
    if (before === null) return { outcome: "not_found" };
    if (before) return { outcome: "already_stopped" };
    const now = await dbNow(tx);
    const first = await stopWorkspaceSessions(tx, workspaceId, {
      now,
      attempt,
      skip: [],
    });
    await setWorkspaceStopped(tx, workspaceId, true);
    const late = await stopWorkspaceSessions(tx, workspaceId, {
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
      reason: REQUEST_CANCELLED_BY_WORKSPACE_STOP,
    });
    // As an agent's stop holds its agent: what a judgment is written under and
    // an unasked turn starts under ends before the answers are given up, or
    // begins after the stop.
    await tx.execute(sql`
      SELECT 1 FROM agents WHERE workspace_id = ${workspaceId}::uuid
      ORDER BY id FOR NO KEY UPDATE`);
    const stopped = {
      sessions: first.sessions + late.sessions,
      turns:
        first.turns + late.turns + (await stopWorkspaceTurns(tx, workspaceId)),
      posts: await cancelWorkspacePosts(tx, workspaceId),
    };
    const receiptId = await writeSucceededReceipt(tx, input.principal, {
      operation: STOP,
      resource: { kind: "workspace", id: workspaceId },
      workspaceId,
      result: { reason: input.reason, stopped, cancelled_requests: requests },
    });
    return { outcome: "stopped", receiptId, stopped };
  });
}

/**
 * Ends the stop: the workspace starts sessions and turns again. What the
 * stop paused stays paused, the waits it held stay held, and what it
 * cancelled stays cancelled. No post written while it held goes out late.
 */
async function reenable(
  db: Database,
  input: StopInput,
): Promise<ReenableWorkspaceResult> {
  const { workspaceId } = input;
  return db.transaction(async (tx) => {
    if (
      !(await lockManager(
        tx,
        workspaceId,
        input.actorUserId,
        "workspace.emergency_stop",
      ))
    ) {
      return { outcome: "not_found" };
    }
    const stopped = await readStopped(tx, workspaceId);
    if (stopped === null) return { outcome: "not_found" };
    if (!stopped) return { outcome: "reenabled", receiptId: null };
    // The stop it ends, by its receipt: who stopped it, when and why.
    const [ended] = rowsOf<{ id: string }>(
      await tx.execute(sql`
        SELECT r.id::text AS id FROM receipts r
        WHERE r.owner_id = ${workspaceId} AND r.operation = ${STOP}
          AND r.status = 'succeeded'
        ORDER BY r.created_at DESC, r.id
        LIMIT 1`),
    );
    await setWorkspaceStopped(tx, workspaceId, false);
    await endWorkspaceStopPosts(tx, workspaceId);
    const receiptId = await writeSucceededReceipt(tx, input.principal, {
      operation: "reenable_workspace",
      resource: { kind: "workspace", id: workspaceId },
      workspaceId,
      result: {
        reason: input.reason,
        emergency_stop_receipt_id: ended?.id ?? null,
      },
    });
    return { outcome: "reenabled", receiptId };
  });
}

export function createPostgresWorkspaceEmergencyStopStore(
  db: Database,
): WorkspaceEmergencyStopStore {
  return {
    stop: (input) => stop(db, input),
    reenable: (input) => reenable(db, input),
  };
}
