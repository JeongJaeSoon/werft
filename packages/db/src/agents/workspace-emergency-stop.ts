import {
  type EmergencyStopWorkspaceResult,
  REQUEST_CANCELLED_BY_WORKSPACE_STOP,
  type ReenableWorkspaceResult,
  type WorkspaceEmergencyStopStore,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { lockManager, workspaceStopped } from "../access-control/index.ts";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { stopWorkspaceConversationTurns } from "../conversations/index.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { cancelWaitingRequests } from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { writeSucceededReceipt } from "../succeeded-receipt.ts";
import {
  cancelWorkspacePosts,
  stopWorkspaceSessions,
} from "../surface/index.ts";

type StopInput = Parameters<WorkspaceEmergencyStopStore["stop"]>[0];

const STOP = "emergency_stop_workspace";

// Whether the workspace is stopped, its row held: shared for the stop, which
// takes its sessions before it writes the row, and for the write of a turn-on.
async function readStopped(
  tx: Database,
  workspaceId: string,
  lock: "KEY SHARE" | "NO KEY UPDATE",
): Promise<boolean | null> {
  const [row] = rowsOf<{ stopped: boolean }>(
    await tx.execute(sql`
      SELECT ${workspaceStopped(sql`w.settings`)} AS stopped
      FROM workspaces w
      WHERE w.id = ${workspaceId}::uuid
      FOR ${sql.raw(lock)}`),
  );
  return row?.stopped ?? null;
}

const setStopped = (tx: Database, workspaceId: string, stopped: boolean) =>
  tx.execute(sql`
    UPDATE workspaces
    SET settings = jsonb_set(settings, '{kill_switch}', to_jsonb(${stopped}::boolean))
    WHERE id = ${workspaceId}::uuid`);

/**
 * The stop, in one transaction, in the order an agent's stop takes: the
 * workspace's sessions first, each under its own lock before the
 * workspace's row is written, as an input's acceptance holds its session
 * and then reads the workspace. The row's write then waits for a session
 * start that read the workspace on, and the sessions that start made are
 * stopped after it; a start after it reads the stop. Its conversation turns
 * after the row, as a turn's start reads the workspace before the queue.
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
        input.managerRoles,
      ))
    ) {
      return { outcome: "not_found" };
    }
    const before = await readStopped(tx, workspaceId, "KEY SHARE");
    if (before === null) return { outcome: "not_found" };
    if (before) return { outcome: "already_stopped" };
    const now = await dbNow(tx);
    const first = await stopWorkspaceSessions(tx, workspaceId, {
      now,
      attempt,
      skip: [],
    });
    await setStopped(tx, workspaceId, true);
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
    const stopped = {
      sessions: first.sessions + late.sessions,
      turns:
        first.turns +
        late.turns +
        (await stopWorkspaceConversationTurns(tx, workspaceId)),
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
 * stop paused stays paused, and what it cancelled stays cancelled.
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
        input.managerRoles,
      ))
    ) {
      return { outcome: "not_found" };
    }
    const stopped = await readStopped(tx, workspaceId, "NO KEY UPDATE");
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
    await setStopped(tx, workspaceId, false);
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
