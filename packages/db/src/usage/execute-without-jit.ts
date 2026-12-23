import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Runs one read with JIT off for its own transaction. PostgreSQL compiles a
 * plan it expects to be costly, and on a long period that took longer than
 * the read itself: 2.2 of the 2.3 seconds of 30 days of costliest sessions
 * among 100,000.
 */
export async function executeWithoutJit<Row>(
  db: Database,
  query: SQL,
): Promise<Row[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL jit = off`);
    return rowsOf<Row>(await tx.execute(query));
  });
}
