import { TURN_AGENT_DELETED_REASON } from "@werft-ai/contracts";
import {
  type Principal,
  REQUEST_CANCELLED_BY_AGENT_DELETION,
} from "@werft-ai/platform";
import { and, eq, isNotNull } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { cancelWaitingRequests } from "../sessions/index.ts";
import { stopAgentSessions } from "../surface/index.ts";

/**
 * What an agent would do later on its own, and what it remembers, which other
 * domains hold.
 */
export type AgentLaterWork = {
  /** Before the agent's sessions and its row. */
  lock(
    tx: Database,
    agent: { workspaceId: string; agentId: string },
  ): Promise<void>;
  /**
   * Under the agent's row, deleted by then; answers the routines it ended
   * and how many memory files it deleted.
   */
  end(
    tx: Database,
    agent: { workspaceId: string; agentId: string },
  ): Promise<{ routineIds: string[]; memoryFiles: number }>;
};

/** A deleted agent's row with this id; any other id answers false. */
export async function agentDeleted(
  db: Database,
  workspaceId: string,
  agentId: string,
): Promise<boolean> {
  if (!UUID.test(agentId) || !UUID.test(workspaceId)) return false;
  const [row] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(
        eq(agents.id, agentId.toLowerCase()),
        eq(agents.workspaceId, workspaceId),
        isNotNull(agents.deletedAt),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Ends what runs or waits in the sessions of an agent being deleted. `lock`
 * takes the agent's row between the two passes: an input holds its session
 * and then reads the agent.
 */
export async function stopForDeletion<T>(
  tx: Database,
  input: { principal: Principal; workspaceId: string; agentId: string },
  attempt: number,
  lock: () => Promise<T | null>,
) {
  const now = await dbNow(tx);
  const stop = (skip: string[]) =>
    stopAgentSessions(
      tx,
      { workspaceId: input.workspaceId, agentId: input.agentId },
      { now, attempt, cause: TURN_AGENT_DELETED_REASON, skip },
    );
  const first = await stop([]);
  const agent = await lock();
  // Thrown, so what was stopped above is not.
  if (!agent) throw new Error(`agent ${input.agentId} vanished in its tx`);
  // A session made as the first were stopped, before the agent's row.
  const late = await stop(first.ids);
  return {
    agent,
    stopped: {
      sessions: first.sessions + late.sessions,
      turns: first.turns + late.turns,
    },
    cancelledRequests: await cancelWaitingRequests(tx, {
      sessionIds: [...first.ids, ...late.ids],
      now,
      principal: input.principal,
      reason: REQUEST_CANCELLED_BY_AGENT_DELETION,
    }),
  };
}
