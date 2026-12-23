import { TURN_AGENT_DELETED_REASON } from "@werft-ai/contracts";
import {
  type Principal,
  REQUEST_CANCELLED_BY_AGENT_DELETION,
} from "@werft-ai/platform";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { cancelWaitingRequests } from "../sessions/index.ts";
import { stopAgentSessions } from "../surface/index.ts";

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
