import type { ConversationRuntimeTurn } from "@werft-ai/contracts";
import {
  activeAgentCard,
  allowTurnRequestBytes,
  createPostgresAgentBudgetStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresToldFollowUps,
  createPostgresTopicTurnContexts,
} from "@werft-ai/db";
import {
  channelSharingNow,
  conversationAgentText,
  createConversationReadTools,
  createConversationRepositoryReads,
  createFollowUpTool,
  createTopicSessionChecks,
  turnChannelSharingNow,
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
 * them, what a topic's live session read, in this process's memory, and the
 * agent's instructions it was given.
 */
export function wireConversationReads(
  deps: Omit<RepositoryReadDeps, "store"> &
    Omit<
      ReadToolDeps,
      | "repositories"
      | "repositoriesOf"
      | "serversOnOf"
      | "contexts"
      | "sharingOf"
    > & {
      db: Parameters<typeof agentRepositoriesOn>[0];
      logger: NonNullable<
        Parameters<typeof createTopicSessionChecks>[0]["logger"]
      >;
    },
) {
  const { store } = deps;
  const repositories = wireConversationRepositoryReads(deps);
  const contexts = createPostgresTopicTurnContexts(
    deps.db,
    channelSharingNow({ sharing: deps.sharing }),
  );
  const workspaceMcp = createPostgresAgentWorkspaceMcpStore(deps.db);
  const repositoriesOf = agentRepositoriesOn(deps.db, deps.catalog);
  const serversOnOf = async (workspaceId: string, agentId: string) =>
    ((await workspaceMcp.list(workspaceId, agentId)) ?? []).filter(
      (server) => server.on,
    );
  const sharingOf = turnChannelSharingNow({ store, sharing: deps.sharing });
  return {
    followUpTool: createFollowUpTool({
      store,
      followUps: createPostgresToldFollowUps(deps.db),
      sharingOf,
      budgets: createPostgresAgentBudgetStore(deps.db),
    }),
    topicSessionChecks: createTopicSessionChecks({
      contexts,
      turns: store,
      repositoryReads: repositories.readable,
      instructions: async ({ scope }) => {
        const ids = [scope.workspace_id, scope.agent_id] as const;
        const agent = await activeAgentCard(deps.db, ...ids);
        if (agent === null) return "";
        const [repositories, servers] = await Promise.all([
          repositoriesOf(...ids),
          serversOnOf(...ids),
        ]);
        return conversationAgentText({
          ...agent,
          reach: {
            repositories: repositories.length,
            servers: servers.map(({ name }) => name),
          },
        });
      },
      allowRequestBytes: (turnId, bytes) =>
        allowTurnRequestBytes(deps.db, turnId, bytes),
      logger: deps.logger,
    }),
    readTools: createConversationReadTools({
      store,
      threads: deps.threads,
      door: deps.door,
      ...(deps.channels === undefined ? {} : { channels: deps.channels }),
      contexts,
      events: deps.events,
      repositories: repositories.reads,
      repositoriesOf,
      serversOnOf,
      sharingOf,
    }),
  };
}
