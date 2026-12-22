import {
  DEFAULT_USER_LOCALE,
  slackNoticeText,
  type UserLocale,
} from "@werft-ai/contracts";
import { asWerftNotice, type StoredSourceSet } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

/** A mention's "trying again" line: one per input, however many tries. */
export const MENTION_RETRY_NOTICE_KEY_PREFIX = "mention_retry_notice:";
// The follow-up's cancellation line shares the prefix and is no progress line.
const FOLLOW_UP_CANCELLED_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}follow-up-cancelled:`;
const CLOSED_PREFIX = `${MENTION_RETRY_NOTICE_KEY_PREFIX}closed:`;

/**
 * Outbox row `row` is a line about a mention's progress (waiting, late,
 * picked up, trying again): never a turn's answer or how it ended.
 */
const progressLine = (row: SQL) => sql`(${row}.kind = 'conversation_reply'
  AND starts_with(${row}.dedupe_key, ${MENTION_RETRY_NOTICE_KEY_PREFIX})
  AND NOT starts_with(${row}.dedupe_key, ${FOLLOW_UP_CANCELLED_PREFIX}))`;

/** The thread of row `row` is muted: its conversation, or its open work. */
const threadMuted = (row: SQL) => sql`(EXISTS (
    SELECT 1 FROM conversation_turns mt
    JOIN conversation_topics mp ON mp.id = mt.topic_id
    WHERE mt.id = ${row}.conversation_turn_id AND mp.muted_at IS NOT NULL)
  OR EXISTS (
    SELECT 1 FROM session_links ml
    WHERE ml.installation_id = ${row}.installation_id
      AND ml.channel_id = ${row}.channel_id
      AND ml.thread_id = ${row}.thread_ts
      AND ml.muted AND ml.revoked_at IS NULL AND ml.closed_at IS NULL))`;

/** A progress line its thread's mute keeps from going. */
export const mutedMentionLine = (row: SQL) =>
  sql`(${progressLine(row)} AND ${threadMuted(row)})`;

/**
 * Edits the thread's progress lines that are out, or may still go, into one
 * saying they end here, so none is left promising what a muted thread will
 * not get. Each edit is a `progress` row keyed by the line's own dedupe key;
 * a line that never reached Slack takes none (see the send's begin).
 */
export async function closeMentionLines(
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
        o.slack_app_id AS app_id,
        o.installation_id, o.channel_id, o.thread_ts, o.sources,
        o.body ->> 'locale' AS locale
      FROM slack_outbox o
      WHERE o.conversation_turn_id IN (
          SELECT t.id FROM conversation_turns t
          JOIN conversation_topics p ON p.id = t.topic_id
          WHERE p.agent_id = ${thread.agentId}::uuid
            AND p.slack_channel_id = ${thread.channelId}
            AND p.slack_thread_ts = ${thread.threadTs})
        AND ${progressLine(sql.raw("o"))}
        AND o.status IN ('pending', 'sending', 'sent')`),
  );
  const outbox = createPostgresSlackOutboxStore(tx);
  for (const line of lines) {
    const locale = line.locale ?? DEFAULT_USER_LOCALE;
    await outbox.enqueue({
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
      // Under the prefix, so it counts as no answer of the turn's.
      dedupeKey: `${CLOSED_PREFIX}${line.id}`,
      // No turn: only a turn's own rows name one.
      sources: line.sources,
    });
  }
}
