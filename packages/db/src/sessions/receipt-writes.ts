import type { PgInsertValue } from "drizzle-orm/pg-core";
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

// The kind lives in the type only: the values go to the insert as given.
export function requestReceipt(
  values: ReceiptValues & { requestId: ReceiptValues["requestId"] },
): RequestReceipt {
  return values as RequestReceipt;
}

export function unlinkedReceipt(
  values: Without<ReceiptValues, "requestId"> & { requestId?: null },
): UnlinkedReceipt {
  return values as UnlinkedReceipt;
}

export function systemReceipt(
  values: Without<ReceiptValues, "requestId" | "actor"> & {
    actor?: null;
    requestId?: null;
  },
): SystemReceipt {
  return values as SystemReceipt;
}

/** The insert of one receipt row, left open for onConflictDoNothing or returning. */
export function insertReceipt(tx: Database, receipt: AnyReceipt) {
  return tx.insert(receipts).values(receipt);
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
