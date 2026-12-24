import type { UnsureAnswer, UnsureAnswerStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { answerTooLateAt } from "./answer-resumes.ts";

/** An answer's row once Slack could not be asked whether it holds it. */
export const SLACK_OUTBOX_UNCONFIRMED = "unconfirmed";

/** The unasked answers in the outbox that ended `uncertain`. */
export function createPostgresUnsureAnswerStore(
  db: Database,
): UnsureAnswerStore {
  /** The row as it was read: one sent again since is another send's. */
  const still = (answer: UnsureAnswer) => sql`
    o.id = ${answer.outboxId}::uuid AND o.status = 'uncertain'
      AND o.attempts = ${answer.attempts}`;
  return {
    async due(limit) {
      const rows = rowsOf<
        Omit<UnsureAnswer, "queuedAt"> & { queuedAt: Date | string }
      >(
        await db.execute(sql`
          SELECT o.id AS "outboxId", o.attempts,
            o.workspace_id AS "workspaceId", o.slack_app_id AS "appId",
            i.bot_user_id AS "botUserId", o.channel_id AS "channelId",
            o.thread_ts AS "threadTs", o.created_at AS "queuedAt",
            ${answerTooLateAt(sql`j.target_ts`)} <= now() AS late
          FROM slack_outbox o
          JOIN conversation_judgments j ON j.turn_id = o.conversation_turn_id
          JOIN slack_installations i ON i.id = o.installation_id
          WHERE o.status = 'uncertain' AND o.kind = 'conversation_reply'
            AND o.error_code IS DISTINCT FROM ${SLACK_OUTBOX_UNCONFIRMED}
            -- One of long ago is not looked at.
            AND o.created_at > now() - interval '1 hour'
            AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= now())
          ORDER BY o.seq LIMIT ${limit}`),
      );
      return rows.map((row) => ({ ...row, queuedAt: new Date(row.queuedAt) }));
    },

    async settle(answer, found) {
      await db.execute(sql`
        WITH settled AS (
          UPDATE slack_outbox o SET
            status = ${found === "not_sent" ? "pending" : "uncertain"},
            error_code = ${found === "not_sent" ? "not_in_slack" : SLACK_OUTBOX_UNCONFIRMED},
            next_attempt_at = NULL
          WHERE ${still(answer)}
          RETURNING o.conversation_turn_id)
        UPDATE conversation_judgments j
        SET answer_resume = ${found === "not_sent" ? "sent_again" : "unconfirmed"}
        FROM settled WHERE j.turn_id = settled.conversation_turn_id`);
    },

    async putOff(answer, ms) {
      await db.execute(sql`
        UPDATE slack_outbox o
        SET next_attempt_at = now() + make_interval(secs => ${ms / 1000})
        WHERE ${still(answer)}`);
    },
  };
}
