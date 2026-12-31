import { type SQL, sql } from "drizzle-orm";

/**
 * SQL: who alone reads the name of the routine `alias` as it was written, as
 * `routineNameFor` asks; null for nobody. `namedByOf` says the same of a row.
 */
export const routineNameShownTo = (alias: string): SQL =>
  sql.raw(`CASE WHEN NOT ${alias}.name_hidden_from_writer
    THEN coalesce(${alias}.name_by_user_id,
      CASE WHEN ${alias}.revision = 0 THEN ${alias}.created_by_user_id END)
    END::text`);

/** The same, of a person's own routine with the assistant. */
export const personRoutineNameShownTo = (alias: string): SQL =>
  sql.raw(`CASE WHEN NOT ${alias}.name_hidden_from_writer
    THEN ${alias}.user_id END::text`);
