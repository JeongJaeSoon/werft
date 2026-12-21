import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * What the release that deletes user variables removes, for the upgrade check
 * to say before it: the variables still registered, and the sessions not
 * closed that hold a copied value. Counts only, never a name or a value. It
 * runs on the deployed schema, so one from before either existed has none.
 */
export async function countUserVariables(
  db: Database,
): Promise<{ registered: number; openSessionsWithValues: number }> {
  const [present] = rowsOf<{ variables: boolean; copies: boolean }>(
    await db.execute(sql`
      SELECT
        EXISTS (
          SELECT 1 FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'env_variables'
            AND column_name = 'deleted_at'
        ) AS variables,
        to_regprocedure('public.env_start_without_values(jsonb)') IS NOT NULL
          AS copies`),
  );
  const count = async (query: SQL) =>
    Number(rowsOf<{ n: number }>(await db.execute(query))[0]?.n ?? 0);
  return {
    registered: present?.variables
      ? await count(
          sql`SELECT count(*)::int AS n FROM env_variables WHERE deleted_at IS NULL`,
        )
      : 0,
    // The predicate of sessions_env_start_values_idx, so only the sessions
    // that hold a value are read.
    openSessionsWithValues: present?.copies
      ? await count(sql`
          SELECT count(*)::int AS n FROM sessions
          WHERE admission_state <> 'closed'
            AND env_start IS NOT NULL
            AND env_start IS DISTINCT FROM env_start_without_values(env_start)`)
      : 0,
  };
}
