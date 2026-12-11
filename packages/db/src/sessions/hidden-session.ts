import type { RESPONSE_LANGUAGE_VALUES } from "@werft-ai/contracts";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { sessionResponseLanguage } from "./response-language.ts";

/**
 * Whether the session `alias` is hidden by the cleanup: deleted and waiting
 * out its restore days, or being purged. Its admission is not touched while
 * it is, so a restore brings it back as it was.
 */
export const sessionHidden = (alias: string): SQL => sql`EXISTS (
  SELECT 1 FROM session_cleanups hidden
  WHERE hidden.session_id = ${sql.raw(alias)}.id
    AND hidden.state IN ('deleted', 'purging'))`;

export type HiddenSession = {
  /** The notice its deletion followed: a session hidden again has another. */
  noticeId: string;
  task: boolean;
  /** The last moment an admin may restore it. */
  purgeAfter: Date;
  /** The number of its last turn: none is made while it is hidden. */
  turns: number;
  /** The response language its release fixes; null when it follows the user. */
  language: (typeof RESPONSE_LANGUAGE_VALUES)[number] | null;
};

/** The session when the cleanup hides it; null for any other. */
export async function hiddenSession(
  db: Database,
  sessionId: string,
): Promise<HiddenSession | null> {
  const [row] = rowsOf<{
    notice_id: string;
    task: boolean;
    purge_after: Date | string;
    turns: number;
  }>(
    await db.execute(sql`
      SELECT c.notice_id, s.task_closing IS NOT NULL AS task, c.purge_after,
        (SELECT coalesce(max(t.sequence), 0) FROM turns t
          WHERE t.session_id = s.id)::int AS turns
      FROM sessions s
      JOIN session_cleanups c ON c.session_id = s.id
      WHERE s.id = ${sessionId}::uuid AND c.state IN ('deleted', 'purging')`),
  );
  if (row === undefined) return null;
  return {
    noticeId: row.notice_id,
    task: row.task,
    purgeAfter: new Date(row.purge_after),
    turns: row.turns,
    language: await sessionResponseLanguage(db, sessionId),
  };
}
