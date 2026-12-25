import type { UnsureAnswer, UnsureAnswerStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { answerTooLateAt } from "./answer-resumes.ts";

/** An answer's row once Slack could not be asked whether it holds it. */
export const SLACK_OUTBOX_UNCONFIRMED = "unconfirmed";

/** Whether the agent is in use in the channel of the outbox row (alias `o`). */
const channelInUse = sql`EXISTS (
  SELECT 1 FROM surface_bindings b
  WHERE b.agent_id = o.agent_id AND b.surface = 'slack'
    AND b.installation_id = o.installation_id
    AND b.external_surface_id = o.channel_id
    AND b.revoked_at IS NULL AND b.status = 'ready' AND b.mode = 'on')`;

/** Whether no emergency stop gave the answer up (alias `j`, its judgment). */
const notGivenUp = sql`j.answer_resume IS DISTINCT FROM 'stopped'`;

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
            AND ${notGivenUp}
            -- One of long ago is not looked at.
            AND o.created_at > now() - interval '1 hour'
            AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= now())
          ORDER BY o.seq LIMIT ${limit}`),
      );
      return rows.map((row) => ({ ...row, queuedAt: new Date(row.queuedAt) }));
    },

    async settle(answer, found) {
      await db.transaction(async (tx) => {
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
