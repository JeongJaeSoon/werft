import type { ConversationRuntimeTurn } from "@werft-ai/contracts";
import {
  activeAgentCard,
  allowTurnRequestBytes,
  createPostgresAgentBudgetStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresConversationWaitStore,
  createPostgresLinkedAccountStore,
  createPostgresToldFollowUps,
  createPostgresTopicTurnContexts,
  type Database,
  followUpChain,
  slackAskerOf,
} from "@werft-ai/db";
import {
  type AgentWorkspaceMcpStore,
  type ChannelReadAudience,
  channelSharingNow,
  conversationAgentText,
  createConversationReadTools,
  createConversationRepositoryReads,
  createConversationWaitTool,
  createFollowUpTool,
  createTopicSessionChecks,
  type FOLLOW_UP_WAKING,
  turnChannelSharingNow,
} from "@werft-ai/platform";
import { agentSlackBotToken, type SlackTimeZoneApi } from "./chat-slack.ts";
import { agentRepositoriesOn } from "./github-agent-context.ts";
import { wireConversationHandoffs } from "./handoffs.ts";
import { wireScheduledWorkTool } from "./scheduled-work-tool.ts";
import type { SecretStoreSource } from "./slack-api.ts";
import { waitReaderOf } from "./waits.ts";

type RepositoryReadDeps = Parameters<
  typeof createConversationRepositoryReads
>[0];
type ReadToolDeps = Parameters<typeof createConversationReadTools>[0];
type HandoffDeps = Parameters<typeof wireConversationHandoffs>[0];
type ScheduledWorkDeps = Parameters<typeof wireScheduledWorkTool>[0];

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
 * The time zone in the Slack profile of whoever a turn answers; null for a
 * turn no Slack message asked for, and when Slack does not say.
 */
export function slackTimeZoneOf(deps: {
  db: Database;
  appStore: Parameters<typeof agentSlackBotToken>[0]["apps"];
  secrets: SecretStoreSource;
  slack: SlackTimeZoneApi;
  logger: { warn(message: string, fields: Record<string, unknown>): void };
}): NonNullable<ReadToolDeps["timeZoneOf"]> {
  return async ({ turnId, workspaceId, agentId }) => {
    const slackUserId = await slackAskerOf(deps.db, turnId);
    if (slackUserId === null) return null;
    try {
      const token = await agentSlackBotToken(
        { apps: deps.appStore, secrets: deps.secrets() },
        workspaceId,
        agentId,
      );
      return token === null
        ? null
        : await deps.slack.timeZoneOf(token, slackUserId);
    } catch (error) {
      deps.logger.warn("Slack time zone not read", {
        turn_id: turnId,
        error: error instanceof Error ? error.name : "error",
      });
      return null;
    }
  };
}

/**
 * A turn's read tools, answered here: the runtime holds no Slack token. The
 * agent's own turns read its repositories through the GitHub gate. Beside
 * them, what a topic's live session read, in this process's memory, and the
 * agent's instructions it was given; and the tools it hands work on with.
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
      | "outsidersIn"
      | "consoleOrigin"
      | "channels"
      | "timeZoneOf"
    > &
    Omit<Parameters<typeof slackTimeZoneOf>[0], "logger"> &
    Pick<HandoffDeps, "agents"> &
    HandoffDeps["slack"] &
    // Who may stop what the agent does at set times.
    Pick<
      ScheduledWorkDeps,
      | "authorization"
      | "bindings"
      | "botApi"
      | "channelMembers"
      | "startChannels"
    > & {
      identities: ScheduledWorkDeps["agents"];
      /** The channel reads, and who is in the turn's channel. */
      channels: NonNullable<ReadToolDeps["channels"]> &
        Pick<ChannelReadAudience, "outsidersIn"> &
        HandoffDeps["channelReads"];
      /** Named by every caller: without it a task may have no link. */
      consoleOrigin: string | null;
      db: Parameters<typeof agentRepositoriesOn>[0];
      gate: Parameters<typeof waitReaderOf>[1];
      logger: NonNullable<
        Parameters<typeof createTopicSessionChecks>[0]["logger"]
      > &
        Parameters<typeof slackTimeZoneOf>[0]["logger"] &
        ScheduledWorkDeps["logger"];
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
  const budgets = createPostgresAgentBudgetStore(deps.db);
  const timeZoneOf = slackTimeZoneOf(deps);
  return {
    followUpTool: createFollowUpTool({
      store,
      followUps: createPostgresToldFollowUps(deps.db),
      sharingOf,
      budgets,
      chains: { chainOf: (turn) => followUpChain(deps.db, turn) },
      ...(deps.waking === undefined ? {} : { waking: deps.waking }),
    }),
    waitTool: createConversationWaitTool({
      store,
      waits: createPostgresConversationWaitStore(deps.db),
      sharingOf,
      budgets,
      repositories: deps.gate,
      reader: waitReaderOf(deps.db, deps.gate),
    }),
    scheduledWorkTool: wireScheduledWorkTool({
      ...deps,
      agents: deps.identities,
      links: createPostgresLinkedAccountStore(deps.db),
      sharingOf,
      timeZoneOf,
      outsidersIn: deps.channels?.outsidersIn,
    }),
    topicSessionChecks: createTopicSessionChecks({
      contexts,
      turns: store,
      repositoryReads: repositories.readable,
      instructions: async ({ scope }) => {
        const agent = await activeAgentCard(
          deps.db,
          scope.workspace_id,
          scope.agent_id,
        );
        return agent === null ? "" : conversationAgentText(agent);
      },
      allowRequestBytes: (turnId, bytes) =>
        allowTurnRequestBytes(deps.db, turnId, bytes),
      logger: deps.logger,
    }),
    readTools: createConversationReadTools({
      store,
      threads: deps.threads,
      door: deps.door,
      channels: deps.channels,
      outsidersIn: deps.channels?.outsidersIn,
      consoleOrigin: deps.consoleOrigin,
      contexts,
      events: deps.events,
      repositories: repositories.reads,
      repositoriesOf: agentRepositoriesOn(deps.db, deps.catalog),
      serversOnOf: agentServersOn(workspaceMcp),
      timeZoneOf,
      sharingOf,
    }),
    handoffTools: wireConversationHandoffs({
      turns: store,
      agents: deps.agents,
      channelReads: deps.channels,
      sharing: deps.sharing,
      slack: deps,
    }),
  };
}
