import {
  createPostgresAgentBudgetAlertStore,
  createPostgresAgentBudgetStore,
  createPostgresAgentChannelSearchStore,
  createPostgresAgentEmergencyStopStore,
  createPostgresAgentGitHubStore,
  createPostgresAgentProactiveStore,
  createPostgresAgentPublicWebReadStore,
  createPostgresAgentRoutineDigestStore,
  createPostgresAgentWebSearchStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresAssistantStore,
  createPostgresDirectMessageReadStore,
  createPostgresDmSettingsStore,
  createPostgresMemoryAccessStore,
  createPostgresMemoryFileStore,
  createPostgresMemoryRefusalListStore,
  createPostgresPersonRoutineStore,
  createPostgresRoutineStore,
  createPostgresShadowDayResultStore,
  createPostgresSharedChannelReader,
  createPostgresSurfaceBindingStore,
  createPostgresWorkspaceEmergencyStopStore,
  repositoryDockerNoticesFor,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  type AgentService,
  type AgentStore,
  type AuthorizationPolicy,
  type ChannelGuestsReadable,
  type ChannelMemberCheckable,
  type ChannelMemberReads,
  type ChannelReadAudience,
  type ChannelSharingReadable,
  channelNameGate,
  channelSharingNow,
  createAgentBudgetAlertService,
  createAgentBudgetService,
  createAgentChannelSearchService,
  createAgentEmergencyStopService,
  createAgentProactiveService,
  createAgentPublicWebReadService,
  createAgentRoutineDigestService,
  createAgentWebSearchService,
  createAssistantService,
  createDmSettingsService,
  createMemoryAccessService,
  createMemoryFileService,
  createMemoryRefusalListService,
  createPersonRoutineService,
  createRoutineService,
  createShadowDayResultService,
  createWorkspaceEmergencyStopService,
  type DeletionRecords,
  type RoutineThreadFinder,
  type SecretBox,
  type SessionStartChannels,
  type SurfaceBindingService,
  viewerFor,
} from "@werft-ai/platform";
import { wireLookAroundWatch } from "../wiring/look-around-watch.ts";
import { wirePackageUpdates } from "../wiring/package-updates.ts";
import { wireRoutineRunPlaces } from "../wiring/routine-run-places.ts";
import type { ApiRouter } from "./app.ts";
import { registerWorkspaceEmergencyStopRoutes } from "./routes/access-control/workspace-emergency-stop.ts";
import { registerAgentBudgetRoutes } from "./routes/agents/agent-budget.ts";
import { registerAgentBudgetAlertRoutes } from "./routes/agents/agent-budget-alerts.ts";
import { registerAgentEmergencyStopRoutes } from "./routes/agents/agent-emergency-stop.ts";
import { registerAssistantRoutes } from "./routes/agents/assistant.ts";
import { registerAgentChannelSearchRoutes } from "./routes/agents/channel-search.ts";
import { registerDmSettingsRoutes } from "./routes/agents/dm-settings.ts";
import { registerAgentPublicWebReadRoutes } from "./routes/agents/public-web-read.ts";
import { registerRepositoryDockerNoticeRoutes } from "./routes/agents/repository-docker-notices.ts";
import { registerRoutineRoutes } from "./routes/agents/routines.ts";
import { registerAgentWebSearchRoutes } from "./routes/agents/web-search.ts";
import { registerMemoryAccessRoutes } from "./routes/memory/memory-access.ts";
import { registerMemoryFileRoutes } from "./routes/memory/memory-files.ts";
import { registerMemoryRefusalRoutes } from "./routes/memory/memory-refusals.ts";
import { registerPersonRoutineRoutes } from "./routes/routines/person-routines.ts";
import { registerAgentProactiveRoutes } from "./routes/surface/agent-proactive.ts";
import { registerAgentRoutineDigestRoutes } from "./routes/surface/agent-routine-digest.ts";
import { registerShadowDayResultRoutes } from "./routes/surface/shadow-day-results.ts";

/**
 * The console's routes on an agent's settings that apply at once, not
 * through a release: its memory, what a harvest left out, its one-to-one
 * conversations, its web search, its search of public channels, its public web
 * read, its routines and their overnight digest, its emergency stop, its monthly budget, whether it
 * speaks first in channels, and what a new agent's first day heard;
 * the workspace's one assistant, and the caller's own routines with it;
 * and the emergency stop of the whole workspace, which applies at once as
 * an agent's does.
 */
