import type { SQL } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { withoutJit } from "../without-jit.ts";

/**
 * Runs one read with JIT off. On a long period compiling takes longer than the
 * read itself: 2.6 of the 2.7 seconds that 30 days of costliest sessions took
 * among 100,000.
 */
export async function executeWithoutJit<Row>(
  db: Database,
  query: SQL,
): Promise<Row[]> {
  return withoutJit(db, async (tx) => rowsOf<Row>(await tx.execute(query)));
}
