import {
  type ReceiptListItem,
  type ReceiptRead,
  type ReceiptSessionTarget,
  receiptListItemSchema,
  receiptReadSchema,
} from "@werft-ai/contracts";
import { receiptResultShown } from "../extensions/index.ts";
import type { receipts } from "../schema.ts";
import { receiptErrorShown } from "./start-failures.ts";

function receiptFields(row: typeof receipts.$inferSelect) {
  // A resource or user target (the interface-track routes, account recovery)
  // parses as stored, strict, rather than being forced into the session shape.
  const stored = (row.targetRef ?? {}) as Partial<ReceiptSessionTarget>;
  const target =
    "resource" in stored || "user_id" in stored
      ? stored
      : {
          session_id: stored.session_id,
          turn_id: stored.turn_id ?? null,
          request_id: stored.request_id ?? null,
        };
  return {
    id: row.id,
    operation: row.operation,
    target_ref: target,
    ...(row.actor === null ? {} : { actor: row.actor }),
    status: row.status,
    result: receiptResultShown(row) ?? null,
    error: receiptErrorShown(row) ?? null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

// The feed reader: its callers already filter by the operations this build
// knows, so a row of another is not one to show. Let it throw. An error code
// it does not know passes as stored.
export function receiptFromRow(
  row: typeof receipts.$inferSelect,
): ReceiptListItem {
  return receiptListItemSchema.parse(receiptFields(row));
}

// The single read passes an operation this build does not know, as a newer
// replica may have written it; the row stays visible under its stored name.
export function receiptReadFromRow(
  row: typeof receipts.$inferSelect,
): ReceiptRead {
  return receiptReadSchema.parse(receiptFields(row));
}
