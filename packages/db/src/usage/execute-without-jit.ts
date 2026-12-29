import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";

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

/** Several reads with JIT off in one snapshot: the same rows and now(). */
export async function readSnapshot<T>(
  db: Database,
  read: (run: <Row>(query: SQL) => Promise<Row[]>, tx: Database) => Promise<T>,
): Promise<T> {
  return db.transaction(
    async (tx) => {
      await tx.execute(sql`SET LOCAL jit = off`);
      return await read(
        async <Row>(query: SQL) => rowsOf<Row>(await tx.execute(query)),
        tx,
      );
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}
