import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * The server process that answers and the database in it. A snapshot, a
 * point-in-time restore or a failover is served by a process of its own, and
 * a copy made inside one server has an oid of its own.
 */
const DATABASE_OID = sql`(SELECT d.oid::text FROM pg_database d
    WHERE d.datname = current_database())`;
const SERVED_BY = sql`(extract(epoch FROM pg_postmaster_start_time())::text
  || '/' || ${DATABASE_OID})`;

/** What `markDeletionsReplayed` takes, read before the records are listed. */
export async function servedBy(db: Database): Promise<string> {
  const [row] = rowsOf<{ served_by: string }>(
    await db.execute(sql`SELECT ${SERVED_BY} AS served_by`),
  );
  if (!row) throw new Error("the database does not say what serves it");
  return row.served_by;
}

/**
 * Says that this database has every recorded deletion, unless another one
 * answers by now than did at `since`. In no transaction of the caller's: a
 * savepoint's row would not carry the id written into it.
 */
export async function markDeletionsReplayed(
  db: Database,
  since: string,
): Promise<void> {
  await db.execute(sql`
    INSERT INTO deletion_replay (served_by, written_in)
    SELECT ${SERVED_BY}, pg_current_xact_id()::xid::text
    WHERE ${SERVED_BY} = ${since}
    ON CONFLICT (id) DO UPDATE SET served_by = EXCLUDED.served_by,
      written_in = EXCLUDED.written_in, replayed_at = now()`);
}

/**
 * Whether the API has carried out the recorded deletions on this very
 * database. False from a restore on until it has, and from a restart of the
 * database server on until it has looked again, which finds nothing to do.
 *
 * A backup carries the row too. A restored one is told from the live one by
 * what serves it or, loaded into the live database, by the transaction that
 * wrote the row.
 */
export async function deletionsReplayed(db: Database): Promise<boolean> {
  const rows = rowsOf(
    await db.execute(sql`
      SELECT 1 FROM deletion_replay r
      WHERE r.served_by = ${SERVED_BY} AND r.written_in = r.xmin::text`),
  );
  return rows.length > 0;
}

/**
 * How this database stands to the one last marked: the `same`, one whose
 * server was started again or a copy of its disk (`restarted`: nothing in it
 * tells the two apart), or one that is `restored`: loaded from a dump, or not
 * looked at by a reconciler for a day before its server started.
 */
export async function databaseSinceReplay(
  db: Database,
): Promise<"same" | "restarted" | "restored"> {
  const [row] = rowsOf<{ since: "same" | "restarted" | "restored" }>(
    await db.execute(sql`
      SELECT CASE
        WHEN r.written_in <> r.xmin::text
          OR split_part(r.served_by, '/', 2) <> ${DATABASE_OID} THEN 'restored'
        WHEN r.served_by = ${SERVED_BY} THEN 'same'
        WHEN r.replayed_at < now() - interval '1 day' THEN 'restored'
        ELSE 'restarted' END AS since
      FROM deletion_replay r`),
  );
  return row?.since ?? "restored";
}

/**
 * Makes the database one that is `restored`, until the API has carried out the
 * recorded deletions on it: for a copy of a disk, where nothing in it tells.
 */
export async function markRestored(tx: Database): Promise<void> {
  await tx.execute(sql`UPDATE deletion_replay SET written_in = '0'`);
}

/**
 * Notes, every few minutes, that the marked database is still in use. In no
 * transaction of the caller's, as `markDeletionsReplayed`.
 */
export async function noteDatabaseInUse(db: Database): Promise<void> {
  await db.execute(sql`
    UPDATE deletion_replay r
    SET written_in = pg_current_xact_id()::xid::text, replayed_at = now()
    WHERE r.served_by = ${SERVED_BY} AND r.written_in = r.xmin::text
      AND r.replayed_at < now() - interval '10 minutes'`);
}
