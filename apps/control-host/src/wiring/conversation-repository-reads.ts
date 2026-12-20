import type { ConversationRuntimeTurn } from "@werft-ai/contracts";
import { activeAgentsMd, type Database } from "@werft-ai/db";
import {
  createConversationReadTools,
  createConversationRepositoryReads,
  createTopicSessionChecks,
} from "@werft-ai/platform";

type RepositoryReadDeps = Parameters<
  typeof createConversationRepositoryReads
>[0];
type ReadToolDeps = Parameters<typeof createConversationReadTools>[0];

/**
 * An agent's repository reads for its own conversation turns: answered by
 * the read tools, and asked by the topic session checks what the turn's
 * agent may read now.
 */
export function wireConversationRepositoryReads(deps: RepositoryReadDeps) {
  const reads = createConversationRepositoryReads(deps);
  return {
    reads,
    readable: (turn: ConversationRuntimeTurn) =>
      reads.readable(turn.scope.workspace_id, turn.scope.agent_id),
  };
}

/**
 * A turn's read tools, answered here: the runtime holds no Slack token. The
 * agent's own turns read its repositories through the GitHub gate. Beside
 * them, what a topic's live session read, in this process's memory, and the
 * agent's instructions a new one starts from.
 */
export function wireConversationReads(
  deps: Omit<RepositoryReadDeps, "store"> &
    Omit<ReadToolDeps, "repositories" | "contexts"> & {
      contexts: ReadToolDeps["contexts"] &
        Parameters<typeof createTopicSessionChecks>[0]["contexts"];
      db: Database;
      logger?: Parameters<typeof createTopicSessionChecks>[0]["logger"];
    },
) {
  const repositories = wireConversationRepositoryReads(deps);
  return {
    topicSessionChecks: createTopicSessionChecks({
      contexts: deps.contexts,
      turns: deps.store,
      repositoryReads: repositories.readable,
      instructions: (turn) =>
        activeAgentsMd(deps.db, turn.scope.workspace_id, turn.scope.agent_id),
      ...(deps.logger === undefined ? {} : { logger: deps.logger }),
    }),
    readTools: createConversationReadTools({
      store: deps.store,
      threads: deps.threads,
      door: deps.door,
      contexts: deps.contexts,
      events: deps.events,
      repositories: repositories.reads,
    }),
  };
}
