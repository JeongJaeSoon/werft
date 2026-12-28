import { eq, getTableColumns, is, sql } from "drizzle-orm";
import { type AnyPgColumn, PgEnumColumn } from "drizzle-orm/pg-core";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";

type SessionColumn = keyof typeof sessions.$inferSelect;

const COLUMNS = getTableColumns(sessions);
export const SESSION_COLUMNS = Object.keys(COLUMNS) as SessionColumn[];

/** A value of `name`'s type that no session has of its own. */
function markOf(name: SessionColumn, index: number): unknown {
  const column: AnyPgColumn = COLUMNS[name];
  if (is(column, PgEnumColumn)) return column.enumValues.at(-1);
  const word = column.getSQLType().startsWith("uuid")
    ? `7a7a7a7a-0000-4000-8000-${String(index).padStart(12, "0")}`
    : `marked-${name}`;
  switch (column.dataType) {
    case "string":
      return word;
    case "number":
      return 7_000_000 + index;
    case "boolean":
      return column.default !== true;
    case "date":
      return new Date(Date.UTC(2001, 0, 1, 0, 0, index));
    case "array":
      return [word];
    case "json":
      return { marked: word };
    default:
      throw new Error(`no mark for a ${column.dataType} (${name})`);
  }
}

/**
 * Puts a mark in each of `names` on a session's row, past every check and
 * foreign key, so that one seen elsewhere was taken from there.
 */
export async function markSession(
  db: Database,
  sessionId: string,
  names: readonly SessionColumn[],
): Promise<void> {
  await db.execute(sql`DO $$ DECLARE held record; BEGIN
    FOR held IN SELECT conname FROM pg_constraint
      WHERE conrelid = 'sessions'::regclass AND contype IN ('c', 'f')
    LOOP EXECUTE format('ALTER TABLE sessions DROP CONSTRAINT %I', held.conname);
    END LOOP; END $$`);
  await db
    .update(sessions)
    .set(
      Object.fromEntries(
        names.map((name) => [
          name,
          markOf(name, SESSION_COLUMNS.indexOf(name)),
        ]),
      ),
    )
    .where(eq(sessions.id, sessionId));
}