export function agentSettingRoutes(deps: {
  db: Parameters<typeof createPostgresMemoryAccessStore>[0];
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  saveAgentSettings: AgentService["saveSettings"];
  threads: RoutineThreadFinder;
  channelMembers: ChannelMemberCheckable & ChannelMemberReads;
  channelSharing: ChannelSharingReadable;
  channelGuests: ChannelGuestsReadable;
  channelReads: Pick<ChannelReadAudience, "outsidersIn">;
  startChannels: SessionStartChannels;
  slackBindings: Pick<SurfaceBindingService, "watchSlackChannel">;
  appStore: Parameters<typeof wireRoutineRunPlaces>[0]["apps"];
  catalog: Parameters<typeof wireLookAroundWatch>[0]["catalog"];
  deletionRecords: DeletionRecords;
  /** Turning the assistant on seals a key of the server's own. */
  secretKey: SecretBox;
  logger: StructuredLogger;
}): (router: ApiRouter) => void {
  const { db, authorization, agents, logger } = deps;
  const refusals = createMemoryRefusalListService({
    authorization,
    agents,
    store: createPostgresMemoryRefusalListStore(db, deps.deletionRecords),
  });
  const sharingOf = channelSharingNow({
    sharing: deps.channelSharing,
    switchesOf: createPostgresSharedChannelReader(db).switchesOf,
  });
  const memoryFiles = createMemoryFileService({
    authorization,
    agents,
    store: createPostgresMemoryFileStore(db, deps.deletionRecords),
    readers: {
      viewerFor: (caller) => viewerFor(authorization, caller),
      dmConversation: createPostgresDirectMessageReadStore(db).dmConversation,
      channelNamed: (question) => deps.startChannels.named(question),
      async membersAlone(channel) {
        const [sharing, outsiders] = await Promise.all([
          sharingOf(channel, "recall"),
          deps.channelReads.outsidersIn(channel),
        ]);
        return sharing === "internal" && outsiders === "absent";
      },
    },
  });
  const access = createMemoryAccessService({
    authorization,
    store: createPostgresMemoryAccessStore(db),
  });
  const dm = createDmSettingsService({
    authorization,
    store: createPostgresDmSettingsStore(db),
  });
  const webSearch = createAgentWebSearchService({
    authorization,
    store: createPostgresAgentWebSearchStore(db),
  });
  const channelSearch = createAgentChannelSearchService({
    authorization,
    store: createPostgresAgentChannelSearchStore(db),
  });
  const publicWebRead = createAgentPublicWebReadService({
    authorization,
    store: createPostgresAgentPublicWebReadStore(db),
  });
  const routineDigest = createAgentRoutineDigestService({
    authorization,
    store: createPostgresAgentRoutineDigestStore(db),
  });
  const routines = createRoutineService({
    authorization,
    store: createPostgresRoutineStore(db),
    bindings: createPostgresSurfaceBindingStore(db),
    github: createPostgresAgentGitHubStore(db),
    workspaceMcp: createPostgresAgentWorkspaceMcpStore(db),
    threads: deps.threads,
    budgets: createPostgresAgentBudgetStore(db),
    members: deps.channelMembers,
    channelNames: channelNameGate(deps.startChannels),
    sharingOf,
    guestsIn: deps.channelGuests.guestsIn,
    watchChannel: deps.slackBindings.watchSlackChannel,
    runs: {
      placeOf: wireRoutineRunPlaces({
        db,
        authorization,
        apps: deps.appStore,
        sharingOf,
        guestsIn: deps.channelGuests.guestsIn,
      }),
      watched: wireLookAroundWatch({ db, catalog: deps.catalog }),
      packageUpdates: wirePackageUpdates(db),
    },
  });
  const emergencyStop = createAgentEmergencyStopService({
    authorization,
    store: createPostgresAgentEmergencyStopStore(db),
  });
  const workspaceStop = createWorkspaceEmergencyStopService({
    authorization,
    store: createPostgresWorkspaceEmergencyStopStore(db),
  });
  const budget = createAgentBudgetService({
    authorization,
    store: createPostgresAgentBudgetStore(db),
  });
  const budgetAlerts = createAgentBudgetAlertService({
    authorization,
    store: createPostgresAgentBudgetAlertStore(db),
  });
  const proactive = createAgentProactiveService({
    authorization,
    store: createPostgresAgentProactiveStore(db),
  });
  const shadowDayResults = createShadowDayResultService({
    authorization,
    store: createPostgresShadowDayResultStore(db),
  });
  const assistants = createPostgresAssistantStore(db, deps.secretKey);
  const assistant = createAssistantService({
    authorization,
    store: assistants,
    agents,
    saveSettings: deps.saveAgentSettings,
  });
  const personRoutines = createPersonRoutineService({
    authorization,
    assistants,
    store: createPostgresPersonRoutineStore(db),
  });
  return (router) => {
    registerAssistantRoutes(router, assistant);
    registerPersonRoutineRoutes(router, personRoutines);
    registerAgentProactiveRoutes(router, proactive);
    registerShadowDayResultRoutes(router, shadowDayResults);
    registerWorkspaceEmergencyStopRoutes(router, {
      service: workspaceStop,
      logger,
    });
    registerMemoryRefusalRoutes(router, refusals);
    registerMemoryFileRoutes(router, memoryFiles);
    registerMemoryAccessRoutes(router, access);
    registerDmSettingsRoutes(router, dm);
    registerAgentWebSearchRoutes(router, webSearch);
    registerAgentChannelSearchRoutes(router, channelSearch);
    registerAgentPublicWebReadRoutes(router, publicWebRead);
    registerRoutineRoutes(router, routines);
    registerAgentRoutineDigestRoutes(router, routineDigest);
    registerAgentEmergencyStopRoutes(router, {
      service: emergencyStop,
      logger,
    });
    registerAgentBudgetRoutes(router, budget);
    registerAgentBudgetAlertRoutes(router, budgetAlerts);
    registerRepositoryDockerNoticeRoutes(router, (workspaceId, userId) =>
      repositoryDockerNoticesFor(db, workspaceId, userId),
    );
  };
}
