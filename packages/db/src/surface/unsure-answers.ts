import { TURN_EMERGENCY_STOPPED_REASON } from "@werft-ai/contracts";
import type { UnsureAnswer, UnsureAnswerStore } from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { answerTooLateAt } from "./answer-resumes.ts";
import { stopEndsRetry } from "./emergency-stop-hold.ts";
import { conversationScopeOf } from "./slack-owner-prompts.ts";
import { touchSlackThreadStatus } from "./slack-thread-status.ts";
import { SLACK_OUTBOX_UNCONFIRMED } from "./unsure-answer-marks.ts";

/** Whether the agent is in use in the channel of the outbox row (alias `o`). */
const channelInUse = sql`EXISTS (
  SELECT 1 FROM surface_bindings b
  WHERE b.agent_id = o.agent_id AND b.surface = 'slack'
    AND b.installation_id = o.installation_id
    AND b.external_surface_id = o.channel_id
    AND b.revoked_at IS NULL AND b.status = 'ready' AND b.mode = 'on')`;

/** Whether no emergency stop gave the answer up (alias `j`, its judgment). */
const notGivenUp = sql`j.answer_resume IS DISTINCT FROM 'stopped'`;

/**
 * Whether the thread of outbox row `row`, a session's answer, is still to be
 * told that nobody can say whether Slack holds it. One at a DM's top from
 * before the guard is not: its notice could stand nowhere a DM takes.
 */
export const replyUntold = (row: SQL) => sql`(${row}.kind = 'reply'
  AND ${row}.status = 'uncertain' AND ${row}.session_id IS NOT NULL
  AND NOT (${row}.channel_id LIKE 'D%' AND ${row}.thread_ts = '')
  AND NOT EXISTS (SELECT 1 FROM slack_outbox n
    WHERE n.dedupe_key = 'uncertain:' || ${row}.id))`;

/** What each due row `o` of installation `i` is looked up by. */
const LOOKED_UP = sql`o.id AS "outboxId", o.attempts,
  o.workspace_id AS "workspaceId", o.slack_app_id AS "appId",
  i.bot_user_id AS "botUserId", o.channel_id AS "channelId",
  o.thread_ts AS "threadTs", o.created_at AS "queuedAt"`;
const DUE = sql`o.status = 'uncertain'
  AND o.error_code IS DISTINCT FROM ${SLACK_OUTBOX_UNCONFIRMED}
  AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= now())`;

/** The answers in the outbox that ended `uncertain`. */
export function createPostgresUnsureAnswerStore(
  db: Database,
): UnsureAnswerStore {
  /** The row as it was read: one sent again since is another send's. */
  const still = (answer: UnsureAnswer) => sql`
    o.id = ${answer.outboxId}::uuid AND o.status = 'uncertain'
      AND o.attempts = ${answer.attempts}`;
  const read = async (query: SQL): Promise<UnsureAnswer[]> =>
    rowsOf<Omit<UnsureAnswer, "queuedAt"> & { queuedAt: Date | string }>(
      await db.execute(query),
    ).map((row) => ({ ...row, queuedAt: new Date(row.queuedAt) }));
  return {
    async due(limit) {
      const unasked = await read(sql`
        SELECT ${LOOKED_UP}, ${answerTooLateAt(sql`j.target_ts`)} <= now() AS late
        FROM slack_outbox o
        JOIN conversation_judgments j ON j.turn_id = o.conversation_turn_id
        JOIN slack_installations i ON i.id = o.installation_id
        WHERE ${DUE} AND o.kind = 'conversation_reply' AND ${notGivenUp}
          -- One of long ago is not looked at.
          AND o.created_at > now() - interval '1 hour'
        ORDER BY o.seq LIMIT ${limit}`);
      const replies = await read(sql`
        SELECT ${LOOKED_UP},
          o.created_at <= now() - interval '15 minutes' AS late,
          json_build_object('body', o.body,
            'conversationScope', ${conversationScopeOf(sql`o.session_id`, sql`o.installation_id`)},
            'known', ARRAY(SELECT k.slack_ts FROM slack_outbox k
              WHERE k.channel_id = o.channel_id AND k.thread_ts = o.thread_ts
                AND k.slack_ts IS NOT NULL),
            'others', coalesce((SELECT json_agg(m.body) FROM slack_outbox m
              WHERE m.channel_id = o.channel_id AND m.thread_ts = o.thread_ts
                AND m.id <> o.id AND m.slack_ts IS NULL
                AND m.kind IN ('reply', 'conversation_reply')
                AND (m.status IN ('sending', 'uncertain')
                  OR m.error_code = 'missing_ts')), '[]'::json)) AS reply
        FROM slack_outbox o
        JOIN slack_installations i ON i.id = o.installation_id
        WHERE ${DUE} AND ${replyUntold(sql.raw("o"))}
        ORDER BY o.seq LIMIT ${limit}`);
      return [...unasked, ...replies];
    },

    async settle(answer, found) {
      await db.transaction(async (tx) => {
        if (answer.reply !== undefined) {
          const ends =
            found === "not_sent" && (await stopEndsRetry(tx, answer.outboxId));
          const [settled] = rowsOf<{ session_id: string }>(
            await tx.execute(
              typeof found === "object"
                ? sql`
                  UPDATE slack_outbox o SET status = 'sent',
                    slack_ts = ${found.ts}, error_code = NULL
                  WHERE ${still(answer)} AND NOT EXISTS (
                    SELECT 1 FROM slack_outbox k
                    WHERE k.channel_id = o.channel_id AND k.slack_ts = ${found.ts})
                  RETURNING o.session_id`
                : sql`
                  UPDATE slack_outbox o SET
                    status = ${ends ? "failed" : found === "not_sent" ? "pending" : "uncertain"},
                    error_code = ${ends ? TURN_EMERGENCY_STOPPED_REASON : found === "not_sent" ? "not_in_slack" : SLACK_OUTBOX_UNCONFIRMED},
                    next_attempt_at = NULL
                  WHERE ${still(answer)}
                  RETURNING o.session_id`,
            ),
          );
          if (settled !== undefined && typeof found === "object") {
            await touchSlackThreadStatus(tx, settled.session_id);
          }
          return;
        }
        // The judgment before its post, as an emergency stop takes them: a
        // stop under way is waited for, and one after finds the post pending.
        const [judgment] = rowsOf<{ id: string; in_use: boolean }>(
          await tx.execute(sql`
            SELECT j.id, ${channelInUse} AS in_use
            FROM conversation_judgments j
            JOIN slack_outbox o ON o.conversation_turn_id = j.turn_id
            WHERE o.id = ${answer.outboxId}::uuid AND ${notGivenUp}
            FOR UPDATE OF j`),
        );
        if (judgment === undefined) return;
        const again = found === "not_sent" && judgment.in_use;
        const settled = rowsOf(
          await tx.execute(sql`
            UPDATE slack_outbox o SET
              status = ${again ? "pending" : "uncertain"},
              error_code = ${again ? "not_in_slack" : SLACK_OUTBOX_UNCONFIRMED},
              next_attempt_at = NULL
            WHERE ${still(answer)}
            RETURNING o.id`),
        );
        if (settled.length === 0) return;
        await tx.execute(sql`
          UPDATE conversation_judgments
          SET answer_resume = ${again ? "sent_again" : "unconfirmed"}
          WHERE id = ${judgment.id}::uuid`);
      });
    },

    async putOff(answer, ms) {
      await db.execute(sql`
        UPDATE slack_outbox o
        SET next_attempt_at = now() + make_interval(secs => ${ms / 1000})
        WHERE ${still(answer)}`);
    },
  };
}
