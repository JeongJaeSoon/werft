import type { Queryable } from "./release-data.ts";

// Everything a migration can leave behind, for telling whether two databases
// were made alike: readCatalog (schema-drift.ts) reads one schema, and only
// what schema.ts can say. Each line names an object and all of its definition;
// what differs between two databases made alike (oids, a dropped column's
// number) is in none.

/** The schemas migrations write to; `drizzle` holds the record of them. */
const OURS = `n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema', 'drizzle')`;

const acl = (column: string, kind: string, owner: string) =>
  `(SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(coalesce(${column}, acldefault('${kind}', ${owner}))) a)`;

const OBJECTS = [
  `SELECT 'extension', extname, extversion FROM pg_extension`,
  `SELECT 'schema', n.nspname, concat_ws(' ', n.nspowner::regrole, ${acl("n.nspacl", "n", "n.nspowner")})
     FROM pg_namespace n WHERE ${OURS}`,
  `SELECT 'default rights', coalesce(n.nspname, ''), concat_ws(' ', d.defaclrole::regrole, d.defaclobjtype, d.defaclacl::text)
     FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace`,
  `SELECT 'type', format('%I.%I', n.nspname, t.typname), concat_ws(' ', t.typtype, t.typowner::regrole, ${acl("t.typacl", "T", "t.typowner")},
       (SELECT string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid = t.oid))
     FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE ${OURS}`,
  `SELECT 'relation', c.oid::regclass::text, concat_ws(' ', c.relkind, c.relpersistence, c.relreplident, c.relrowsecurity, c.relforcerowsecurity,
       c.relowner::regrole, c.reloptions::text, (SELECT amname FROM pg_am WHERE oid = c.relam),
       CASE WHEN c.relkind IN ('r', 'S') THEN ${acl("c.relacl", "r", "c.relowner")} END)
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${OURS}`,
  // By place, which an INSERT without column names goes by.
  `SELECT 'column', format('%s %s', c.oid::regclass, row_number() OVER (PARTITION BY c.oid ORDER BY a.attnum)),
       concat_ws(' ', a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attidentity, a.attgenerated, a.attstorage, a.attcompression,
         a.attstattarget, a.attoptions::text, a.attacl::text, a.attcollation::regcollation, pg_get_expr(d.adbin, d.adrelid))
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE ${OURS} AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`,
  `SELECT 'constraint', format('%s.%I', o.conrelid::regclass, o.conname), concat_ws(' ', pg_get_constraintdef(o.oid), o.convalidated)
     FROM pg_constraint o JOIN pg_namespace n ON n.oid = o.connamespace WHERE ${OURS}`,
  `SELECT 'index', i.indexrelid::regclass::text, concat_ws(' ', pg_get_indexdef(i.indexrelid), i.indisvalid, i.indisclustered, i.indisreplident)
     FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${OURS}`,
  `SELECT 'statistics', format('%I.%I', n.nspname, s.stxname), pg_get_statisticsobjdef(s.oid)
     FROM pg_statistic_ext s JOIN pg_namespace n ON n.oid = s.stxnamespace WHERE ${OURS}`,
  `SELECT 'trigger', format('%s.%I', t.tgrelid::regclass, t.tgname), concat_ws(' ', pg_get_triggerdef(t.oid), t.tgenabled)
     FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${OURS} AND NOT t.tgisinternal`,
  `SELECT 'function', p.oid::regprocedure::text, concat_ws(' ', p.proowner::regrole, ${acl("p.proacl", "f", "p.proowner")},
       CASE WHEN p.prokind = 'a'
         THEN (SELECT concat_ws(' ', g.aggtransfn, g.aggfinalfn, g.aggcombinefn, g.agginitval, g.aggtranstype::regtype) FROM pg_aggregate g WHERE g.aggfnoid = p.oid)
         ELSE pg_get_functiondef(p.oid) END)
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE ${OURS}`,
  `SELECT 'policy', format('%I.%I.%I', schemaname, tablename, policyname), concat_ws(' ', permissive, roles::text, cmd, qual, with_check) FROM pg_policies`,
  `SELECT 'sequence', format('%I.%I', schemaname, sequencename), concat_ws(' ', data_type, start_value, min_value, max_value, increment_by, cycle, cache_size,
       coalesce(last_value::text, 'unused'), (SELECT format('%s %s %s', d.deptype, d.refobjid::regclass, a.attname) FROM pg_depend d
         JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
        WHERE d.objid = format('%I.%I', schemaname, sequencename)::regclass AND d.deptype IN ('a', 'i')))
     FROM pg_sequences WHERE schemaname <> 'drizzle'`,
  `SELECT 'comment', (pg_identify_object(d.classoid, d.objoid, d.objsubid)).identity, d.description
     FROM pg_description d WHERE d.objoid >= 16384`,
];

/** One line for each object of the database, sorted. */
export async function wholeCatalog(db: Queryable): Promise<string[]> {
  const lines: string[] = [];
  for (const sql of OBJECTS) {
    const { rows } = await db.query<{ line: string }>(
      `SELECT concat_ws(' ', kind, name, definition) AS line FROM (${sql}) objects (kind, name, definition)`,
    );
    lines.push(...rows.map(({ line }) => line));
  }
  return lines.sort();
}

/**
 * Every row of every table, `drizzle`'s aside. `times: false` puts a word in
 * place of each time that is set, for databases made at two moments.
 */
export async function wholeRows(
  db: Queryable,
  { times }: { times: boolean },
): Promise<string[]> {
  const { rows: tables } = await db.query<{ name: string; stamps: string[] }>(
    `SELECT c.oid::regclass::text AS name,
            array_remove(array_agg(a.attname::text) FILTER (WHERE a.atttypid = 'timestamptz'::regtype), NULL) AS stamps
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      WHERE ${OURS} AND c.relkind = 'r' GROUP BY c.oid`,
  );
  const lines: string[] = [];
  for (const { name, stamps } of tables) {
    const { rows } = await db.query<{ row: Record<string, unknown> }>(
      `SELECT to_jsonb(t) AS row FROM ${name} t`,
    );
    for (const { row } of rows) {
      if (!times) {
        for (const stamp of stamps ?? []) {
          if (row[stamp] !== null) row[stamp] = "a time";
        }
      }
      lines.push(`${name} ${JSON.stringify(row)}`);
    }
  }
  return lines.sort();
}
