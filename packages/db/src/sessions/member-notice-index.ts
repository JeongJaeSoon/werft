import { sql } from "drizzle-orm";
import { type ExtraConfigColumn, index } from "drizzle-orm/pg-core";
import { MEMBER_NOTICE_RECEIPT_OPERATIONS } from "../schema-shared.ts";
import { sqlLiterals } from "../sql-literals.ts";

/** Every `slack` pass looks for the few receipts a person is told of. */
export const memberNoticeIndex = (
  receipts: Record<"ownerId" | "createdAt" | "operation", ExtraConfigColumn>,
) =>
  index("receipts_member_notice_idx")
    .on(receipts.ownerId, receipts.createdAt)
    .where(
      sql`${receipts.operation} IN (${sqlLiterals(MEMBER_NOTICE_RECEIPT_OPERATIONS)})`,
    );
