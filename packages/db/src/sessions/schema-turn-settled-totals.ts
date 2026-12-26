import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";

// Settled turns by status and duration rounded up to whole seconds (`upto`:
// -1 untimed, 3601 past an hour), kept by triggers on `turns` as they change.
export const turnSettledTotals = pgTable(
  "turn_settled_totals",
  {
    status: text().notNull(),
    upto: integer().notNull(),
    turns: bigint({ mode: "number" }).notNull(),
    seconds: numeric().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.status, table.upto] }),
    check(
      "turn_settled_totals_upto_check",
      sql`${table.upto} BETWEEN -1 AND 3601`,
    ),
  ],
);

// The failed ones of those by their error code, `none` for a turn without
// one, kept by the same triggers: the two add up to the same turns.
export const turnFailedTotals = pgTable("turn_failed_totals", {
  errorCode: text("error_code").primaryKey(),
  turns: bigint({ mode: "number" }).notNull(),
});
