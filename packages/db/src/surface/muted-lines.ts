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
  UNSAVED_DRAIN_NOTICE_KEY_PREFIX,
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
import { released } from "./slack-shared.ts";
import { WAIT_TOLD_KEY_PREFIX } from "./wait-notices.ts";

// A follow-up's lines share the prefix (follow-up-notices.ts) and are no progress lines.
const FOLLOW_UP_LINE_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}follow-up-`;
/** The dedupe key prefix of the edit that ends a muted thread's progress line. */
const CLOSED_LINE_KEY_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}closed:`;

/** The dedupe key prefix of the row that takes a mention's progress line down. */
const REMOVED_LINE_KEY_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}removed:`;

/**
 * Outbox row `row` is a line about a turn's progress: a mention's (waiting,
 * late, trying again), or a task's cut-off turn run again by itself. Never an
 * answer or how a turn ended.
 */
const progressLine = (row: SQL) => sql`(
  (${row}.kind = 'conversation_reply'
    AND starts_with(${row}.dedupe_key, ${MENTION_RETRY_NOTICE_KEY_PREFIX})
    AND NOT starts_with(${row}.dedupe_key, ${FOLLOW_UP_LINE_PREFIX}))
  OR (${row}.kind = 'failure_notice' AND ${row}.body ->> 'progress_only' IS NOT NULL))`;

/**
 * Whether a muted thread, and one told of no turns, takes row `row` whatever
 * else it keeps back: the cleanup's line, the one for a turn a shutdown could
 * not save, the one for a session held for a person (unsaved-drain-notice.ts),
 * or the ones telling that a wait goes no further (wait-notices.ts).
 */
export const passesMute = (row: SQL) => sql`(${cleanupNoticeRow(row)} OR (
  ${row}.kind = 'failure_notice'
  AND starts_with(${row}.dedupe_key, ${sqlLiterals([WAIT_TOLD_KEY_PREFIX])})) OR (
  ${row}.kind = 'model_notice'
  AND (starts_with(${row}.dedupe_key, ${sqlLiterals([UNSAVED_DRAIN_NOTICE_KEY_PREFIX])})
    OR starts_with(${row}.dedupe_key, ${sqlLiterals([DRAIN_HELD_NOTICE_KEY_PREFIX])}))))`;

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
 * A mention's progress line its thread's mute keeps from going. A task's
 * thread is held back by its link (`mutedWorkTakes`).
 */
const mutedMentionLine = (row: SQL) => sql`(
  ${row}.kind = 'conversation_reply' AND ${progressLine(row)} AND (EXISTS (
    SELECT 1 FROM conversation_turns mt
    JOIN conversation_topics mp ON mp.id = mt.topic_id
    WHERE mt.id = ${row}.conversation_turn_id AND mp.muted_at IS NOT NULL)
  OR EXISTS (
    SELECT 1 FROM session_links ml
    WHERE ml.installation_id = ${row}.installation_id
      AND ml.channel_id = ${row}.channel_id
      AND ml.thread_id = ${row}.thread_ts
      AND ml.muted AND ml.revoked_at IS NULL AND ml.closed_at IS NULL)))`;

/**
 * What the mute or the hiding of its thread makes of claimed row `id` as its
 * send begins: false when it does not go now (dropped, or waiting for the
 * line it closes), the post to edit when it closes a line, undefined when
 * neither has a say.
 */
export async function beginMuted(
  tx: Database,
  id: string,
  row: { progressKey: string | null; dedupeKey: string },
): Promise<false | { ts: string; reposted: boolean } | undefined> {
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
  // The new words or the removal of a mention's line: its post once Slack has
  // it. A mute writes the line's close after it, which overtakes the words.
  if (
    row.progressKey?.startsWith(MENTION_RETRY_NOTICE_KEY_PREFIX) &&
    !row.dedupeKey.startsWith(CLOSED_LINE_KEY_PREFIX)
  ) {
    const [line] = await tx
      .select({ status: t.status, ts: t.slackTs })
      .from(t)
      .where(eq(t.dedupeKey, row.progressKey));
    if (line?.status === "pending" || line?.status === "sending") {
      return later();
    }
    if (line?.status !== "sent" || line.ts === null) return drop();
    return { ts: line.ts, reposted: true };
  }
  // A mute since the line was written: it does not go.
  const [muted] = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT o.id FROM slack_outbox o
      WHERE o.id = ${id}::uuid AND ${mutedMentionLine(sql.raw("o"))}`),
  );
  if (muted !== undefined) return drop();
  if (
    row.progressKey === null ||
    !row.dedupeKey.startsWith(CLOSED_LINE_KEY_PREFIX)
  ) {
    return undefined;
  }
  // Unmuted before it went: the line it closes is left as it is. Deleted, so
  // that muting again writes it again.
  const [still] = rowsOf<{ id: string }>(
    await tx.execute(sql`
      SELECT o.id FROM slack_outbox o
      WHERE o.id = ${id}::uuid AND (EXISTS (
        SELECT 1 FROM conversation_topics mp
        WHERE mp.agent_id = o.agent_id AND mp.slack_channel_id = o.channel_id
          AND mp.slack_thread_ts = o.thread_ts AND mp.muted_at IS NOT NULL)
      OR EXISTS (
        SELECT 1 FROM session_links ml
        WHERE ml.installation_id = o.installation_id
          AND ml.channel_id = o.channel_id AND ml.thread_id = o.thread_ts
          AND ml.muted AND ml.revoked_at IS NULL))`),
  );
  if (still === undefined) {
    await tx.delete(t).where(eq(t.id, id));
    return false;
  }
  // The close of a muted thread's progress line or message: an edit of that
  // post once Slack has it, and never a post of its own.
  const message = row.progressKey.startsWith("progress:");
  const [line] = await tx
    .select({ status: t.status, ts: t.slackTs })
    .from(t)
    .where(
      message
        ? and(
            eq(t.progressKey, row.progressKey),
            ne(t.id, id),
            inArray(t.status, ["sending", "sent"]),
          )
        : eq(t.dedupeKey, row.progressKey),
    )
    // Of a message's updates, one on its way first.
    .orderBy(sql`${t.status} <> 'sending'`)
    .limit(1);
  if (line?.status === "pending" || line?.status === "sending") return later();
  if (line?.status !== "sent" || line.ts === null) return drop();
  // A message is edited as its own updates are.
  return message ? undefined : { ts: line.ts, reposted: true };
}

