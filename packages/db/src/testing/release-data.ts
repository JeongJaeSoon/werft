import { type JournalEntry, stampOf } from "../migration-journal.ts";

/**
 * The rows of a database a release left, as tests/fixtures/golden/db/
 * release-data.json holds them, and their way back into a database migrated
 * by the same release. Written by packages/db/scripts/make-release-dump.ts.
 */
export type ReleaseData = {
  /** The release tag the rows were written under. */
  release: string;
  /** The last numbered migration that release shipped. */
  through: string;
  /**
   * The migrations named by their time that it shipped. By name, for one
   * merged after the release may have an earlier time than these.
   */
  stamped: string[];
  /** Every row of every table that had one, by table. */
  tables: Record<string, Record<string, unknown>[]>;
};

/** Whether the release shipped a migration. */
export const shippedIn =
  ({ through, stamped }: Pick<ReleaseData, "through" | "stamped">) =>
  ({ tag }: Pick<JournalEntry, "tag">): boolean =>
    stampOf(tag) === undefined ? tag <= through : stamped.includes(tag);

/** What a PGlite client and a pg pool both answer. */
export type Queryable = {
  query: <T>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
};

/** The public tables, by name. */
export async function publicTables(db: Queryable): Promise<string[]> {
  const { rows } = await db.query<{ name: string }>(
    `SELECT tablename AS name FROM pg_tables
      WHERE schemaname = 'public' ORDER BY tablename`,
  );
  return rows.map(({ name }) => name);
}

/** Each public table's row count. */
export async function rowCounts(
  db: Queryable,
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of await publicTables(db)) {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.${quote(table)}`,
    );
    counts[table] = rows[0]?.n ?? 0;
  }
  return counts;
}

/** Every row of every public table that has one, in a stable order. */
export async function dumpRows(db: Queryable): Promise<ReleaseData["tables"]> {
  const tables: ReleaseData["tables"] = {};
  for (const table of await publicTables(db)) {
    const { rows } = await db.query<{ row: Record<string, unknown> }>(
      `SELECT to_jsonb(t) AS row FROM public.${quote(table)} t
        ORDER BY to_jsonb(t)::text`,
    );
    if (rows.length > 0) tables[table] = rows.map(({ row }) => row);
  }
  return tables;
}

/**
 * Empties every public table and writes `tables` back, as the release left
 * them: foreign keys and triggers are not checked (the rows were consistent
 * when dumped), generated columns are computed again, and each sequence moves
 * past the ids written. Runs on one connection that may set
 * session_replication_role, which takes a superuser.
 */
export async function restoreRows(
  db: Queryable,
  tables: ReleaseData["tables"],
): Promise<void> {
  await db.query("SET session_replication_role = replica");
  try {
    const all = await publicTables(db);
    await db.query(
      `TRUNCATE ${all.map((table) => `public.${quote(table)}`).join(", ")}`,
    );
    for (const [table, rows] of Object.entries(tables)) {
      const { rows: columns } = await db.query<{ name: string }>(
        `SELECT attname AS name FROM pg_attribute
          WHERE attrelid = $1::regclass AND attnum > 0
            AND NOT attisdropped AND attgenerated = ''
          ORDER BY attnum`,
        [`public.${quote(table)}`],
      );
      const list = columns.map(({ name }) => quote(name)).join(", ");
      await db.query(
        `INSERT INTO public.${quote(table)} (${list}) OVERRIDING SYSTEM VALUE
         SELECT ${list} FROM jsonb_populate_recordset(
           null::public.${quote(table)}, $1::jsonb)`,
        [JSON.stringify(rows)],
      );
    }
    const { rows: sequences } = await db.query<{
      sequence: string;
      table: string;
      column: string;
    }>(
      `SELECT s.oid::regclass::text AS sequence, t.relname AS table,
              a.attname AS column
         FROM pg_class s
         JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
         JOIN pg_class t ON t.oid = d.refobjid
         JOIN pg_namespace n ON n.oid = t.relnamespace
         JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
        WHERE s.relkind = 'S' AND n.nspname = 'public'`,
    );
    for (const { sequence, table, column } of sequences) {
      if (!(table in tables)) continue;
      await db.query(
        `SELECT setval($1::regclass, max(${quote(column)})::bigint)
           FROM public.${quote(table)}`,
        [sequence],
      );
    }
  } finally {
    await db.query("SET session_replication_role = DEFAULT");
  }
}

function quote(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}
