import type {
  ConversationJudgmentId,
  TaskProposalStartResult,
} from "@werft-ai/contracts";
import type { JudgmentAnswerStore } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { tallyStaleTurn } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/**
 * What came of a reply judged as starting its thread's proposal, on its
 * record: written once, so a pass that runs again changes nothing.
 */
export async function recordProposalStart(
  db: Database,
  judgmentId: ConversationJudgmentId,
  result: TaskProposalStartResult,
): Promise<void> {
  await db.execute(sql`
    UPDATE conversation_judgments SET start_result = ${result}
    WHERE id = ${judgmentId}::uuid AND task_reply_kind = 'start'
      AND start_result IS NULL`);
}

/**
 * What became of M1's judgments that spoke, on their records: each written
 * once, so a pass that runs again changes nothing.
 */
export function createPostgresJudgmentAnswers(
  db: Database,
): JudgmentAnswerStore {
  return {
    async notStarted(judgmentId, answer) {
      await db.execute(sql`
        UPDATE conversation_judgments SET answer = ${answer}
        WHERE id = ${judgmentId}::uuid AND target_ts IS NOT NULL
          AND turn_id IS NULL AND answer IS NULL`);
    },

    async ended(turnId, stale) {
      // Written and never queued: its writer died in between, so its answer
      // never started, and its judgment goes on with it (`resumeAnswers`).
      const lost = rowsOf(
        await db.execute(sql`
          UPDATE conversation_judgments j
          SET turn_id = NULL, answer_due_at = now()
          WHERE j.turn_id = ${turnId}::uuid AND j.answer IS NULL
            AND j.answer_due_at IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM conversation_turn_queue q
              WHERE q.turn_id = j.turn_id)
          RETURNING j.id`),
      );
      if (lost.length > 0) return false;
      // Read off the ended turn: its decision, or the refusal its permit
      // kept. A turn a delete voided answered nothing. One dropped unrun
      // is counted with the write, so once.
      return db.transaction(async (tx) => {
        const [written] = rowsOf<{
          workspace_id: string;
          agent_id: string;
          slack_team_id: string;
          slack_channel_id: string;
        }>(
          await tx.execute(sql`
            UPDATE conversation_judgments j SET answer = CASE
                WHEN t.state = 'decided' AND t.decision = 'reply' THEN 'replied'
                WHEN t.state = 'decided' THEN 'no_reply'
                WHEN t.state = 'voided_by_delete' THEN 'source_deleted'
                WHEN p.refusal = 'budget' THEN 'budget_refused'
                ELSE 'no_decision'
              END
            FROM conversation_turns t
            LEFT JOIN conversation_turn_permits p ON p.turn_id = t.id
            WHERE t.id = ${turnId}::uuid AND j.turn_id = t.id
              AND t.state <> 'running' AND j.answer IS NULL
            RETURNING j.workspace_id, j.agent_id, j.slack_team_id,
              j.slack_channel_id`),
        );
        if (written === undefined) return false;
        if (stale) {
          await tallyStaleTurn(tx, {
            workspaceId: written.workspace_id,
            agentId: written.agent_id,
            teamId: written.slack_team_id,
            channelId: written.slack_channel_id,
          });
        }
        return true;
      });
    },
  };
}
