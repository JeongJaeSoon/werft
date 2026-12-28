// Test fixtures only: a conversation turn's rows as a runtime takes it and
// reports it, for what reads them and not the queue itself.
import { randomUUID } from "node:crypto";
import type { ConversationRuntimeTurn } from "@werft-ai/contracts";
import { sql } from "drizzle-orm";
import type { Database } from "../queries.ts";

/** A turn of an existing topic, out to `runtimeId` since `at`. */
export async function turnTaken(
  db: Database,
  turn: Pick<ConversationRuntimeTurn, "turn_id" | "scope">,
  runtimeId: string,
  at: Date,
): Promise<void> {
  const { scope } = turn;
  const taken = sql`${at.toISOString()}::timestamptz`;
  await db.execute(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, requester_kind, requester_id)
    VALUES (${turn.turn_id}::uuid, ${scope.workspace_id}::uuid,
      ${scope.agent_id}::uuid, ${scope.conversation_id}::uuid,
      ${scope.topic_id}::uuid, 'm2', 'running', 'agent', ${scope.agent_id})`);
  await db.execute(sql`
    INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
      state, take_by, take_ms, lease_id, runtime_id, lease_expires_at)
    VALUES (${turn.turn_id}::uuid, ${randomUUID()}::uuid, 1,
      ${scope.topic_id}::uuid, 'leased', ${taken}, 0, ${randomUUID()}::uuid,
      ${runtimeId}::uuid, ${taken} + interval '150 seconds')`);
}

/** Its report recorded in the queue at `at`. */
export async function turnReported(
  db: Database,
  turnId: string,
  completed: boolean,
  at: Date,
): Promise<void> {
  const outcome = completed
    ? { outcome: "completed", text: "answer" }
    : { outcome: "failed", reason: "engine_failed" };
  await db.execute(sql`
    UPDATE conversation_turn_queue
    SET state = 'ended', outcome = ${JSON.stringify(outcome)}::jsonb,
      ended_at = ${at.toISOString()}::timestamptz
    WHERE turn_id = ${turnId}::uuid`);
}
