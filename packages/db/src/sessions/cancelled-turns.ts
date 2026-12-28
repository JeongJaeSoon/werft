import type { ErrorCode } from "@werft-ai/contracts/errors";
import { and, eq, inArray, sql } from "drizzle-orm";
import { INPUT_RECEIPT_OPERATIONS } from "../control-shared.ts";
import type { Database } from "../queries.ts";
import { queueMessages, receipts } from "../schema.ts";
import { wakeSlack } from "../slack-wake.ts";

/**
 * What goes with queued turns written as cancelled in this transaction: their
 * queue rows, and the receipts whoever submitted them reads it from.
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
  await tx.delete(queueMessages).where(
    inArray(
      queueMessages.turnId,
      input.cancelled.map((turn) => turn.id),
    ),
  );
  await failInputReceipts(tx, input);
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
