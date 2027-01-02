import type { ErrorCode } from "@werft-ai/contracts/errors";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { INPUT_RECEIPT_OPERATIONS } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import {
  pendingRequests,
  permissionGrants,
  queueMessages,
  receipts,
  turnContinuations,
} from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";

/**
 * What goes with queued turns written as cancelled in this transaction: their
 * queue rows, the receipts whoever submitted them reads it from, and the
 * answers they were to go on with, which nothing uses any more.
 */
export async function settleCancelledTurns(
  tx: Database,
  input: {
    sessionId: string;
    cancelled: readonly { id: number; sequence: number }[];
    now: Date;
    error: { code: ErrorCode; message: string };
  },
): Promise<void> {
  if (input.cancelled.length === 0) return;
  // Their threads' status is the Slack role's to set back.
  await wakeSlack(tx, "turn_ended");
  const ids = input.cancelled.map((turn) => turn.id);
  await tx.delete(queueMessages).where(inArray(queueMessages.turnId, ids));
  await dropAnswersOf(tx, input.sessionId, ids, input.now);
  await failInputReceipts(tx, input);
}

/** Voids what the cancelled turns were to use of the parks they went on from. */
async function dropAnswersOf(
  tx: Database,
  sessionId: string,
  cancelled: number[],
  now: Date,
): Promise<void> {
  const carried = await tx
    .select({ parkedTurnId: turnContinuations.parkedTurnId })
    .from(turnContinuations)
    .where(inArray(turnContinuations.turnId, cancelled));
  if (carried.length === 0) return;
  await tx
    .delete(permissionGrants)
    .where(inArray(permissionGrants.turnId, cancelled));
  const dropped = await tx
    .update(pendingRequests)
    .set({
      resolvedAt: sql`coalesce(${pendingRequests.resolvedAt}, ${now})`,
      settledAt: now,
      settledOutcome: "cancelled",
    })
    .where(
      and(
        eq(pendingRequests.sessionId, sessionId),
        inArray(
          pendingRequests.turnId,
          carried.map((row) => row.parkedTurnId),
        ),
        isNull(pendingRequests.settledAt),
      ),
    )
    .returning({ receiptId: pendingRequests.answerReceiptId });
  const receiptIds = dropped.flatMap(({ receiptId }) => receiptId ?? []);
  if (receiptIds.length === 0) return;
  await tx
    .update(receipts)
    .set({
      status: "failed",
      error: {
        code: "REQUEST_STALE",
        message: "the turn its answer was to take on was stopped before it ran",
      },
      updatedAt: now,
    })
    .where(
      and(inArray(receipts.id, receiptIds), eq(receipts.status, "accepted")),
    );
}

/** Fails the receipts of those inputs still told as accepted. */
export async function failInputReceipts(
  tx: Database,
  input: {
    sessionId: string;
    cancelled: readonly { sequence: number }[];
    now: Date;
    error: { code: ErrorCode; message: string };
  },
): Promise<void> {
  await tx
    .update(receipts)
    // `result` stays the acceptance response (receiptSchema.result).
    .set({ status: "failed", error: input.error, updatedAt: input.now })
    .where(
      and(
        inArray(receipts.operation, INPUT_RECEIPT_OPERATIONS),
        eq(receipts.status, "accepted"),
        sql`${receipts.targetRef}->>'session_id' = ${input.sessionId}`,
        inArray(
          sql`${receipts.targetRef}->>'turn_id'`,
          input.cancelled.map((turn) => String(turn.sequence)),
        ),
      ),
    );
}
