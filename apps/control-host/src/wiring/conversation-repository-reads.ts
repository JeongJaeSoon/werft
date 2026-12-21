import type { ConversationRuntimeTurn } from "@werft-ai/contracts";
import { createPostgresTopicTurnContexts } from "@werft-ai/db";
import {
  createConversationReadTools,
  createConversationRepositoryReads,
  createTopicSessionChecks,
} from "@werft-ai/platform";
import { agentRepositoriesOn } from "./github-agent-context.ts";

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
 * them, what a topic's live session read, in this process's memory.
 */
export function wireConversationReads(
  deps: Omit<RepositoryReadDeps, "store"> &
    Omit<ReadToolDeps, "repositories" | "repositoriesOf" | "contexts"> & {
      db: Parameters<typeof agentRepositoriesOn>[0];
    },
) {
  const repositories = wireConversationRepositoryReads(deps);
  const contexts = createPostgresTopicTurnContexts(deps.db);
  return {
    topicSessionChecks: createTopicSessionChecks({
      contexts,
      turns: deps.store,
      repositoryReads: repositories.readable,
    }),
    readTools: createConversationReadTools({
      store: deps.store,
      threads: deps.threads,
      door: deps.door,
      contexts,
      events: deps.events,
      repositories: repositories.reads,
      repositoriesOf: agentRepositoriesOn(deps.db, deps.catalog),
    }),
  };
}
