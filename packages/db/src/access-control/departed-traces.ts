import { DEPARTED_MEMORY_KEPT_DAYS } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import { DB_NOW } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { rowsOf, withoutJit } from "../statement-rows.ts";
import { DEPARTED_AT } from "./member-blocks.ts";

/**
 * Whether what is a person's own is past its days: they are disabled still,
 * and their access ended this long ago. It counts from the end and not from
 * the disabling, so one disabled by a release that ended less has all of them
 * from the upgrade on. Of a row of `memberships`.
 */
const PAST_KEEPING: SQL = sql`("memberships"."cut_off_at" >= ${DEPARTED_AT}
  AND "memberships"."cut_off_at" <= ${DB_NOW} - make_interval(days => ${sql.raw(String(DEPARTED_MEMORY_KEPT_DAYS))}))`;

/** The people past keeping who still have what `own` tells of. */
export async function departedPastKeeping(
  db: Database,
  own: SQL,
): Promise<{ workspaceId: string; userId: string }[]> {
  return rowsOf<{ workspace_id: string; user_id: string }>(
    await withoutJit(db, (tx) =>
      tx.execute(sql`
        SELECT workspace_id, user_id FROM memberships
        WHERE ${PAST_KEEPING} AND ${own} ORDER BY user_id, workspace_id`),
    ),
  ).map((row) => ({ workspaceId: row.workspace_id, userId: row.user_id }));
}

/**
 * Whether the person is past keeping still, and stays so until `tx` ends:
 * enabling them waits for it.
 */
export async function holdPastKeeping(
  tx: Database,
  { workspaceId, userId }: { workspaceId: string; userId: string },
): Promise<boolean> {
  const rows = await tx.execute(sql`
    SELECT 1 FROM memberships
    WHERE workspace_id = ${workspaceId}::uuid AND user_id = ${userId}::uuid
      AND ${PAST_KEEPING}
    FOR UPDATE`);
  return rowsOf(rows).length > 0;
}

/**
 * Deletes when people past keeping last saw a view, and the photo of those who
 * are live in no other workspace. Answers how many rows went.
 */
export async function deleteDepartedTraces(db: Database): Promise<number> {
  const marks = await db.execute(sql`
    DELETE FROM view_marks v USING memberships
    WHERE memberships.workspace_id = v.workspace_id
      AND memberships.user_id = v.user_id AND ${PAST_KEEPING}
    RETURNING 1`);
  const photos = await db.execute(sql`
    DELETE FROM user_photos p USING memberships
    WHERE memberships.user_id = p.user_id AND ${PAST_KEEPING}
      AND NOT EXISTS (
        SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.user_id = p.user_id AND m.disabled_at IS NULL
          AND u.disabled_at IS NULL)
    RETURNING 1`);
  return rowsOf(marks).length + rowsOf(photos).length;
}
