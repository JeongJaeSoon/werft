import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

type Row = Record<string, unknown>;

/**
 * Writes rows as an earlier build left them: each column the fixture holds,
 * as it holds it, and a column added since by its default, as a migration
 * leaves an old row. `<name>` in the fixture stands for an id: the one
 * `named` gives it, or a fresh one. A row's own number is left to its table;
 * a `turn_id` follows the turn seeded under that number.
 *
 * Returns the rows as written, and the id each name was given.
 */
export async function seedRows(
  db: Database,
  tables: Record<string, Row[]>,
  named: Record<string, string>,
): Promise<{ rows: Record<string, Row[]>; ids: Record<string, string> }> {
  const ids = { ...named };
  const rows = JSON.parse(
    JSON.stringify(tables).replace(/<[a-z0-9 ]+>/g, (name) => {
      ids[name] ??= randomUUID();
      return ids[name] as string;
    }),
  ) as Record<string, Row[]>;
  const turns = new Map<unknown, unknown>();
  for (const [table, seeded] of Object.entries(rows)) {
    for (const row of seeded) {
      const numbered = typeof row.id === "number";
      const values =
        typeof row.turn_id === "number"
          ? { ...row, turn_id: turns.get(row.turn_id) }
          : row;
      const columns = sql.join(
        Object.keys(values)
          .filter((column) => !(numbered && column === "id"))
          .map((column) => sql.identifier(column)),
        sql`, `,
      );
      const [made] = rowsOf<{ id?: unknown }>(
        await db.execute(sql`
          INSERT INTO ${sql.identifier(table)} (${columns})
          SELECT ${columns}
          FROM jsonb_populate_record(
            null::${sql.identifier(table)}, ${JSON.stringify(values)}::jsonb)
          ${numbered ? sql`RETURNING id` : sql``}`),
      );
      if (table === "turns") turns.set(row.id, made?.id);
    }
  }
  return { rows, ids };
}
