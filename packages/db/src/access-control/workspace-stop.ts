import { randomUUID } from "node:crypto";
import {
  type ReceiptActor,
  type ReceiptOperation,
  WORKSPACE_STOPPED_MESSAGE,
  WORKSPACE_STOPPED_REASON,
} from "@werft-ai/contracts";
import { and, eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { idempotencyKeys } from "../schema.ts";
import {
  insertAcceptance,
  insertPrincipalReceipt,
  systemReceipt,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";

export const setWorkspaceStopped = (
  tx: Database,
  workspaceId: string,
  stopped: boolean,
) =>
  tx.execute(sql`
    UPDATE workspaces
    SET settings = jsonb_set(settings, '{kill_switch}', to_jsonb(${stopped}::boolean))
    WHERE id = ${workspaceId}::uuid`);

/**
 * Whether the workspace whose `settings` these are is emergency-stopped.
 * Every refusal the stop makes reads it here: a new session, a session's
 * input, a conversation turn and the egress authorizer's answers. Anything
 * but a stored `true` is the default: on.
 */
export const workspaceStopped = (settings: SQL): SQL<boolean> =>
  sql<boolean>`coalesce(${settings} -> 'kill_switch' = 'true'::jsonb, false)`;

/**
 * The same of the workspace `workspaceId` names, for a statement that holds
 * only its id: false for a session of no workspace. With `agentId`, true as
 * well once that agent is deleted: a delete ends no conversation turn under
 * way, so what the turn asks for next is refused here, as after a stop.
 */
export const workspaceStoppedOf = (
  workspaceId: SQL,
  agentId?: SQL,
): SQL<boolean> => {
  const stopped = sql<boolean>`EXISTS (
    SELECT 1 FROM workspaces kw
    WHERE kw.id = ${workspaceId} AND ${workspaceStopped(sql`kw.settings`)})`;
  if (agentId === undefined) return stopped;
  return sql<boolean>`(${stopped} OR EXISTS (
    SELECT 1 FROM agents ka
    WHERE ka.id = ${agentId} AND ka.deleted_at IS NOT NULL))`;
};

/**
 * Whether the workspace is emergency-stopped now. With `share`, its row is
 * held shared to the end of the transaction: the stop writes the row, so it
 * waits for what started under the share and stops that, and what starts
 * after it reads the stop here.
 */
export async function workspaceStopHolds(
  tx: Database,
  workspaceId: string | null | undefined,
  lock?: "share",
): Promise<boolean> {
  if (workspaceId == null) return false;
  const [row] = rowsOf<{ stopped: boolean }>(
    await tx.execute(sql`
      SELECT ${workspaceStopped(sql`w.settings`)} AS stopped
      FROM workspaces w
      WHERE w.id = ${workspaceId}::uuid
      ${lock === "share" ? sql`FOR SHARE` : sql``}`),
  );
  return row?.stopped === true;
}

/**
 * The same of the agent's workspace, its row held shared. Whoever holds both
 * rows takes the workspace's first, the agent's after it: a session's start
 * and the workspace's emergency stop take them so, and one that held the
 * agent while it waited here would close a cycle with that stop.
 */
export async function agentWorkspaceStopHolds(
  tx: Database,
  agentId: string,
): Promise<boolean> {
  const [row] = rowsOf<{ stopped: boolean }>(
    await tx.execute(sql`
      SELECT ${workspaceStopped(sql`w.settings`)} AS stopped
      FROM workspaces w
      WHERE w.id = (
        SELECT a.workspace_id FROM agents a WHERE a.id = ${agentId}::uuid)
      FOR SHARE`),
  );
  return row?.stopped === true;
}

/**
 * The failed receipt of an act the workspace's emergency stop refused: on
 * the workspace for a session that never started, on the session for an act
 * on it. Answers the receipt's id.
 */
export async function recordWorkspaceStopRefusal(
  tx: Database,
  input: {
    ownerId: string;
    actor: ReceiptActor | null;
    requestId: string | null;
    operation: ReceiptOperation;
    target: { workspaceId: string } | { sessionId: string };
    code: "AGENT_NOT_RUNNABLE" | "FORBIDDEN";
  },
): Promise<string> {
  const receiptId = randomUUID();
  await insertPrincipalReceipt(tx, input, {
    id: receiptId,
    ownerId: input.ownerId,
    actor: input.actor,
    operation: input.operation,
    targetRef:
      "workspaceId" in input.target
        ? {
            resource: { kind: "workspace", id: input.target.workspaceId },
            workspace_id: input.target.workspaceId,
          }
        : {
            session_id: input.target.sessionId,
            turn_id: null,
            request_id: null,
          },
    status: "failed",
    result: { reason_code: WORKSPACE_STOPPED_REASON },
    error: { code: input.code, message: WORKSPACE_STOPPED_MESSAGE },
  });
  return receiptId;
}

const REFUSE_EGRESS = "refuse_egress";

/**
 * The `refuse_egress` receipt of an attempt whose call out the egress
 * authorizer refused for its workspace's emergency stop: written for the
 * attempt's first refused call and never again, however often its engine
 * asks, by an idempotency key of the attempt.
 */
export async function recordEgressStopRefusal(
  db: Database,
  refused: {
    ownerId: string;
    sessionId: string;
    attemptId: string;
    /** The route the first refused call came on. */
    purpose: string;
  },
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(
      ${`${REFUSE_EGRESS}:${refused.attemptId}`}, 0))`);
    const [seen] = await tx
      .select({ key: idempotencyKeys.key })
      .from(idempotencyKeys)
      .where(
        and(
          eq(idempotencyKeys.principal, refused.ownerId),
          eq(idempotencyKeys.operation, REFUSE_EGRESS),
          eq(idempotencyKeys.resource, refused.sessionId),
          eq(idempotencyKeys.key, refused.attemptId),
        ),
      )
      .limit(1);
    if (seen !== undefined) return;
    await insertAcceptance(
      tx,
      systemReceipt({
        id: randomUUID(),
        ownerId: refused.ownerId,
        actor: null,
        requestId: null,
        operation: REFUSE_EGRESS,
        targetRef: {
          session_id: refused.sessionId,
          turn_id: null,
          request_id: null,
        },
        status: "failed",
        result: {
          reason_code: WORKSPACE_STOPPED_REASON,
          attempt_id: refused.attemptId,
          purpose: refused.purpose,
        },
        error: { code: "FORBIDDEN", message: WORKSPACE_STOPPED_MESSAGE },
      }),
      {
        principal: refused.ownerId,
        operation: REFUSE_EGRESS,
        resource: refused.sessionId,
        key: refused.attemptId,
        payloadHash: "",
      },
    );
  });
}
