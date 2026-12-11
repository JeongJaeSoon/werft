import type { ReceiptActor } from "@werft-ai/contracts";
import { IN_FLIGHT_STATUSES } from "@werft-ai/platform";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Database } from "./queries.ts";
import { agents, idempotencyKeys, receipts } from "./schema.ts";

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string) => UUID.test(value);

const LIKE_SPECIAL = /[\\%_]/g;

/** A (I)LIKE pattern matching `text` anywhere, its wildcards taken literally. */
export function containsPattern(text: string): string {
  return `%${text.replace(LIKE_SPECIAL, "\\$&")}%`;
}

const TURN_ID = /^[1-9]\d{0,9}$/;
// turns.sequence is a PostgreSQL integer; a larger id cannot exist and must
// not reach the query, where it would fail with 22003 instead of not-found.
export const SEQUENCE_MAX = 2_147_483_647;

/**
 * A public turn id as a sequence, by the same canonical rule as the turn
 * reader: "1e0" or " 1" must not settle turn 1, and "abc" or an out-of-range
 * number must not reach the query as a 500.
 */
export function parseTurnSequence(turnId: string): number | null {
  if (!TURN_ID.test(turnId)) return null;
  const sequence = Number(turnId);
  return sequence <= SEQUENCE_MAX ? sequence : null;
}

// An open turn is one in flight.
export const OPEN_TURN_STATUSES: string[] = IN_FLIGHT_STATUSES;

// Receipts written for the inputs a decision or a cancellation settles.
export const INPUT_RECEIPT_OPERATIONS = ["create_session", "append_message"];

export type IdempotencyScope = {
  principal: string;
  operation: string;
  resource: string;
  key: string;
  actor: ReceiptActor | null;
  requestId: string | null;
};

/**
 * Whether the workspace has the agent, holding its row FOR KEY SHARE so it
 * cannot be removed under a write that refers to it.
 */
export async function agentExists(
  tx: Database,
  workspaceId: string,
  agentId: string,
): Promise<boolean> {
  const [agent] = await tx
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.workspaceId, workspaceId)))
    .limit(1)
    .for("key share");
  return agent !== undefined;
}

// An advisory lock serializes same-key races; SELECT FOR UPDATE cannot lock a
// row that does not exist yet. Always taken before any row lock so every
// transaction acquires locks in the same order.
export async function lockIdempotencyScope(
  tx: Database,
  scope: IdempotencyScope,
) {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${JSON.stringify([scope.principal, scope.operation, scope.resource, scope.key])}))`,
  );
}

export async function findIdempotent(tx: Database, scope: IdempotencyScope) {
  const [existing] = await tx
    .select({
      payloadHash: idempotencyKeys.payloadHash,
      receiptId: receipts.id,
      result: receipts.result,
      status: receipts.status,
    })
    .from(idempotencyKeys)
    .innerJoin(receipts, eq(receipts.id, idempotencyKeys.receiptId))
    .where(
      and(
        eq(idempotencyKeys.principal, scope.principal),
        eq(idempotencyKeys.operation, scope.operation),
        eq(idempotencyKeys.resource, scope.resource),
        eq(idempotencyKeys.key, scope.key),
      ),
    )
    .limit(1);
  return existing;
}

// A replay reports the receipt's current status, since the row is the only
// record of it.
export function controlReplay(
  existing: Awaited<ReturnType<typeof findIdempotent>>,
  payloadHash: string,
) {
  if (!existing) return undefined;
  if (existing.payloadHash !== payloadHash) {
    return { outcome: "conflict" as const };
  }
  return {
    outcome: "replayed" as const,
    response: {
      receipt_id: existing.receiptId,
      receipt_status: existing.status,
    },
  };
}

export class BindingMoved extends Error {
  constructor(sessionId: string, attempt: number) {
    super(
      `Session ${sessionId} changed its execution while control attempt ${attempt} waited for the launch lock`,
    );
  }
}

// drizzle wraps the driver's error, so the code may sit on its cause.
export function findPgError(
  error: unknown,
  code: string,
): { constraint?: unknown; detail?: unknown } | undefined {
  for (let e = error; typeof e === "object" && e !== null; ) {
    const found = e as {
      code?: unknown;
      constraint?: unknown;
      detail?: unknown;
    };
    if (found.code === code) return found;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

function isDeadlock(error: unknown): boolean {
  return findPgError(error, "40P01") !== undefined;
}

/**
 * Runs `work` in a transaction, restarting it when the session's binding
 * moved under it (see lockSessionForControl) or PostgreSQL chose it as a
 * deadlock victim. A worker claim locks the dispatch signal before the
 * session, and the control paths that clear the signal hold the session
 * first; the victim's transaction is rolled back whole, so running it again
 * is safe. Three attempts is plenty: a binding moves once per launch, and
 * launches are seconds apart.
 */
export async function transactionWithBindingRetry<T>(
  db: Database,
  work: (tx: Database, attempt: number) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await db.transaction((tx) => work(tx, attempt));
    } catch (error) {
      const retryable = error instanceof BindingMoved || isDeadlock(error);
      if (!retryable || attempt >= 3) throw error;
    }
  }
}

/**
 * Reports accepted receipts matching `overdue` as unknown, at most `limit`
 * of them: a backlog is worked off over several passes rather than
 * in one statement that can outlast the pass. The batch is read and locked
 * first, in its own statement, because a `LIMIT … FOR UPDATE` subquery inside
 * the UPDATE may be rescanned and flip more than `limit`. The oldest go first
 * so a receipt cannot wait behind a backlog that keeps growing. A
 * row another transaction holds is left to the next pass, not waited on.
 */
export async function expireOverdueReceipts(
  db: Database,
  input: {
    overdue: SQL | undefined;
    message: string;
    now: Date;
    dryRun?: boolean;
    limit?: number;
    onExpired?: (
      receipts: readonly {
        createdAt: Date;
        id: string;
        operation: string;
        targetRef: unknown;
      }[],
    ) => void | Promise<void>;
  },
): Promise<number> {
  const candidates = (from: Database) => {
    const query = from
      .select({
        createdAt: receipts.createdAt,
        id: receipts.id,
        operation: receipts.operation,
        targetRef: receipts.targetRef,
      })
      .from(receipts)
      .where(and(eq(receipts.status, "accepted"), input.overdue))
      .$dynamic();
    return input.limit === undefined
      ? query
      : query.orderBy(receipts.createdAt, receipts.id).limit(input.limit);
  };
  if (input.dryRun) return (await candidates(db)).length;
  const expired = await db.transaction(async (tx) => {
    const batch = await candidates(tx).for("update", { skipLocked: true });
    if (batch.length === 0) return batch;
    await tx
      .update(receipts)
      .set({
        status: "unknown",
        error: { code: "BACKEND_UNAVAILABLE", message: input.message },
        updatedAt: input.now,
      })
      .where(
        inArray(
          receipts.id,
          batch.map(({ id }) => id),
        ),
      );
    return batch;
  });
  await input.onExpired?.(expired);
  return expired.length;
}
