import type { PGlite } from "@electric-sql/pglite";

/** Every table with a row that holds `text` in any of its columns. */
export async function tablesHolding(
  client: PGlite,
  text: string,
): Promise<string[]> {
  const { rows: tables } = await client.query<{ name: string }>(
    `SELECT format('%I.%I', table_schema, table_name) AS name
     FROM information_schema.tables
     WHERE table_type = 'BASE TABLE'
       AND table_schema NOT IN ('pg_catalog', 'information_schema')`,
  );
  if (tables.length < 50) throw new Error("not a migrated database");
  const found: string[] = [];
  for (const { name } of tables) {
    const { rows } = await client.query(
      `SELECT 1 FROM ${name} t WHERE strpos(t::text, $1) > 0 LIMIT 1`,
      [text],
    );
    if (rows.length > 0) found.push(name);
  }
  return found;
}
