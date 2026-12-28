import {
  type ConversationRuntimeTurn,
  TALK_RECORD_TOOL,
} from "@werft-ai/contracts";
import {
  activeAgentCard,
  allowTurnRequestBytes,
  createPostgresAgentBudgetStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresConversationWaitStore,
  createPostgresLinkedAccountStore,
  createPostgresSharedChannelReader,
  createPostgresTalkRecordStore,
  createPostgresTalkToldStore,
  createPostgresToldFollowUps,
  createPostgresTopicSessionLedger,
  createPostgresTopicTurnContexts,
  followUpChain,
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
  createTalkRecordTool,
  createTopicSessionChecks,
  type FOLLOW_UP_WAKING,
  type ThreadPostTexts,
  turnChannelSharingNow,
} from "@werft-ai/platform";
import { agentRepositoriesOn } from "./github-agent-context.ts";
import { wireConversationHandoffs } from "./handoffs.ts";
import { wireScheduledWorkTool } from "./scheduled-work-tool.ts";
import {
  type SlackTimeZoneDeps,
  slackTimeZoneOf,
  turnClockNotes,
  waitAskerTimeZoneOf,
} from "./slack-time-zone.ts";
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
 * A turn's read tools, answered here: the runtime holds no Slack token. The
 * agent's own turns read its repositories through the GitHub gate. Beside
 * them, what a topic's live session read, in the ledger every API process
 * shares, and the agent's instructions it was given; and the tools it hands work on with.
 */
export function wireConversationReads(
  /** Counts the turns that start anew as another runtime has their topic's session. */
  topicSessionsMoved: { add(): void },
  deps: Omit<RepositoryReadDeps, "store" | "switchesOf"> &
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
    Omit<SlackTimeZoneDeps, "logger"> &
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
      tools: Parameters<typeof waitReaderOf>[2];
      logger: NonNullable<
        Parameters<typeof createTopicSessionChecks>[0]["logger"]
      > &
        SlackTimeZoneDeps["logger"] &
        ScheduledWorkDeps["logger"];
      /** What a DM's earlier messages say, which Slack alone keeps. */
      postTexts?: ThreadPostTexts;
      /** `FOLLOW_UP_WAKING`; a test sets its own. */
      waking?: typeof FOLLOW_UP_WAKING;
    },
) {
  const { store } = deps;
  const asks = {
    store,
    sharing: deps.sharing,
    switchesOf: createPostgresSharedChannelReader(deps.db).switchesOf,
  };
  const repositories = wireConversationRepositoryReads({ ...deps, ...asks });
  const contexts = createPostgresTopicTurnContexts(
    deps.db,
    channelSharingNow(asks),
    deps.postTexts,
  );
  const workspaceMcp = createPostgresAgentWorkspaceMcpStore(deps.db);
  const sharingOf = turnChannelSharingNow(asks);
  const budgets = createPostgresAgentBudgetStore(deps.db);
  const timeZoneOf = slackTimeZoneOf(deps);
  const clock = turnClockNotes(deps);
  const readTools = createConversationReadTools({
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
    gate: deps.gate,
    timeZoneOf,
    clockZoneOf: clock.zoneOfConversation,
    sharingOf,
  });
  const handoffs = wireConversationHandoffs({
    turns: store,
    agents: deps.agents,
    channelReads: deps.channels,
    sharingOf,
    slack: deps,
  });
  const talkRecord = createTalkRecordTool({
    turns: store,
    record: createPostgresTalkRecordStore(deps.db),
    postTexts: deps.postTexts,
  });
  return {
    followUpTool: createFollowUpTool({
      store,
      followUps: createPostgresToldFollowUps(deps.db),
      sharingOf,
      budgets,
      chains: { chainOf: (turn) => followUpChain(deps.db, turn) },
      timeZoneOf: waitAskerTimeZoneOf(deps),
      ...(deps.waking === undefined ? {} : { waking: deps.waking }),
    }),
    waitTool: createConversationWaitTool({
      store,
      waits: createPostgresConversationWaitStore(deps.db),
      sharingOf,
      budgets,
      repositories: deps.gate,
      reader: waitReaderOf(deps.db, deps.gate, deps.tools),
      timeZoneOf: waitAskerTimeZoneOf(deps),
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
      ledger: createPostgresTopicSessionLedger(deps.db),
      moved: topicSessionsMoved.add,
      repositoryReads: repositories.readable,
      progress: readTools.progress,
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
      clockNote: clock.ofConversation,
      keepTold: createPostgresTalkToldStore(deps.db).keepTold,
      logger: deps.logger,
    }),
    readTools,
    // The tools a turn carries whole.
    handoffTools: {
      call: (request: Parameters<typeof handoffs.call>[0]) =>
        request.tool === TALK_RECORD_TOOL
          ? talkRecord.call(request)
          : handoffs.call(request),
    },
  };
}
