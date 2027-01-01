import { sql } from "drizzle-orm";
import { type ExtraConfigColumn, index } from "drizzle-orm/pg-core";
import { MEMBER_NOTICE_RECEIPT_OPERATIONS } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";

/** The receipts of a few operations, for reads that look for nothing else. */
export const receiptOperationIndexes = (
  receipts: Record<"ownerId" | "createdAt" | "operation", ExtraConfigColumn>,
) => [
  // Every `slack` pass looks for the few receipts a person is told of.
  index("receipts_member_notice_idx")
    .on(receipts.ownerId, receipts.createdAt)
    .where(
      sql`${receipts.operation} IN (${sqlLiterals(MEMBER_NOTICE_RECEIPT_OPERATIONS)})`,
    ),
  index("receipts_reset_password_idx")
    .on(receipts.ownerId, receipts.createdAt)
    .where(sql`${receipts.operation} = 'reset_password'`),
  index("receipts_fetch_package_idx")
    .on(receipts.ownerId, receipts.createdAt)
    .where(sql`${receipts.operation} = 'fetch_package'`),
];
