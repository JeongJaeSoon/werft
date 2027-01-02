import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { returnable } from "./put-away.ts";

/**
 * Whether the session `alias` is hidden for being unused: its deletion booked,
 * or begun. Its admission is not touched while it is, so calling that off
 * brings it back as it was.
 */
export function sessionHidden(alias: string): SQL {
  return sql`EXISTS (
  SELECT 1 FROM session_cleanups hidden
  WHERE hidden.session_id = ${sql.raw(alias)}.id
    AND hidden.state IN ('deleted', 'purging'))`;
}

export type HiddenSession = {
  /** The notice its deletion was told by: one booked again has another. */
  noticeId: string;
  /** Its deletion can still be called off. */
  returnable: boolean;
};

/** The session when it is hidden for being unused; null for any other. */
export async function hiddenSession(
  db: Database,
  sessionId: string,
): Promise<HiddenSession | null> {
  const [row] = rowsOf<{ notice_id: string; returnable: boolean }>(
    await db.execute(sql`
      SELECT c.notice_id, ${returnable} AS returnable
      FROM sessions s
      JOIN session_cleanups c ON c.session_id = s.id
      WHERE s.id = ${sessionId}::uuid AND ${sessionHidden("s")}`),
  );
  return row === undefined
    ? null
    : { noticeId: row.notice_id, returnable: row.returnable };
}
