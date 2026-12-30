import { randomUUID } from "node:crypto";
import {
  parseRequestId,
  type ReceiptOperation,
  type RequestId,
} from "@werft-ai/contracts";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { PgInsertValue } from "drizzle-orm/pg-core";
import type { IdempotencyScope } from "../control-shared.ts";
import { DB_NOW } from "../db-clock.ts";
import { receiptResultShown } from "../extensions/index.ts";
import type { Database } from "../queries.ts";
import { idempotencyKeys, receipts } from "../schema.ts";

/**
 * Every row of receipts and idempotency_keys is inserted here.
 * tests/receipt-writes.test.ts fails on an insert anywhere else.
 */

declare const receiptKind: unique symbol;

type ReceiptValues = PgInsertValue<typeof receipts>;
type Receipt<Kind extends string> = ReceiptValues & {
  readonly [receiptKind]: Kind;
};

/** A receipt that writes request_id, from its principal or acceptance scope. */
export type RequestReceipt = Receipt<"request">;
/** A receipt that names who acted but not the request they acted in. */
export type UnlinkedReceipt = Receipt<"unlinked">;
/** A receipt no person acted for: neither actor nor request_id is written. */
export type SystemReceipt = Receipt<"system">;
export type AnyReceipt = RequestReceipt | UnlinkedReceipt | SystemReceipt;

type IdempotencyKeyValues = PgInsertValue<typeof idempotencyKeys>;
type Without<T, K extends PropertyKey> = {
  [P in keyof T as P extends K ? never : P]: T[P];
};

// A request's receipt takes its id as given by the request, never a bare
// string or null; the other kinds say null so that leaving it out is no kind.
type RequestValues = Without<ReceiptValues, "requestId"> & {
  requestId: RequestId;
};
type UnlinkedValues = Without<ReceiptValues, "requestId"> & {
  requestId: null;
};
type SystemValues = Without<ReceiptValues, "requestId" | "actor"> & {
  actor?: null;
  requestId: null;
};
type PrincipalValues = Without<ReceiptValues, "requestId">;

/** The request id a principal carries; null when it acts outside a request. */
export function requestIdOf(
  principal: { requestId?: string | null } | null | undefined,
): RequestId | null {
  const requestId = principal?.requestId;
  return requestId == null ? null : parseRequestId(requestId);
}

// The kind lives in the type only: the values go to the insert as given.
export function requestReceipt(values: RequestValues): RequestReceipt {
  const row: ReceiptValues = values;
  return row as RequestReceipt;
}

export function unlinkedReceipt(values: UnlinkedValues): UnlinkedReceipt {
  return values as UnlinkedReceipt;
}

export function systemReceipt(values: SystemValues): SystemReceipt {
  return values as SystemReceipt;
}

/**
 * For a store handed a principal: a request receipt when the principal
 * carries its request's id, an unlinked one when it acts outside a request.
 */
export function principalReceipt(
  principal: { requestId?: string | null } | null | undefined,
  values: PrincipalValues,
): RequestReceipt | UnlinkedReceipt {
  const requestId = requestIdOf(principal);
  return requestId === null
    ? unlinkedReceipt({ ...values, requestId })
    : requestReceipt({ ...values, requestId });
}

/** Whether a receipt was written under an id its writer did not make up. */
export async function receiptExists(
  tx: Database,
  id: string,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: receipts.id })
    .from(receipts)
    .where(eq(receipts.id, id));
  return row !== undefined;
}

/**
 * The receipts written in the transaction that wrote another row, found by
 * the time the two share. A subquery, for a query over that row.
 */
export function receiptsWrittenWith(
  tx: Database,
  row: {
    /** A subquery of them. */
    ownerIds: SQL;
    createdAt: SQL;
    operation: ReceiptOperation;
    /** What the receipt's result holds, at least. */
    result: SQL;
  },
) {
  return tx
    .select({ id: receipts.id })
    .from(receipts)
    .where(
      and(
        inArray(receipts.ownerId, row.ownerIds),
        eq(receipts.createdAt, row.createdAt),
        eq(receipts.operation, row.operation),
        sql`${receipts.result} @> ${row.result}`,
      ),
    );
}

/**
 * The insert of one receipt row, left open for onConflictDoNothing or
 * returning. An address in its result is cut as readers are shown it.
 */
export function insertReceipt(tx: Database, receipt: AnyReceipt) {
  const result = receiptResultShown(receipt);
  return tx.insert(receipts).values({ ...receipt, result });
}

export function insertRequestReceipt(tx: Database, values: RequestValues) {
  return insertReceipt(tx, requestReceipt(values));
}

/** A request receipt under an id that `receiptExists` is asked about. */
export function insertRequestReceiptAs(
  tx: Database,
  id: string,
  values: Without<RequestValues, "id">,
) {
  return insertRequestReceipt(tx, { ...values, id });
}

export function insertUnlinkedReceipt(tx: Database, values: UnlinkedValues) {
  return insertReceipt(tx, unlinkedReceipt(values));
}

