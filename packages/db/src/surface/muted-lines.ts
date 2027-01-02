// What a muted thread still takes and what it does not, in one place: a
// mention's thread has its progress lines kept back, a task's thread only
// lets through how the work failed and what waits on a person.
import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  slackNoticeSaid,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  DRAIN_HELD_NOTICE_KEY_PREFIX,
  type StoredSourceSet,
  type SurfaceOutboxBody,
  UNSAVED_DRAIN_NOTICE_KEY_PREFIX,
  UNUSED_ALLOW_NOTICE_KEY_PREFIX,
} from "@werft-ai/platform";
import { and, eq, inArray, isNull, ne, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { endHiddenPost } from "./hidden-threads.ts";
import {
  MENTION_LATE_NOTICE_KEY_PREFIX,
  MENTION_RETRY_NOTICE_KEY_PREFIX,
  MENTION_WAIT_NOTICE_KEY_PREFIX,
} from "./ports/mentions-waiting.ts";
import { cleanupNoticeRow } from "./session-cleanup-notice.ts";
import { rowOf } from "./slack-outbox-entry.ts";
import { released, saidMark } from "./slack-shared.ts";
import { WAIT_TOLD_KEY_PREFIX } from "./wait-notices.ts";

/** The dedupe key prefix of the edit that ends a muted thread's progress message. */
const CLOSED_LINE_KEY_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}closed:`;

/**
 * Whether a muted thread, and one told of no turns, takes row `row` whatever
 * else it keeps back: the cleanup's line, the one for a turn a shutdown could
 * not save, the one for a session held for a person (unsaved-drain-notice.ts),
 * the one that what people allowed never ran (unused-allow-notice.ts), or the
 * ones telling that a wait goes no further (wait-notices.ts).
 */
export const passesMute = (row: SQL) => sql`(${cleanupNoticeRow(row)} OR (
  ${row}.kind = 'failure_notice'
  AND starts_with(${row}.dedupe_key, ${sqlLiterals([WAIT_TOLD_KEY_PREFIX])})) OR (
  ${row}.kind = 'model_notice'
  AND (starts_with(${row}.dedupe_key, ${sqlLiterals([UNSAVED_DRAIN_NOTICE_KEY_PREFIX])})
    OR starts_with(${row}.dedupe_key, ${sqlLiterals([DRAIN_HELD_NOTICE_KEY_PREFIX])})
    OR starts_with(${row}.dedupe_key, ${sqlLiterals([UNUSED_ALLOW_NOTICE_KEY_PREFIX])}))))`;

/**
 * The other rows of a task's thread that a mute does not keep back: a turn
 * that failed or ended unknown, a card asking for an approval or an answer,
 * the lines saying a person is needed or no one may answer, the one saying
 * what it waited on was cancelled, the ones saying work was not saved or did
 * not come back, and a refusal told to its
 * requester alone. A turn whose work a shutdown could not save is told by
 * that line (`passesMute`), not by its failure too.
 */
export const mutedWorkTakes = (row: SQL) => sql`(
  ${row}.kind = 'input_notice'
  OR (${row}.kind = 'notice' AND ${row}.dedupe_key LIKE 'failure:%')
  OR (${row}.kind = 'model_notice' AND (
    ${row}.dedupe_key LIKE 'checkpoint-fallback:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-unrestored:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-storage-limit:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-transcript-full:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-stash-unrestored:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-base-missing:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-not-saved:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-failing:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-cause:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-turn-waits:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-unsaved:%'
    OR ${row}.dedupe_key LIKE 'checkpoint-waits:%'
    OR ${row}.dedupe_key LIKE 'requests-cancelled:%'
    OR ${row}.dedupe_key LIKE 'remote-base-refused:%'))
  OR (${row}.kind = 'failure_notice'
    AND (${row}.dedupe_key LIKE 'needs_person:%'
      OR ${row}.dedupe_key LIKE 'no_approver:%'
      OR ${row}.dedupe_key LIKE 'outside_stop:%'
      OR ${row}.dedupe_key LIKE 'everyone:failure:%'
      OR (${row}.dedupe_key LIKE 'failure:%'
        AND ${row}.body ->> 'progress_only' IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM slack_outbox ud
          WHERE ud.session_id = ${row}.session_id
            AND ud.session_link_id = ${row}.session_link_id
            AND ud.kind = 'model_notice'
            AND starts_with(ud.dedupe_key, ${sqlLiterals([UNSAVED_DRAIN_NOTICE_KEY_PREFIX])})
            AND ${row}.dedupe_key = 'failure:' || ud.session_link_id::text
              || ':' || split_part(ud.dedupe_key, ':', 4))))))`;

/**
 * Whether the thread outbox row `row` stands in is muted: its conversation, or
 * the work open in it. A line about progress goes no further then
 * (`STANDING_RULES`).
 */
export const lineMuted = (row: SQL) => sql`(EXISTS (
    SELECT 1 FROM conversation_turns mt
    JOIN conversation_topics mp ON mp.id = mt.topic_id
    WHERE mt.id = ${row}.conversation_turn_id AND mp.muted_at IS NOT NULL)
  OR EXISTS (
    SELECT 1 FROM session_links ml
    WHERE ml.installation_id = ${row}.installation_id
      AND ml.channel_id = ${row}.channel_id
      AND ml.thread_id = ${row}.thread_ts
      AND ml.muted AND ml.revoked_at IS NULL AND ml.closed_at IS NULL))`;

/**
 * What the mute or the hiding of its thread makes of claimed row `id` as its
 * send begins: false when it does not go now (dropped, or waiting for the
 * message it closes), undefined when neither has a say.
 */
export async function beginMuted(
  tx: Database,
  id: string,
  row: { progressKey: string | null; dedupeKey: string },
): Promise<false | undefined> {
  if (await endHiddenPost(tx, id)) return false;
  const t = slackOutbox;
  const update = async (
    set: { status: "failed"; errorCode: string } | { nextAttemptAt: SQL },
  ) => {
    await tx
      .update(t)
      .set({ ...released, ...set })
      .where(eq(t.id, id));
    return false as const;
  };
  const drop = () => update({ status: "failed", errorCode: "not_addressed" });
  const later = () =>
    update({ nextAttemptAt: sql`now() + interval '1 second'` });
  // An edit of a mention's line an earlier release left: the line's own row is
  // drawn as it stands now.
  if (row.progressKey?.startsWith(MENTION_RETRY_NOTICE_KEY_PREFIX)) {
    return drop();
  }
  if (
    row.progressKey === null ||
    !row.dedupeKey.startsWith(CLOSED_LINE_KEY_PREFIX)
  ) {
    return undefined;
  }
  // Unmuted before it went: the message it closes is left as it is. Deleted,
  // so that muting again writes it again.
  const [still] = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT o.id FROM slack_outbox o
      WHERE o.id = ${id}::uuid AND EXISTS (
        SELECT 1 FROM session_links ml
        WHERE ml.installation_id = o.installation_id
          AND ml.channel_id = o.channel_id AND ml.thread_id = o.thread_ts
          AND ml.muted AND ml.revoked_at IS NULL)`),
  );
  if (still === undefined) {
    await tx.delete(t).where(eq(t.id, id));
    return false;
  }
  // The close of a muted thread's progress message: an edit of that post once
  // Slack has it, and never a post of its own.
  const [line] = await tx
    .select({ status: t.status, ts: t.slackTs })
    .from(t)
    .where(
      and(
        eq(t.progressKey, row.progressKey),
        ne(t.id, id),
        inArray(t.status, ["sending", "sent"]),
      ),
    )
    // Of a message's updates, one on its way first.
    .orderBy(sql`${t.status} <> 'sending'`)
    .limit(1);
  if (line?.status === "sending") return later();
  return line?.status !== "sent" || line.ts === null ? drop() : undefined;
}

