import type { ConversationRuntimeTurn } from "@werft-ai/contracts";
import { createConversationRepositoryReads } from "@werft-ai/platform";

/**
 * An agent's repository reads for its own conversation turns: answered by
 * the read tools, and asked by the topic session checks what the turn's
 * agent may read now.
 */
export function wireConversationRepositoryReads(
  deps: Parameters<typeof createConversationRepositoryReads>[0],
) {
  const reads = createConversationRepositoryReads(deps);
  return {
    reads,
    readable: (turn: ConversationRuntimeTurn) =>
      reads.readable(turn.scope.workspace_id, turn.scope.agent_id),
  };
}
