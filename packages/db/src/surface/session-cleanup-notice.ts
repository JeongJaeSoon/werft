import { randomUUID } from "node:crypto";
import {
  cleanupNoticeSaid,
  DEFAULT_USER_LOCALE,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import { surfaceOutboxSaid } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { slackOutbox } from "../schema.ts";
import type { SessionCleanupNotices } from "../sessions/index.ts";
import { wakeSlack } from "../slack-wake.ts";
import { sqlLiterals } from "../sql-literals.ts";
import { sessionNoticeThread } from "./action-notices.ts";
import { emergencyStopHolds } from "./emergency-stop-hold.ts";
import { unusedDeletions } from "./unused-deletions.ts";
import { unusedHeard } from "./unused-heard.ts";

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
 * Whether outbox row `row` is that line. A muted thread, and one told of no
 * turns, still takes it: the session is deleted whether or not its thread
 * hears of its work, and nobody there would learn of it otherwise. No other
 * row of its kind is one. The prefix is compared as it is spelled: in a LIKE
 * its underscores would each stand for any character. The line the thread of a
 * session being deleted is told of a post there (adapters
 * slack-hidden-work.ts) is one too, by its key.
 */
export const cleanupNoticeRow = (row: SQL) => sql`(
  ${row}.kind = 'failure_notice'
  AND starts_with(${row}.dedupe_key, ${sqlLiterals([SESSION_CLEANUP_NOTICE_KEY_PREFIX])}))`;

/**
 * Slack's part in the cleanup. The line goes to the session's open thread,
 * else the one closed last; a session with no thread left, or only revoked
 * ones, has none to tell. A line that ended any way but sent, or is gone,
 * failed.
 */
export const slackSessionCleanupNotices: SessionCleanupNotices = {
  held: async (tx, sessionId) =>
    (await emergencyStopHolds(tx, sessionId)) &&
    (await sessionNoticeThread(tx, sessionId, "any")) !== undefined,

  heard: unusedHeard,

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
      ...surfaceOutboxSaid({
        kind: "failure_notice",
        body: {
          ...cleanupNoticeSaid(locale, {
            own: link.channelId.startsWith("D"),
            idleDays: notice.idleDays,
            deleteAfter: notice.deleteAfter,
          }),
          locale,
        },
      }),
      channelId: link.channelId,
      threadTs: link.threadTs,
      slackUserId: null,
      sessionId: notice.sessionId,
      sessionLinkId: link.id,
      dedupeKey: cleanupNoticeKey(sql`${notice.noticeId}`),
    });
    await wakeSlack(tx, "outbox");
    return true;
  },

  booked: (tx, sessionId) => unusedDeletions.booked(tx, sessionId),
  letGo: (tx, sessionId) => unusedDeletions.letGo(tx, sessionId),

  outcome(noticeId) {
    return sql`(SELECT CASE
        WHEN o.status = 'sent' THEN 'sent'
        WHEN o.status IN ('pending', 'sending') THEN NULL
        WHEN o.status = 'failed'
          AND o.error_code = ${TURN_EMERGENCY_STOPPED_REASON} THEN 'stopped'
        ELSE 'failed' END
      FROM (SELECT 1) one
      LEFT JOIN slack_outbox o
        ON o.dedupe_key = ${cleanupNoticeKey(noticeId)})`;
  },
};