/**
 * Gives the mention input's line these words and their key, so a thread has
 * one line of it whatever it comes to say: the post Slack has is drawn again
 * from its row. False with no such line, or one that said its last.
 */
export async function changeMentionLine(
  db: Database,
  inputId: string,
  to: { dedupeKey: string; body: SurfaceOutboxBody },
): Promise<boolean> {
  const t = slackOutbox;
  const changed = await db
    .update(t)
    .set({
      ...to,
      // What its post shows, or is about to.
      settleRendered: sql`CASE WHEN ${t.status} = 'pending' AND ${t.claimToken} IS NULL THEN ${t.settleRendered}
        ELSE coalesce(${t.settleRendered}, ${saidMark(sql.raw('"slack_outbox"'))}) END`,
    })
    .where(
      and(
        inArray(
          t.dedupeKey,
          [
            MENTION_WAIT_NOTICE_KEY_PREFIX,
            MENTION_LATE_NOTICE_KEY_PREFIX,
            MENTION_RETRY_NOTICE_KEY_PREFIX,
          ].map((prefix) => `${prefix}${inputId}`),
        ),
        ne(t.dedupeKey, to.dedupeKey),
        isNull(t.progressKey),
        inArray(t.status, ["pending", "sending", "sent"]),
        sql`${t.settleState} IS DISTINCT FROM 'settled'`,
        sql`${t.settleState} IS DISTINCT FROM 'abandoned'`,
        sql`NOT EXISTS (
          SELECT 1 FROM slack_outbox n WHERE n.dedupe_key = ${to.dedupeKey})`,
      ),
    )
    .returning({ id: t.id });
  return changed.length > 0;
}

