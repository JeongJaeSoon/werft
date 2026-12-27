import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "./schema.ts";

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

/**
 * Runs `read` with JIT off for its own transaction. PostgreSQL compiles a plan
 * it expects to be costly, and the per-row visibility subqueries always look
 * costly to it: summing the cost of 50,000 sessions took 4.87 s, 4.78 of them
 * compiling.
 *
 * Set in the transaction and not as the connection opens: a pooler may refuse
 * a startup option it does not know, or drop it and leave JIT on.
 */
export async function withoutJit<T>(
  db: Database,
  read: (tx: Database) => PromiseLike<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL jit = off`);
    return read(tx);
  });
}
