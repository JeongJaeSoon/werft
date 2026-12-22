// What a muted thread still takes and what it does not, in one place: a
// mention's thread has its progress lines kept back, a task's thread only
// lets through how the work failed and what waits on a person.
import { randomUUID } from "node:crypto";
import {
  DEFAULT_USER_LOCALE,
  slackNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  asWerftNotice,
  type StoredSourceSet,
  UNSAVED_DRAIN_NOTICE_KEY_PREFIX,
} from "@werft-ai/platform";
import { eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { slackOutbox } from "../schema.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { rowsOf } from "../statement-rows.ts";
import { MENTION_RETRY_NOTICE_KEY_PREFIX } from "./ports/mentions-waiting.ts";
import { cleanupNoticeRow } from "./session-cleanup-notice.ts";
import { rowOf } from "./slack-outbox-entry.ts";
import { released } from "./slack-shared.ts";

// The follow-up's cancellation line shares the prefix and is no progress line.
const FOLLOW_UP_CANCELLED_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}follow-up-cancelled:`;
/** The dedupe key prefix of the edit that ends a muted thread's progress line. */
const CLOSED_LINE_KEY_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}closed:`;

/**
 * Outbox row `row` is a line about a turn's progress: a mention's (waiting,
 * late, picked up, trying again), or a task's cut-off turn run again by
 * itself. Never an answer or how a turn ended.
 */
const progressLine = (row: SQL) => sql`(
  (${row}.kind = 'conversation_reply'
    AND starts_with(${row}.dedupe_key, ${MENTION_RETRY_NOTICE_KEY_PREFIX})
    AND NOT starts_with(${row}.dedupe_key, ${FOLLOW_UP_CANCELLED_PREFIX}))
  OR (${row}.kind = 'failure_notice' AND ${row}.body ->> 'progress_only' IS NOT NULL))`;

/**
 * Whether a muted thread, and one told of no turns, takes row `row` whatever
 * else it keeps back: the cleanup's line, or the one for a turn a shutdown
 * could not save (unsaved-drain-notice.ts).
 */
export const passesMute = (row: SQL) => sql`(${cleanupNoticeRow(row)} OR (
  ${row}.kind = 'model_notice'
  AND starts_with(${row}.dedupe_key, ${sqlLiterals([UNSAVED_DRAIN_NOTICE_KEY_PREFIX])})))`;

/**
 * The other rows of a task's thread that a mute does not keep back: a turn
 * that failed or ended unknown, a card asking for an approval or an answer,
 * and the line saying a person is needed where no card asks. A turn whose
 * work a shutdown could not save is told by that line (`passesMute`), not by
 * its failure too.
 */
export const mutedWorkTakes = (row: SQL) => sql`(
  ${row}.kind = 'input_notice'
  OR (${row}.kind = 'failure_notice'
    AND (${row}.dedupe_key LIKE 'needs_person:%'
      OR (${row}.dedupe_key LIKE 'failure:%'
        AND ${row}.body ->> 'progress_only' IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM slack_outbox ud
          WHERE ud.session_link_id = ${row}.session_link_id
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
 * What the mute of its thread makes of claimed row `id` as its send begins:
 * false when it does not go now (dropped, or waiting for the line it closes),
 * the post to edit when it closes a line, undefined when the mute has no say.
 */
export async function beginMuted(
  tx: Database,
  id: string,
  row: { progressKey: string | null; dedupeKey: string },
): Promise<false | { ts: string; reposted: boolean } | undefined> {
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
  // The close of a muted thread's progress line: an edit of that post once
  // Slack has it, and never a post of its own.
  const [line] = await tx
    .select({ status: t.status, ts: t.slackTs })
    .from(t)
    .where(eq(t.dedupeKey, row.progressKey));
  if (line?.status === "pending" || line?.status === "sending") {
    return update({ nextAttemptAt: sql`now() + interval '1 second'` });
  }
  if (line?.status !== "sent" || line.ts === null) return drop();
  return { ts: line.ts, reposted: true };
}

/**
 * Edits the thread's progress lines that are out, or may still go, into one
 * saying they end here, so none is left promising what a muted thread will
 * not get. Each edit is a `progress` row keyed by the line's own dedupe key;
 * a line that never reached Slack takes none (see the send's begin).
 */
export async function closeProgressLines(
  tx: Database,
  thread: { agentId: string; channelId: string; threadTs: string },
): Promise<void> {
  const lines = rowsOf<{
    id: string;
    dedupe_key: string;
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
      SELECT o.id, o.dedupe_key, o.workspace_id, o.agent_id,
        o.slack_app_id AS app_id, o.installation_id, o.channel_id,
        o.thread_ts, o.sources, o.body ->> 'locale' AS locale
      FROM slack_outbox o
      WHERE o.agent_id = ${thread.agentId}::uuid
        AND o.channel_id = ${thread.channelId}
        AND o.thread_ts = ${thread.threadTs}
        AND ${progressLine(sql.raw("o"))}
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
            text: slackNoticeText(locale, { message: "mentionMuted" }),
            locale,
          }),
          progressKey: line.dedupe_key,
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