/**
 * Edits the progress message of a task's thread, out or still to go, into one
 * saying the guidance stops here, so it is not left promising what a muted
 * thread will not get. The edit is a `progress` row of the message; one that
 * never reached Slack takes none (see the send's begin).
 */
export async function closeProgressMessage(
  tx: Database,
  linkId: string,
): Promise<void> {
  const lines = rowsOf<{
    id: string;
    edits: string;
    workspace_id: string;
    agent_id: string;
    app_id: string;
    installation_id: string;
    channel_id: string;
    thread_ts: string;
    sources: StoredSourceSet | null;
    locale: UserLocale | null;
  }>(
    await tx.execute(sql`
      SELECT o.id, o.progress_key AS edits,
        o.workspace_id, o.agent_id, o.slack_app_id AS app_id,
        o.installation_id, o.channel_id, o.thread_ts, o.sources,
        o.body ->> 'locale' AS locale
      FROM slack_outbox o
      JOIN session_links ml ON ml.id = ${linkId}::uuid
      WHERE o.installation_id = ml.installation_id
        AND o.progress_key = 'progress:' || ml.id
        AND o.status IN ('pending', 'sending', 'sent')
        AND NOT starts_with(o.dedupe_key, ${CLOSED_LINE_KEY_PREFIX})
      ORDER BY o.seq DESC LIMIT 1`),
  );
  for (const line of lines) {
    const locale = line.locale ?? DEFAULT_USER_LOCALE;
    // Written here, not through the store: the store reads this module.
    await tx
      .insert(slackOutbox)
      .values({
        ...rowOf({
          workspaceId: line.workspace_id,
          agentId: line.agent_id,
          appId: line.app_id,
          installationId: line.installation_id,
          kind: "progress",
          channelId: line.channel_id,
          threadTs: line.thread_ts,
          surfaceUserId: null,
          sessionLinkId: null,
          sessionId: null,
          body: asWerftNotice({
            ...slackNoticeSaid(locale, { message: "mentionMuted" }),
            locale,
          }),
          progressKey: line.edits,
          // Under the prefix, so it counts as no answer of a turn's.
          dedupeKey: `${CLOSED_LINE_KEY_PREFIX}${line.id}`,
          // No turn: only a turn's own rows name one.
          sources: line.sources,
        }),
        id: randomUUID(),
      })
      .onConflictDoNothing({ target: slackOutbox.dedupeKey });
  }
}
