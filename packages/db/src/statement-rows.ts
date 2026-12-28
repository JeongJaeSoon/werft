import { sql } from "drizzle-orm";
import type { Database } from "./queries.ts";

export function rowsOf<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (
    result !== null &&
    typeof result === "object" &&
    Array.isArray((result as { rows?: unknown }).rows)
  ) {
    return (result as { rows: T[] }).rows;
  }
  throw new Error("Database statement returned no rows");
}

/**
 * Runs `work` with JIT off for its own transaction. PostgreSQL compiles a plan
 * it expects to be costly, and the per-row visibility subqueries always look
 * costly to it: summing the cost of 50,000 sessions took 4.87 s, 4.78 of them
 * compiling. With a few dozen Slack posts waiting, compiling alone outlasted
 * the statement timeout of the UPDATE that closes some of them.
 *
 * Set in the transaction and not as the connection opens: a pooler may refuse
 * a startup option it does not know, or drop it and leave JIT on.
 */
export async function withoutJit<T>(
  db: Database,
  work: (tx: Database) => PromiseLike<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL jit = off`);
    return work(tx);
  });
}
