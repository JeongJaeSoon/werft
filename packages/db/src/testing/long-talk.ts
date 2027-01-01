// Test fixture only: an agent's talk with its team that has gone on for long.
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import type { teamTalkScene } from "./team-talk.ts";

type Scene = Awaited<ReturnType<typeof teamTalkScene>>;
type Row = Record<string, unknown>;

const UUIDS = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
/** Past every number a thread's rows are known by, so no two copies share one. */
const NUMBERS_APART = 1_000;
const NUMBERED = ["id", "turn_id", "event_id", "seq"];

/**
 * One thread of `scene`'s talk asked for and answered, and `copies` more like
 * it, each a minute before the next: every row that came with it is copied
 * under ids of its own. Triggers and foreign keys are off meanwhile. The
 * planner's statistics are fresh, as right after autovacuum's analyze.
 */
export async function longTalk(db: Database, scene: Scene, copies: number) {
  const asker = await scene.teammate();
  const talk = await scene.write(asker);
  // The talk itself is there before the thread that is copied.
  await talk.writeOnWeb("hello");
  const tables = rowsOf<{ name: string; columns: string[] }>(
    await db.execute(sql`
      SELECT c.relname AS name, json_agg(a.attname) AS columns
      FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
        AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = ''
      WHERE c.relnamespace = 'public'::regnamespace
        AND c.relkind IN ('r', 'p') AND NOT c.relispartition
      GROUP BY c.relname ORDER BY c.relname`),
  );
  const all = async () => {
    const rows: { name: string; columns: string[]; row: Row; ids: string[] }[] =
      [];
    for (const table of tables) {
      for (const { row } of rowsOf<{ row: Row }>(
        await db.execute(
          sql`SELECT to_jsonb(r) AS row FROM ${sql.identifier(table.name)} r`,
        ),
      )) {
        rows.push({
          ...table,
          row,
          ids: JSON.stringify(row).match(UUIDS) ?? [],
        });
      }
    }
    return rows;
  };
  const before = new Set((await all()).flatMap(({ ids }) => ids));
  const asked = await scene.work.askedFor(talk, "sort tickets");
  await scene.work.ended(asked.sessionId, 1, "Sorted.");
  const isNew = (id: unknown) => !before.has(id as string);
  const came = (await all()).filter(
    ({ name, row, ids }) =>
      // A turn's leave to call its model: no talk reads it.
      name !== "conversation_turn_permits" &&
      ids.some(isNew) &&
      (typeof row.id !== "string" || isNew(row.id)),
  );
  const own = [...new Set(came.flatMap(({ ids }) => ids.filter(isNew)))];

  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = replica`);
    for (const { name, columns, row } of came) {
      const moved: SQL[] = Object.keys(row).flatMap((column) =>
        NUMBERED.includes(column) && typeof row[column] === "number"
          ? [
              sql`jsonb_build_object(${column}::text, (row->>${column}::text)::bigint + n * ${NUMBERS_APART}::bigint)`,
            ]
          : column.endsWith("_at") && row[column] !== null
            ? [
                sql`jsonb_build_object(${column}::text, (row->>${column}::text)::timestamptz - n * interval '1 minute')`,
              ]
            : [],
      );
      const named = own.reduce(
        (text, id) =>
          // A UUID's version and variant, which the contracts look at.
          sql`replace(${text}, ${id}::text, overlay(overlay(md5(${id}::text || n)
            PLACING '4' FROM 13) PLACING 'a' FROM 17)::uuid::text)`,
        sql`${JSON.stringify(row)}::text`,
      );
      const names = columns.map((column) => sql.identifier(column));
      await tx.execute(sql`
        INSERT INTO ${sql.identifier(name)} (${sql.join(names, sql`, `)})
          OVERRIDING SYSTEM VALUE
        SELECT ${sql.join(
          names.map((column) => sql`copy.${column}`),
          sql`, `,
        )}
        FROM (SELECT n, ${named}::jsonb AS row
          FROM generate_series(1, ${copies}::int) n) made
        CROSS JOIN LATERAL jsonb_populate_record(NULL::${sql.identifier(name)},
          ${sql.join([sql`row`, ...moved], sql` || `)}) copy`);
    }
  });
  await db.execute(sql`ANALYZE`);
  return asker;
}