/**
 * The mention input's progress lines with a post of their own that is out, or
 * may still go. One that changed another's words has none.
 */
const mentionLinesUp = (db: Database, inputId: string) =>
  db
    .select()
    .from(slackOutbox)
    .where(
      and(
        inArray(
          slackOutbox.dedupeKey,
          [
            MENTION_WAIT_NOTICE_KEY_PREFIX,
            MENTION_LATE_NOTICE_KEY_PREFIX,
            MENTION_RETRY_NOTICE_KEY_PREFIX,
          ].map((prefix) => `${prefix}${inputId}`),
        ),
        isNull(slackOutbox.progressKey),
        inArray(slackOutbox.status, ["pending", "sending", "sent"]),
      ),
    );

/**
 * The key of the mention input's line whose words the next one takes over, so
 * a thread has one: none where a mute closed it, or it was taken down.
 */
export async function mentionLineToChange(
  db: Database,
  inputId: string,
): Promise<string | null> {
  const [line] = await mentionLinesUp(db, inputId);
  if (line === undefined) return null;
  const [ended] = await db
    .select({ id: slackOutbox.id })
    .from(slackOutbox)
    .where(
      inArray(slackOutbox.dedupeKey, [
        `${CLOSED_LINE_KEY_PREFIX}${line.id}`,
        `${REMOVED_LINE_KEY_PREFIX}${line.id}`,
      ]),
    );
  return ended === undefined ? line.dedupeKey : null;
}

