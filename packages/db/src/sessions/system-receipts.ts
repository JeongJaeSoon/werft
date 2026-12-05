import { randomUUID } from "node:crypto";
import type { ReceiptOperation } from "@werft-ai/contracts";
import type { Database } from "../queries.ts";
import type { receipts } from "../schema.ts";
import { insertReceipt, systemReceipt } from "./receipt-writes.ts";

/**
 * A succeeded receipt no principal made (a pass the API runs at start),
 * written in the caller's transaction. Returns the receipt id.
 */
export async function writeSystemReceipt(
  tx: Database,
  input: {
    ownerId: string;
    operation: ReceiptOperation;
    targetRef: (typeof receipts.$inferInsert)["targetRef"];
    result: unknown;
  },
): Promise<string> {
  const id = randomUUID();
  await insertReceipt(
    tx,
    systemReceipt({
      id,
      ownerId: input.ownerId,
      actor: null,
      operation: input.operation,
      targetRef: input.targetRef,
      result: input.result,
      status: "succeeded",
      requestId: null,
    }),
  );
  return id;
}
