import { OUTSIDERS_PRESENT_CODE } from "@werft-ai/platform";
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
 * session's has its own, so what an older image closed is told from it, and a
 * post of one whose channel others share now says so.
 */
export const closedAs = (row: SQL) => sql`CASE
  WHEN ${row}.kind = 'thread_post' AND EXISTS (
    SELECT 1 FROM surface_bindings shared
    WHERE shared.installation_id = ${row}.installation_id
      AND shared.agent_id = ${row}.agent_id
      AND shared.external_surface_id = ${row}.channel_id
      AND shared.external_shared) THEN ${OUTSIDERS_PRESENT_CODE}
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

/**
 * Slack may hold outbox row `row`: it never confirmed it, or took it without
 * naming its post.
 */
export const mayBeInSlack = (row: SQL) => sql`(
  ${row}.status = 'uncertain'
  OR (${row}.status = 'failed' AND ${row}.error_code IS NOT DISTINCT FROM 'missing_ts'))`;

/**
 * Outbox row `row` is a post that waits for Slack to say whether the person
 * who had it posted is in the channel.
 */
export const waitsForSlack = (row: SQL) => sql`(
  ${row}.kind = 'thread_post' AND ${row}.status IN ('pending', 'sending')
  AND ${row}.error_code = 'member_unconfirmed')`;

/** The code of a post that never got to Slack, once its text is posted again. */
export const POSTED_AGAIN = "posted_again";

/**
 * Leaves the key of a post that never got to Slack to the row that posts its
 * text again. The row stays, never sent and told of no more. One no longer
 * failed keeps its key, and then takes the new row's place.
 */
export async function retireUnsent(
  tx: Database,
  dedupeKey: string,
): Promise<void> {
  await tx
    .update(slackOutbox)
    .set({
      errorCode: POSTED_AGAIN,
      dedupeKey: sql`'thread_post_again:' || ${slackOutbox.id}`,
    })
    .where(
      and(
        eq(slackOutbox.dedupeKey, dedupeKey),
        eq(slackOutbox.status, "failed"),
      ),
    );
}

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
