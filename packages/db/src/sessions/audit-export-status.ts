import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  type AuditExportState,
  auditExportBackfills,
  auditExportMarks,
  auditExportStatus,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * Notes how a pass of the export went. `state_since` moves only when the
 * state does, and `uploaded_at` only when the pass uploaded.
 */
export async function noteAuditExportPass(
  db: Database,
  pass: { state: AuditExportState; locked: boolean | null; uploaded: boolean },
): Promise<{ stateSince: Date }> {
  const now = sql`statement_timestamp()`;
  const uploadedAt = pass.uploaded ? now : null;
  const [row] = await db
    .insert(auditExportStatus)
    .values({
      state: pass.state,
      stateSince: now,
      locked: pass.locked,
      checkedAt: now,
      uploadedAt,
    })
    .onConflictDoUpdate({
      target: auditExportStatus.id,
      set: {
        state: pass.state,
        stateSince: sql`CASE WHEN ${auditExportStatus.state} = ${pass.state} THEN ${auditExportStatus.stateSince} ELSE ${now} END`,
        locked: pass.locked,
        checkedAt: now,
        uploadedAt: sql`coalesce(${uploadedAt}, ${auditExportStatus.uploadedAt})`,
      },
    })
    .returning({ stateSince: auditExportStatus.stateSince });
  if (row === undefined) throw new Error("The export status was not written");
  return row;
}

export type AuditExportProgress = {
  /** Null until a pass ran with the export on. */
  last: {
    state: AuditExportState;
    stateSince: Date;
    locked: boolean | null;
    checkedAt: Date;
    uploadedAt: Date | null;
  } | null;
  /** Rows marked and not yet in the bucket. */
  waitingRows: number;
  oldestWaitingAt: Date | null;
  /** Some rows from before the start are not marked yet, so not counted. */
  readingEarlierRows: boolean;
};

export async function readAuditExportProgress(
  db: Database,
): Promise<AuditExportProgress> {
  const [last] = await db
    .select({
      state: auditExportStatus.state,
      stateSince: auditExportStatus.stateSince,
      locked: auditExportStatus.locked,
      checkedAt: auditExportStatus.checkedAt,
      uploadedAt: auditExportStatus.uploadedAt,
    })
    .from(auditExportStatus);
  const [marks] = rowsOf<{
    waiting: number;
    oldest: string | null;
    reading: boolean;
  }>(
    await db.execute(sql`
      SELECT count(*)::float8 AS waiting, min(marked_at)::text AS oldest,
        EXISTS (SELECT 1 FROM ${auditExportBackfills} WHERE done_at IS NULL) AS reading
      FROM ${auditExportMarks}`),
  );
  return {
    last: last ?? null,
    waitingRows: marks?.waiting ?? 0,
    oldestWaitingAt: marks?.oldest ? new Date(marks.oldest) : null,
    readingEarlierRows: marks?.reading ?? false,
  };
}