export function insertSystemReceipt(tx: Database, values: SystemValues) {
  return insertReceipt(tx, systemReceipt(values));
}

export function insertPrincipalReceipt(
  tx: Database,
  principal: { requestId?: string | null } | null | undefined,
  values: PrincipalValues,
) {
  return insertReceipt(tx, principalReceipt(principal, values));
}

/**
 * The receipt of what an agent did for the person who asked, where it works.
 * One whose Slack account nobody linked is no user of Werft: named in the
 * result, with no actor.
 */
export function insertAgentActReceipt(
  tx: Database,
  act: {
    operation: Extract<ReceiptOperation, "arm_wait" | "hand_off_work">;
    workspaceId: string;
    agentId: string;
    askedBy: { kind: "user" | "slack_user"; id: string };
    at:
      | { sessionId: string; turnSequence: number }
      | { conversationId: string };
    result: Record<string, unknown>;
  },
) {
  const { operation, workspaceId, agentId, askedBy, at } = act;
  const { kind, id } = askedBy;
  return insertUnlinkedReceipt(tx, {
    id: randomUUID(),
    ownerId: workspaceId,
    operation,
    targetRef:
      "sessionId" in at
        ? {
            session_id: at.sessionId,
            turn_id: String(at.turnSequence),
            request_id: null,
          }
        : {
            resource: { kind: "conversation", id: at.conversationId },
            workspace_id: workspaceId,
          },
    status: "succeeded",
    result: {
      agent_id: agentId,
      ...(kind === "slack_user" ? { slack_user_id: id } : {}),
      ...act.result,
    },
    actor:
      kind === "user"
        ? { principal: { kind, id }, actor_user_id: id, agent_id: null }
        : null,
    requestId: null,
  });
}

/**
 * System receipts, one per row `rows` selects as (id, owner_id, operation,
 * target_ref, status, result), with any RETURNING after the SELECT.
 */
export function insertSystemReceiptsFrom(tx: Database, rows: SQL) {
  return tx.execute(
    sql`INSERT INTO ${receipts} (id, owner_id, operation, target_ref, status, result) ${rows}`,
  );
}

/** Adds to a written receipt's result what its work came to afterwards. */
export async function mergeReceiptResult(
  tx: Database,
  receiptId: string,
  result: Record<string, unknown>,
): Promise<void> {
  await tx
    .update(receipts)
    .set({
      result: sql`${receipts.result} || ${JSON.stringify(result)}::jsonb`,
      updatedAt: DB_NOW,
    })
    .where(eq(receipts.id, receiptId));
}

/** The insert of one idempotency key row. */
export function insertIdempotencyKey(tx: Database, key: IdempotencyKeyValues) {
  return tx.insert(idempotencyKeys).values(key);
}

/**
 * The acceptance of a keyed request: its receipt, then the idempotency key
 * that names it, in the caller's transaction.
 */
export async function insertAcceptance(
  tx: Database,
  receipt: AnyReceipt,
  key: Without<IdempotencyKeyValues, "receiptId">,
): Promise<void> {
  await insertReceipt(tx, receipt);
  await insertIdempotencyKey(tx, { ...key, receiptId: receipt.id });
}

/** The acceptance of a session's input, by the turn it became. */
export async function recordInputAcceptance(
  tx: Database,
  scope: IdempotencyScope,
  payloadHash: string,
  receipt: {
    id: string;
    targetRef: { session_id: string; turn_id: string; request_id: null };
    result: unknown;
  },
): Promise<void> {
  const { principal, actor, operation, resource, key } = scope;
  await insertAcceptance(
    tx,
    principalReceipt(scope, {
      ...receipt,
      ownerId: principal,
      actor,
      operation,
    }),
    { principal, operation, resource, key, payloadHash },
  );
}

/** The error text of a receipt whose conversation was deleted. */
export const EMPTIED_BY_DELETION =
  "Emptied by the deletion of its conversation";

/**
 * Empties what a failure of the sessions says, for a deletion of their
 * conversation: a worker's words of its end, a receipt's error text, the
 * files a refused push names. The receipts are the audit log: each stays as
 * it is but for these two, and the text put there says why they are empty.
 */
export async function emptyFailuresOf(
  tx: Database,
  ownerId: string,
  sessionIds: readonly string[],
): Promise<void> {
  const ids = `{${sessionIds.join(",")}}`;
  await tx.execute(sql`
    UPDATE attempts SET end_reason = NULL WHERE session_id = ANY(${ids}::uuid[])`);
  await tx.execute(sql`
    UPDATE receipts SET
      error = CASE WHEN error ? 'message' THEN jsonb_set(error, '{message}',
        to_jsonb(${EMPTIED_BY_DELETION}::text)) ELSE error END,
      result = CASE WHEN result ? 'files'
        THEN jsonb_set(result, '{files}', '[]') ELSE result END
    WHERE owner_id = ${ownerId}
      AND target_ref ->> 'session_id' = ANY(${ids}::text[])
      AND (error ? 'message' OR result ? 'files')`);
}
