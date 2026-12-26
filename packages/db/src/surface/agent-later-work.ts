import { sql } from "drizzle-orm";
import { transactionWithBindingRetry } from "../control-shared.ts";
import { dropFollowUpsOfAgent } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import { endRoutinesOfAgent, lockRoutinesOfAgent } from "../routines/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { endWaitsOfAgent } from "../waits/index.ts";

type AgentRef = { workspaceId: string; agentId: string };

/**
 * What an agent would do later on its own, ended with it: its routines, its
 * reminders and what it watches for. `lock` before its sessions and its row;
 * `end` under its row and before any outbox or buffer row, as
 * `dropFollowUpsOfAgent` asks.
 */
export const agentLaterWork = {
  lock: (tx: Database, { agentId }: AgentRef) =>
    lockRoutinesOfAgent(tx, agentId),
  /** Answers the routines ended. */
  async end(tx: Database, agent: AgentRef): Promise<string[]> {
    const routineIds = await endRoutinesOfAgent(tx, agent.agentId);
    await dropFollowUpsOfAgent(tx, agent, "agent_stopped");
    await endWaitsOfAgent(tx, agent);
    return routineIds;
  },
};

/**
 * Ends the later work of agents deleted before their deletion ended it.
 * Answers how many agents had any.
 */
export async function endLaterWorkOfDeletedAgents(
  db: Database,
): Promise<number> {
  const left = rowsOf<{ workspace_id: string; id: string }>(
    await db.execute(sql`
      SELECT a.workspace_id::text AS workspace_id, a.id::text AS id
      FROM agents a
      WHERE a.deleted_at IS NOT NULL AND (
        EXISTS (SELECT 1 FROM routines r
          WHERE r.agent_id = a.id AND r.state IN ('on', 'paused'))
        OR EXISTS (SELECT 1 FROM conversation_follow_ups f
          WHERE f.agent_id = a.id AND f.state IN ('pending', 'held'))
        OR EXISTS (SELECT 1 FROM agent_waits w
          WHERE w.agent_id = a.id AND w.state <> 'ended'))
      ORDER BY a.id`),
  );
  for (const { workspace_id: workspaceId, id: agentId } of left) {
    await transactionWithBindingRetry(db, async (tx) => {
      const agent = { workspaceId, agentId };
      await agentLaterWork.lock(tx, agent);
      await tx.execute(
        sql`SELECT 1 FROM agents WHERE id = ${agentId}::uuid FOR UPDATE`,
      );
      await agentLaterWork.end(tx, agent);
    });
  }
  return left.length;
}
