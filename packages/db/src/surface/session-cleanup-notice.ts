import { randomUUID } from "node:crypto";
import {
  cleanupNoticeText,
  DEFAULT_USER_LOCALE,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import { UNSAVED_DRAIN_NOTICE_KEY_PREFIX } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { slackOutbox } from "../schema.ts";
import type { SessionCleanupNotices } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { WAIT_TOLD_KEY_PREFIX } from "./wait-notices.ts";

const SESSION_CLEANUP_NOTICE_KEY_PREFIX = "session_cleanup_notice:";

/**
 * The outbox key of the line telling a thread its session is about to be
 * deleted, as SQL: the prefix, then the notice's id. A new id each time a
 * session is told, so one told again after its notice was let go gets a new
 * line. The id is cast to a uuid, so nothing a person wrote can be in a key.
 * The line is written and read back by this one spelling.
 */
const cleanupNoticeKey = (noticeId: SQL) =>
  sql`(${SESSION_CLEANUP_NOTICE_KEY_PREFIX} || (${noticeId})::uuid::text)`;

/**
 * The outbox key of the line telling a thread its session's cleanup was put
 * off: the notice's key and a suffix, so a muted thread takes it too and a
 * deletion is put off with one line.
 */
const cleanupDeferredKey = (noticeId: SQL) =>
  sql`(${cleanupNoticeKey(noticeId)} || ':deferred')`;

/**
 * Whether outbox row `row` is that line. A muted thread, and one told of no
 * turns, still takes it: the session is deleted whether or not its thread
 * hears of its work, and nobody there would learn of it otherwise. No other
 * row of its kind is one. The prefix is compared as it is spelled: in a LIKE
 * its underscores would each stand for any character. The line a hidden
 * session's thread is told of its posts (adapters slack-hidden-work.ts) is
 * one too, by its key.
 */
const cleanupNoticeRow = (row: SQL) => sql`(
  ${row}.kind = 'failure_notice'
  AND starts_with(${row}.dedupe_key, ${sqlLiterals([SESSION_CLEANUP_NOTICE_KEY_PREFIX])}))`;

/**
 * Whether a muted thread takes row `row` all the same: the cleanup's line, the
 * one for a turn a shutdown could not save (unsaved-drain-notice.ts), or the
 * ones telling that a wait goes no further (wait-notices.ts).
 */
export const passesMute = (row: SQL) => sql`(${cleanupNoticeRow(row)} OR (
  ${row}.kind = 'failure_notice'
  AND starts_with(${row}.dedupe_key, ${sqlLiterals([WAIT_TOLD_KEY_PREFIX])})) OR (
  ${row}.kind = 'model_notice'
  AND starts_with(${row}.dedupe_key, ${sqlLiterals([UNSAVED_DRAIN_NOTICE_KEY_PREFIX])})))`;

/**
 * Slack's part in the cleanup. The line goes to the session's open thread,
 * else the one closed last; a session with no thread left, or only revoked
 * ones, has none to tell. A line that ended any way but sent, or is gone,
 * failed.
 */
export const slackSessionCleanupNotices: SessionCleanupNotices = {
  async deferred(tx, notice) {
    const link = await sessionNoticeThread(tx, notice.sessionId, "any");
    if (!link) return false;
    const locale = link.locale ?? DEFAULT_USER_LOCALE;
    await tx.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      slackAppId: link.slackAppId,
      installationId: link.installationId,
      kind: "failure_notice",
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: notice.sessionId,
      sessionLinkId: link.id,
      body: {
        text: SLACK_NOTICE_MESSAGES[locale][
          notice.task ? "cleanupDeferredTask" : "cleanupDeferredSession"
        ],
        locale,
      },
      dedupeKey: cleanupDeferredKey(sql`${notice.noticeId}`),
    });
    await wakeSlack(tx, "outbox");
    return true;
  },

  async tell(tx, notice) {
    const link = await sessionNoticeThread(tx, notice.sessionId, "any");
    if (!link) return false;
    const locale = link.locale ?? DEFAULT_USER_LOCALE;
    await tx.insert(slackOutbox).values({
      id: randomUUID(),
      workspaceId: link.workspaceId,
      agentId: link.agentId,
      slackAppId: link.slackAppId,
      installationId: link.installationId,
      kind: "failure_notice",
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: notice.sessionId,
      sessionLinkId: link.id,
      body: {
        text: cleanupNoticeText(locale, {
          task: notice.task,
          idleDays: notice.idleDays,
          deleteAfter: notice.deleteAfter,
        }),
        locale,
      },
      dedupeKey: cleanupNoticeKey(sql`${notice.noticeId}`),
    });
    await wakeSlack(tx, "outbox");
    return true;
  },

  outcome(noticeId) {
    return sql`(SELECT CASE
        WHEN o.status = 'sent' THEN 'sent'
        WHEN o.status IN ('pending', 'sending') THEN NULL
        ELSE 'failed' END
      FROM (SELECT 1) one
      LEFT JOIN slack_outbox o
        ON o.dedupe_key = ${cleanupNoticeKey(noticeId)})`;
  },
};