/**
 * Takes down the progress lines of the mention input, once it waits no more:
 * none is left beside its answer, or promising one that will not come. Each is
 * a row of its own, so a delete Slack refuses changes nothing else. Its text is
 * what an older sender, which edits instead, leaves on the post.
 */
export async function removeMentionLines(
  db: Database,
  inputId: string,
): Promise<void> {
  for (const line of await mentionLinesUp(db, inputId)) {
    const locale = (line.body as { locale?: UserLocale }).locale;
    await db
      .insert(slackOutbox)
      .values({
        ...rowOf({
          workspaceId: line.workspaceId,
          agentId: line.agentId,
          appId: line.slackAppId,
          installationId: line.installationId,
          kind: "progress",
          channelId: line.channelId,
          threadTs: line.threadTs,
          surfaceUserId: null,
          sessionLinkId: null,
          sessionId: null,
          body: {
            ...asWerftNotice({
              ...slackNoticeSaid(locale ?? DEFAULT_USER_LOCALE, {
                message: "mentionExpiredShort",
              }),
              locale: locale ?? DEFAULT_USER_LOCALE,
            }),
            remove_post: true,
          },
          progressKey: line.dedupeKey,
          dedupeKey: `${REMOVED_LINE_KEY_PREFIX}${line.id}`,
          sources: line.sources,
        }),
        id: randomUUID(),
      })
      .onConflictDoNothing({ target: slackOutbox.dedupeKey });
  }
}

/**
 * Edits the thread's progress lines that are out, or may still go, into one
 * saying the guidance stops here, so none is left promising what a muted
 * thread will not get: its mentions' lines and, with `link` (a task's thread
 * muted), the task's run-again lines and its progress message. Each edit is a
 * `progress` row keyed by what it edits; a line that never reached Slack
 * takes none (see the send's begin).
 */
export async function closeProgressLines(
  tx: Database,
  thread: { agentId: string; channelId: string; threadTs: string },
  link?: { id: string; sessionId: string },
): Promise<void> {
  // By the lines' own keys and the link's indexes: no walk of the thread's
  // rows, which no index serves.
  const mentionKeys = sql`ARRAY(
    SELECT k.prefix || q.input_id::text
    FROM conversation_topics p
    JOIN conversation_turn_queue q ON q.topic_id = p.id
    CROSS JOIN (VALUES (${MENTION_RETRY_NOTICE_KEY_PREFIX}::text),
      (${MENTION_WAIT_NOTICE_KEY_PREFIX}),
      (${MENTION_LATE_NOTICE_KEY_PREFIX})) k (prefix)
    WHERE p.agent_id = ${thread.agentId}::uuid
      AND p.slack_channel_id = ${thread.channelId}
      AND p.slack_thread_ts = ${thread.threadTs})`;
  const ofLink =
    link === undefined
      ? sql``
      : sql`OR (o.session_id = ${link.sessionId}::uuid
          AND o.session_link_id = ${link.id}::uuid AND o.progress_key IS NULL)
        -- Of a message's updates, only the last: one close edits the post.
        OR o.id = (SELECT m.id FROM slack_outbox m
          JOIN session_links ml ON ml.id = ${link.id}::uuid
          WHERE m.installation_id = ml.installation_id
            AND m.progress_key = 'progress:' || ml.id
            AND m.status IN ('pending', 'sending', 'sent')
            AND NOT starts_with(m.dedupe_key, ${CLOSED_LINE_KEY_PREFIX})
          ORDER BY m.seq DESC LIMIT 1)`;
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
      SELECT o.id, coalesce(o.progress_key, o.dedupe_key) AS edits,
        o.workspace_id, o.agent_id, o.slack_app_id AS app_id,
        o.installation_id, o.channel_id, o.thread_ts, o.sources,
        o.body ->> 'locale' AS locale
      FROM slack_outbox o
      WHERE ((o.dedupe_key = ANY (${mentionKeys}) AND o.progress_key IS NULL)
          ${ofLink})
        AND (o.progress_key IS NOT NULL OR ${progressLine(sql.raw("o"))})
        AND o.status IN ('pending', 'sending', 'sent')`),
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
