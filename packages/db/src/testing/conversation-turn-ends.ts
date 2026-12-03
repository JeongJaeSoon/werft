import type {
  ConversationTurnDecision,
  ConversationTurnId,
} from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";

/** How a running conversation turn ended. */
export type ConversationTurnEnd =
  | {
      state: "decided";
      decision: ConversationTurnDecision;
      reason: string | null;
      /** The agent's answer, kept as its body. */
      answer: string | null;
    }
  | { state: "no_decision" }
  | { state: "voided_by_delete" };

/**
 * Writes a running conversation turn's end, for a test that needs an ended
 * turn and not the path that ends it (the decision tool, the runtime's end).
 * False when the turn is gone or not running.
 */
export async function endedConversationTurn(
  db: Database,
  input: { turnId: ConversationTurnId; end: ConversationTurnEnd },
): Promise<boolean> {
  const end = input.end;
  const decided = end.state === "decided" ? end : null;
  const rows = rowsOf<{ id: string }>(
    await db.execute(sql`
      UPDATE conversation_turns SET
        state = ${end.state},
        decision = ${decided?.decision ?? null},
        decision_reason = ${decided?.reason ?? null},
        answer_text = ${decided?.answer ?? null},
        ended_at = now()
      WHERE id = ${input.turnId}::uuid AND origin = 'm2' AND state = 'running'
      RETURNING id`),
  );
  return rows.length === 1;
}
