import { and, eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";

/**
 * Outbox row `row` is a post, or a line to its requester alone, of a session
 * attached to a thread (ThreadPersonalSession), which names no link.
 */
const ofAttachedSession = (row: SQL) => sql`(
  ${row}.session_link_id IS NULL AND ${row}.kind IN ('thread_post', 'notice')
  AND EXISTS (
    SELECT 1 FROM thread_personal_sessions p
    WHERE p.session_id = ${row}.session_id))`;

/**
 * The code of outbox row `row` closed unsent with nowhere to go. An attached
 * session's has its own, so what an older image closed is told from it.
 */
export const closedAs = (row: SQL) => sql`CASE
  WHEN ${ofAttachedSession(row)} THEN 'attachment_closed'
  ELSE 'not_addressed' END`;

/**
 * Outbox row `row` was closed unsent within a day by an image from before
 * these rows, which closes any row of a session with no link. It was never
 * sent, so it may still go.
 */
export const closedByOlderImage = (row: SQL) => sql`(
  ${row}.status = 'failed' AND ${row}.error_code = 'not_addressed'
  AND ${row}.created_at > now() - interval '1 day'
  AND ${ofAttachedSession(row)})`;

/** Has what an older image closed wait to be sent again; how many rows. */
export async function reopenClosedByOlderImage(
  db: Database,
  dedupeKey?: string,
): Promise<number> {
  const reopened = await db
    .update(slackOutbox)
    .set({ status: "pending", errorCode: null, nextAttemptAt: null })
    .where(
      and(
        closedByOlderImage(sql.raw('"slack_outbox"')),
        dedupeKey === undefined
          ? undefined
          : eq(slackOutbox.dedupeKey, dedupeKey),
      ),
    )
    .returning({ id: slackOutbox.id });
  return reopened.length;
}
