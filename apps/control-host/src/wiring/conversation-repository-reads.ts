import type { ConversationRuntimeTurn } from "@werft-ai/contracts";
import {
  activeAgentsMd,
  allowTurnRequestBytes,
  createPostgresAgentBudgetStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresToldFollowUps,
  createPostgresTopicTurnContexts,
} from "@werft-ai/db";
import {
  type AgentWorkspaceMcpStore,
  channelSharingNow,
  createConversationReadTools,
  createConversationRepositoryReads,
  createFollowUpTool,
  createTopicSessionChecks,
  type FOLLOW_UP_WAKING,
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

/** The workspace servers a turn's agent has: on for it, and connected here. */
export const agentServersOn =
  (workspaceMcp: Pick<AgentWorkspaceMcpStore, "list">) =>
  async (workspaceId: string, agentId: string) =>
    ((await workspaceMcp.list(workspaceId, agentId)) ?? []).filter(
      (server) => server.on && !server.unchecked,
    );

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
      /** `FOLLOW_UP_WAKING`; a test sets its own. */
      waking?: typeof FOLLOW_UP_WAKING;
    },
) {
  const { store } = deps;
  const repositories = wireConversationRepositoryReads(deps);
  const contexts = createPostgresTopicTurnContexts(
    deps.db,
    channelSharingNow({ sharing: deps.sharing }),
  );
  const workspaceMcp = createPostgresAgentWorkspaceMcpStore(deps.db);
  const sharingOf = turnChannelSharingNow({ store, sharing: deps.sharing });
  return {
    followUpTool: createFollowUpTool({
      store,
      followUps: createPostgresToldFollowUps(deps.db),
      sharingOf,
      budgets: createPostgresAgentBudgetStore(deps.db),
      ...(deps.waking === undefined ? {} : { waking: deps.waking }),
    }),
    topicSessionChecks: createTopicSessionChecks({
      contexts,
      turns: store,
      repositoryReads: repositories.readable,
      instructions: ({ scope }) =>
        activeAgentsMd(deps.db, scope.workspace_id, scope.agent_id),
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
      repositoriesOf: agentRepositoriesOn(deps.db, deps.catalog),
      serversOnOf: agentServersOn(workspaceMcp),
      sharingOf,
    }),
  };
}
