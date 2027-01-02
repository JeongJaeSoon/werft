import { expect, test } from "bun:test";
import type {
  SlackAppApprovalService,
  SlackAppService,
  SlackChannelSearchService,
  SlackEventsService,
  SlackInstallService,
  SlackInteractionService,
  SlackSecretService,
  SlackSystemAppService,
} from "@werft-ai/chat-slack";
import type {
  AccountNoticeService,
  AchievementRuleService,
  AgentAdminService,
  AgentBudgetAlertService,
  AgentBudgetService,
  AgentBuiltinToolsService,
  AgentCallerLimitsService,
  AgentChannelSearchService,
  AgentEmergencyStopService,
  AgentGitHubService,
  AgentHistoryService,
  AgentIdentityService,
  AgentProactiveService,
  AgentPublicWebReadService,
  AgentRoutineDigestService,
  AgentService,
  AgentUsageService,
  AgentWebSearchService,
  AgentWorkspaceMcpService,
  ApiConnectionService,
  ApiKeyService,
  AssistantService,
  AuditLogService,
  AuthorizationPolicy,
  AutoModeAllowRuleService,
  ConsoleTaskProposalStart,
  ConversationFollowUpService,
  ConversationHidingService,
  ConversationTurnListService,
  DirectMessageReadService,
  DirectMessageWriteService,
  DmSettingsService,
  EgressAccessReadService,
  EgressAllowRequestService,
  EgressCaService,
  EgressDenialReadService,
  EgressDestinationService,
  EgressLogReadService,
  EndingNoticeService,
  EnvironmentScreen,
  ExecutionRevocationAdminService,
  GitHubAppService,
  GitHubRepositoryService,
  GitHubSettingsService,
  GitHubWebhookDeliveries,
  GitHubWorkService,
  IdentityStore,
  ImagePackagesReadService,
  InstructionsHeadService,
  InterruptService,
  InviteService,
  InviteStore,
  JudgmentReviewService,
  LaunchRecordReadService,
  LinkedAccountService,
  ManagingTeamService,
  MemberService,
  MemoryAccessService,
  MemoryFileService,
  MemoryRefusalListService,
  MessageFileService,
  ModelCallService,
  OverviewService,
  PackageSecurityService,
  PendingRequestService,
  PersonRoutineService,
  PullRequestService,
  RoutineCardViews,
  RoutineService,
  SessionAchievementService,
  SessionAttributionService,
  SessionCleanup,
  SessionOutcomeService,
  SessionOutputService,
  SessionOwnAccountWorkService,
  SessionPushList,
  SessionRestartService,
  SessionService,
  SessionShareService,
  SessionStops,
  SettingsConsoleService,
  SettingsTransferService,
  ShadowDayResultService,
  SkillRepositoryService,
  SkillService,
  SpokeFirstService,
  StoppedWaitService,
  SurfaceBindingService,
  SystemNoticeService,
  TaskProposalListService,
  TeamService,
  TeamTalkService,
  TimelineService,
  UsageService,
  WatchService,
  WorkspaceEmergencyStopService,
  WorkspaceMcpService,
} from "@werft-ai/platform";
import type { MonitoringService } from "../monitoring/service.ts";
import type { AccountLinkCookies } from "./account-link-cookie.ts";
import { createApiApp } from "./app.ts";
import type { ConversationRuntimeTokensAdmin } from "./conversation-runtime-tokens-admin.ts";
import type { GitHubWebhookSettingsAdmin } from "./github-webhook-settings.ts";
import type { InstallationStatusReader } from "./installation/installation-status.ts";
import type { InstallationConfigAdmin } from "./installation-config.ts";
import type { LoginDirectoryAdmin } from "./login-directory-admin.ts";
import type { LoginSettingsAdmin } from "./login-settings.ts";
import type { LostCheckpointNoticesAdmin } from "./lost-checkpoint-notices.ts";
import { buildOpenApiDocument, DOCUMENTED_ROUTE_SCOPES } from "./openapi.ts";
import { PasswordChecks } from "./password-checks.ts";
import type { ProviderAdmin } from "./provider-admin.ts";
import { routeErrorTests } from "./route-error-coverage.ts";
import { registerAgentCallerLimitsRoutes } from "./routes/access-control/agent-caller-limits.ts";
import { registerAgentIdentityRoutes } from "./routes/access-control/agent-identities.ts";
import { registerAgentUsageRoutes } from "./routes/access-control/agent-usage.ts";
import { registerApiKeyRoutes } from "./routes/access-control/api-keys.ts";
import { registerAuditLogRoutes } from "./routes/access-control/audit-log.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";
import {
  registerInviteRoutes,
  registerPublicInviteRoutes,
} from "./routes/access-control/invites.ts";
import { registerLinkedAccountRoutes } from "./routes/access-control/linked-accounts.ts";
import { registerLoginDirectoryRoutes } from "./routes/access-control/login-directories.ts";
import { registerLoginProviderRoutes } from "./routes/access-control/login-providers.ts";
import { registerLoginSettingsRoutes } from "./routes/access-control/login-settings.ts";
import { registerMemberRoutes } from "./routes/access-control/members.ts";
import { registerPermissionRoutes } from "./routes/access-control/permissions.ts";
import { registerSessionShareRoutes } from "./routes/access-control/session-shares.ts";
import { registerTeamRoutes } from "./routes/access-control/teams.ts";
import { registerWorkspaceEmergencyStopRoutes } from "./routes/access-control/workspace-emergency-stop.ts";
import {
  registerWorkspaceRoutes,
  type WorkspaceRouteDeps,
} from "./routes/access-control/workspaces.ts";
import { registerPullRequestRoutes } from "./routes/action/pull-requests.ts";
import { registerAgentBudgetRoutes } from "./routes/agents/agent-budget.ts";
import { registerAgentBudgetAlertRoutes } from "./routes/agents/agent-budget-alerts.ts";
import { registerAgentEmergencyStopRoutes } from "./routes/agents/agent-emergency-stop.ts";
import { registerAgentHistoryRoutes } from "./routes/agents/agent-history.ts";
import { registerAgentRoutes } from "./routes/agents/agents.ts";
import { registerAssistantRoutes } from "./routes/agents/assistant.ts";
import { registerAutoModeAllowRuleRoutes } from "./routes/agents/auto-mode-allow-rules.ts";
import { registerAgentBuiltinToolsRoutes } from "./routes/agents/builtin-tools.ts";
import { registerAgentChannelSearchRoutes } from "./routes/agents/channel-search.ts";
import { registerDmSettingsRoutes } from "./routes/agents/dm-settings.ts";
import { registerAgentPublicWebReadRoutes } from "./routes/agents/public-web-read.ts";
import { registerRepositoryDockerNoticeRoutes } from "./routes/agents/repository-docker-notices.ts";
import { registerRoutineRoutes } from "./routes/agents/routines.ts";
import { registerAgentWebSearchRoutes } from "./routes/agents/web-search.ts";
import { registerApiConnectionRoutes } from "./routes/extensions/api-connections/routes.ts";
import { registerAgentWorkspaceMcpRoutes } from "./routes/extensions/mcp/agent-mcp.ts";
import { registerPersonalMcpConnectionRoutes } from "./routes/extensions/mcp/personal-mcp-connections.ts";
import { registerWorkspaceMcpServerRoutes } from "./routes/extensions/mcp/workspace-mcp-servers.ts";
import { registerSkillRepositoryRoutes } from "./routes/extensions/skills/skill-repositories.ts";
import { registerSkillRoutes } from "./routes/extensions/skills/skills.ts";
import { registerAgentGitHubRoutes } from "./routes/github/agent-github.ts";
import { registerGitHubAppRoutes } from "./routes/github/github-app.ts";
import { registerGitHubRepositoryRoutes } from "./routes/github/github-repositories.ts";
import { registerGitHubSettingsRoutes } from "./routes/github/github-settings.ts";
import { registerGitHubWebhookRoutes } from "./routes/github/github-webhook.ts";
import { registerGitHubWebhookSettingsRoutes } from "./routes/github/github-webhook-settings.ts";
import {
  registerGitHubWorkRoutes,
  registerSessionAttributionRoutes,
  registerSessionOutcomeRoutes,
} from "./routes/github/github-work.ts";
import { registerRepositoryEnvironmentRoutes } from "./routes/github/repository-environments.ts";
import { registerSessionHandoffRoutes } from "./routes/handoffs/session-handoffs.ts";
import { registerConversationRuntimeTokenRoutes } from "./routes/limits/conversation-runtime-tokens.ts";
import { registerInstallationConfigRoutes } from "./routes/limits/installation-config.ts";
import { registerInstallationStatusRoutes } from "./routes/limits/installation-status.ts";
import { registerLostCheckpointNoticeRoutes } from "./routes/limits/lost-checkpoint-notices.ts";
import { registerMonitoringRoutes } from "./routes/limits/monitoring.ts";
import { registerMemoryAccessRoutes } from "./routes/memory/memory-access.ts";
import { registerMemoryFileRoutes } from "./routes/memory/memory-files.ts";
import { registerMemoryRefusalRoutes } from "./routes/memory/memory-refusals.ts";
import { registerPackageSecurityRoutes } from "./routes/package-security/package-security.ts";
import { registerPersonRoutineRoutes } from "./routes/routines/person-routines.ts";
import {
  registerAchievementRoutes,
  registerSessionAchievementRoutes,
} from "./routes/sessions/achievements.ts";
import { registerCloseRoutes } from "./routes/sessions/close.ts";
import { registerConsoleRoutes } from "./routes/sessions/console-stream.ts";
import { registerEgressAccessRoutes } from "./routes/sessions/egress-accesses.ts";
import { registerSessionEgressDenialRoutes } from "./routes/sessions/egress-denials.ts";
import { registerEgressLogRoutes } from "./routes/sessions/egress-log.ts";
import { registerEventRoutes } from "./routes/sessions/events.ts";
import { registerExecutionRevocationRoutes } from "./routes/sessions/execution-revocations.ts";
import { registerMessageFileRoutes } from "./routes/sessions/files.ts";
import {
  registerInstallationSettingsRoutes,
  registerSettingsConsoleRoutes,
} from "./routes/sessions/installation-settings.ts";
import { registerInterruptRoutes } from "./routes/sessions/interrupt.ts";
import { registerLaunchRecordRoutes } from "./routes/sessions/launch-records.ts";
import { registerSessionOutputRoutes } from "./routes/sessions/outputs.ts";
import { registerOverviewRoutes } from "./routes/sessions/overview.ts";
import { registerPauseRoutes } from "./routes/sessions/pause.ts";
import { registerPendingRoutes } from "./routes/sessions/pending.ts";
import { registerReceiptRoutes } from "./routes/sessions/receipts.ts";
import { registerRestartRoutes } from "./routes/sessions/restart.ts";
import { registerSessionRoutes } from "./routes/sessions/sessions.ts";
import { registerTimelineRoutes } from "./routes/sessions/timeline.ts";
import { registerTurnToolCallRoutes } from "./routes/sessions/turn-tool-calls.ts";
import { registerUnusedSessionRoutes } from "./routes/sessions/unused-sessions.ts";
import { registerAgentProactiveRoutes } from "./routes/surface/agent-proactive.ts";
import { registerAgentRoutineDigestRoutes } from "./routes/surface/agent-routine-digest.ts";
import { registerConversationFollowUpRoutes } from "./routes/surface/conversation-follow-ups.ts";
import { registerConversationHidingRoutes } from "./routes/surface/conversation-hiding.ts";
import type { ConversationRolloutAdmin } from "./routes/surface/conversation-rollout-admin.ts";
import { registerConversationTurnRoutes } from "./routes/surface/conversation-turns.ts";
import { registerDirectMessageWriteRoutes } from "./routes/surface/direct-message-writes.ts";
import { registerDirectMessageRoutes } from "./routes/surface/direct-messages.ts";
import { registerOwnAccountWorkRoutes } from "./routes/surface/own-account-work.ts";
import { registerRoutineCardRoutes } from "./routes/surface/routine-cards.ts";
import { registerShadowDayResultRoutes } from "./routes/surface/shadow-day-results.ts";
import { registerSlackAppApprovalRoutes } from "./routes/surface/slack-app-approvals.ts";
import { registerSlackAppRoutes } from "./routes/surface/slack-apps.ts";
import { registerSlackBindingRoutes } from "./routes/surface/slack-bindings.ts";
import { registerSlackChannelRoutes } from "./routes/surface/slack-channels.ts";
import { registerSlackConversationRoutes } from "./routes/surface/slack-conversation.ts";
import { registerSlackEventRoutes } from "./routes/surface/slack-events.ts";
import { registerSlackInstallRoutes } from "./routes/surface/slack-install.ts";
import { registerSlackInstructionsHeadRoutes } from "./routes/surface/slack-instructions-head.ts";
import { registerSlackInteractionRoutes } from "./routes/surface/slack-interactions.ts";
import { registerSlackJudgmentRoutes } from "./routes/surface/slack-judgments.ts";
import {
  type OverdueSlackUninstalls,
  registerSlackOverduePurgeRoutes,
} from "./routes/surface/slack-overdue-purges.ts";
import { registerSlackSecretRoutes } from "./routes/surface/slack-secrets.ts";
import { registerSlackSettingsRoutes } from "./routes/surface/slack-settings.ts";
import { registerSlackSystemAppRoutes } from "./routes/surface/slack-system-app.ts";
import { registerSpokeFirstRoutes } from "./routes/surface/spoke-first.ts";
import { registerSystemNoticeRoutes } from "./routes/surface/system-notices.ts";
import { registerTaskProposalStartRoutes } from "./routes/surface/task-proposal-start.ts";
import { registerTeamTalkRoutes } from "./routes/surface/team-talk.ts";
import { registerWatchRoutes } from "./routes/surface/watches.ts";
import { registerModelCallRoutes } from "./routes/usage/model-calls.ts";
import { registerUsageRoutes } from "./routes/usage/usage.ts";
import { registerEgressAllowRequestRoutes } from "./routes/workers/egress-allow-requests.ts";
import { registerEgressCaRoutes } from "./routes/workers/egress-ca.ts";
import { registerEgressDestinationRoutes } from "./routes/workers/egress-destinations.ts";
import { registerImagePackageRoutes } from "./routes/workers/image-packages.ts";
import type { SlackSettingsAdmin } from "./slack-settings.ts";
import { signedIn, withTestPeople } from "./test-support/bearer.ts";

// Routes the OpenAPI table declares but no Hono handler serves yet. Shrink
// this list as sibling tickets land; a route removed from here must exist.
const NOT_YET_IMPLEMENTED: string[] = [];
// The API reference UI and its same-origin asset are public documentation,
// not API operations. Keep this exception explicit so adding another Hono
// handler still requires either an OpenAPI declaration or a reviewed reason.
const NON_API_ROUTES = new Set([
  "GET /docs",
  "GET /docs/style-nonce.js",
  "GET /docs/scalar.js",
]);

function apiApp() {
  const auth = {
    identity: {} as IdentityStore,
    passwords: new PasswordChecks(),
  };
  return createApiApp({
    identity: withTestPeople(),
    registerPublicRoutes: (router) => {
      registerPublicAuthRoutes(router, auth);
      registerPublicInviteRoutes(router, {
        invites: {} as InviteStore,
        identity: auth.identity,
        passwords: auth.passwords,
      });
      registerSlackEventRoutes(router, {
        events: {} as SlackEventsService,
      });
      registerSlackInteractionRoutes(router, {
        interactions: {} as SlackInteractionService,
      });
      registerGitHubWebhookRoutes(router, {
        deliveries: {} as GitHubWebhookDeliveries,
      });
    },
    registerRoutes: (router) => {
      registerAuthRoutes(router, auth);
      registerInviteRoutes(router, {} as InviteService, null);
      registerSessionRoutes(router, {} as SessionService);
      registerSessionShareRoutes(
        router,
        {} as SessionShareService,
        {} as SessionService,
      );
      registerUnusedSessionRoutes(
        router,
        {} as AuthorizationPolicy,
        {} as SessionCleanup,
      );
      registerPackageSecurityRoutes(router, {} as PackageSecurityService);
      registerExecutionRevocationRoutes(
        router,
        {} as ExecutionRevocationAdminService,
      );
      registerReceiptRoutes(router, {} as SessionService);
      registerPendingRoutes(router, {} as PendingRequestService);
      registerPullRequestRoutes(
        router,
        {} as PullRequestService,
        (() => {}) as unknown as SessionPushList,
      );
      registerInterruptRoutes(router, {} as InterruptService);
      registerRestartRoutes(
        router,
        {} as AuthorizationPolicy,
        {} as SessionStops,
        {} as InterruptService,
      );
      registerMemberRoutes(router, {} as MemberService, {} as InviteService);
      registerAgentRoutes(router, {} as AgentService);
      registerAgentHistoryRoutes(router, {} as AgentHistoryService);
      registerAgentIdentityRoutes(router, {
        service: {} as AgentIdentityService,
      });
      registerSlackBindingRoutes(router, {
        service: {} as SurfaceBindingService,
      });
      registerSlackChannelRoutes(router, {
        service: {} as SlackChannelSearchService,
      });
      registerSlackJudgmentRoutes(router, {} as JudgmentReviewService);
      registerSpokeFirstRoutes(router, {} as SpokeFirstService);
      registerSessionEgressDenialRoutes(router, {} as EgressDenialReadService);
      registerEgressAccessRoutes(router, {} as EgressAccessReadService);
      registerEgressLogRoutes(router, {} as EgressLogReadService);
      registerLaunchRecordRoutes(router, {} as LaunchRecordReadService);
      registerConversationTurnRoutes(router, {} as ConversationTurnListService);
      registerConversationFollowUpRoutes(
        router,
        {} as ConversationFollowUpService,
      );
      registerConversationHidingRoutes(router, {} as ConversationHidingService);
      registerWatchRoutes(
        router,
        {} as WatchService,
        {} as StoppedWaitService,
        {} as SessionRestartService,
        {} as EndingNoticeService,
        {} as AccountNoticeService,
      );
      registerOwnAccountWorkRoutes(router, {} as SessionOwnAccountWorkService);
      registerTaskProposalStartRoutes(
        router,
        {} as ConsoleTaskProposalStart,
        {} as TaskProposalListService,
      );
      registerDirectMessageRoutes(router, {} as DirectMessageReadService);
      registerDirectMessageWriteRoutes(router, {} as DirectMessageWriteService);
      registerTeamTalkRoutes(router, {} as TeamTalkService);
      registerSystemNoticeRoutes(router, {} as SystemNoticeService);
      registerMemoryRefusalRoutes(router, {} as MemoryRefusalListService);
      registerMemoryFileRoutes(router, {} as MemoryFileService);
      registerMemoryAccessRoutes(router, {} as MemoryAccessService);
      registerDmSettingsRoutes(router, {} as DmSettingsService);
      registerAgentBuiltinToolsRoutes(router, {} as AgentBuiltinToolsService);
      registerAgentWebSearchRoutes(router, {} as AgentWebSearchService);
      registerAgentChannelSearchRoutes(router, {} as AgentChannelSearchService);
      registerAgentPublicWebReadRoutes(router, {} as AgentPublicWebReadService);
      registerAutoModeAllowRuleRoutes(router, {} as AutoModeAllowRuleService);
      registerAssistantRoutes(router, {} as AssistantService);
      registerPersonRoutineRoutes(router, {} as PersonRoutineService);
      registerAgentProactiveRoutes(router, {} as AgentProactiveService);
      registerShadowDayResultRoutes(router, {} as ShadowDayResultService);
      registerRoutineRoutes(router, {} as RoutineService);
      registerRoutineCardRoutes(router, {} as RoutineCardViews);
      registerAgentRoutineDigestRoutes(router, {} as AgentRoutineDigestService);
      registerAgentEmergencyStopRoutes(router, {
        service: {} as AgentEmergencyStopService,
      });
      registerWorkspaceEmergencyStopRoutes(router, {
        service: {} as WorkspaceEmergencyStopService,
      });
      registerAgentBudgetRoutes(router, {} as AgentBudgetService);
      registerAgentBudgetAlertRoutes(router, {} as AgentBudgetAlertService);
      registerRepositoryDockerNoticeRoutes(router, async () => []);
      registerSlackInstructionsHeadRoutes(
        router,
        {} as InstructionsHeadService,
      );
      registerLinkedAccountRoutes(router, {
        service: {} as LinkedAccountService,
        linkCookies: {} as AccountLinkCookies,
        slack: null,
        github: { oauth: { client: async () => null }, redirectUri: null },
      });
      registerApiKeyRoutes(router, {} as ApiKeyService);
      registerPermissionRoutes(
        router,
        {} as Parameters<typeof registerPermissionRoutes>[1],
      );
      registerTeamRoutes(
        router,
        {} as TeamService,
        {} as AgentAdminService,
        {} as ManagingTeamService,
        {} as SlackChannelSearchService,
      );
      registerAgentUsageRoutes(router, {} as AgentUsageService);
      registerAgentCallerLimitsRoutes(router, {} as AgentCallerLimitsService);
      registerWorkspaceMcpServerRoutes(router, {} as WorkspaceMcpService);
      registerPersonalMcpConnectionRoutes(router, {} as WorkspaceMcpService);
      registerApiConnectionRoutes(router, {} as ApiConnectionService);
      registerEgressDestinationRoutes(router, {} as EgressDestinationService);
      registerEgressAllowRequestRoutes(router, {} as EgressAllowRequestService);
      registerEgressCaRoutes(router, {} as EgressCaService);
      registerImagePackageRoutes(router, {} as ImagePackagesReadService);
      registerSkillRoutes(router, {} as SkillService);
      registerSkillRepositoryRoutes(router, {} as SkillRepositoryService);
      registerPauseRoutes(router, {} as SessionService);
      registerCloseRoutes(router, {} as SessionService);
      registerUsageRoutes(router, {} as UsageService);
      registerModelCallRoutes(router, {} as ModelCallService);
      registerSessionOutputRoutes(router, {} as SessionOutputService);
      registerMessageFileRoutes(router, {} as MessageFileService);
      registerTurnToolCallRoutes(router, {} as never);
      registerSessionHandoffRoutes(router, {} as never);
      registerOverviewRoutes(router, {} as OverviewService);
      registerTimelineRoutes(router, {} as TimelineService);
      registerInstallationSettingsRoutes(router, {} as SettingsTransferService);
      registerSettingsConsoleRoutes(router, {} as SettingsConsoleService);
      registerLoginProviderRoutes(router, {} as ProviderAdmin);
      registerLoginDirectoryRoutes(router, {} as LoginDirectoryAdmin);
      registerLoginSettingsRoutes(router, {} as LoginSettingsAdmin);
      registerSlackSettingsRoutes(router, {} as SlackSettingsAdmin);
      registerGitHubWebhookSettingsRoutes(
        router,
        {} as GitHubWebhookSettingsAdmin,
      );
      registerSlackConversationRoutes(router, {} as ConversationRolloutAdmin);
      registerInstallationConfigRoutes(router, {} as InstallationConfigAdmin);
      registerLostCheckpointNoticeRoutes(
        router,
        {} as LostCheckpointNoticesAdmin,
      );
      registerInstallationStatusRoutes(router, {} as InstallationStatusReader);
      registerMonitoringRoutes(router, {} as MonitoringService);
      registerConversationRuntimeTokenRoutes(
        router,
        {} as ConversationRuntimeTokensAdmin,
      );
      registerWorkspaceRoutes(router, {} as WorkspaceRouteDeps);
      registerAuditLogRoutes(router, {} as AuditLogService);
      registerAchievementRoutes(router, {} as AchievementRuleService);
      registerSessionAchievementRoutes(router, {} as SessionAchievementService);
      registerSlackSecretRoutes(router, {} as SlackSecretService);
      registerSlackOverduePurgeRoutes(
        router,
        {} as AuthorizationPolicy,
        {} as OverdueSlackUninstalls,
      );
      registerGitHubAppRoutes(router, {} as GitHubAppService);
      registerGitHubRepositoryRoutes(router, {} as GitHubRepositoryService);
      registerGitHubSettingsRoutes(router, {} as GitHubSettingsService);
      registerRepositoryEnvironmentRoutes(router, {} as EnvironmentScreen);
      registerAgentGitHubRoutes(router, {} as AgentGitHubService);
      registerAgentWorkspaceMcpRoutes(
        router,
        {} as AgentWorkspaceMcpService,
        {} as WorkspaceMcpService,
      );
      registerGitHubWorkRoutes(router, {} as GitHubWorkService);
      registerSessionAttributionRoutes(router, {} as SessionAttributionService);
      registerSessionOutcomeRoutes(router, {} as SessionOutcomeService);
      registerSlackAppRoutes(router, {
        apps: {} as SlackAppService,
      });
      registerSlackInstallRoutes(router, {
        service: {} as SlackInstallService,
      });
      registerSlackSystemAppRoutes(router, {
        service: {} as SlackSystemAppService,
      });
      registerSlackAppApprovalRoutes(router, {
        approvals: {} as SlackAppApprovalService,
        install: {} as SlackInstallService,
      });
      registerEventRoutes(router, {} as SessionService, {
        wakeup: { wait: async () => {} },
      });
      registerConsoleRoutes(router, {
        notifier: { subscribe: () => () => {} },
        wakeup: { wait: async () => {} },
      });
    },
  });
}

function registeredHonoRoutes(): Set<string> {
  const app = apiApp();
  // /internal/* is the worker protocol, not part of the public document.
  return new Set(
    app.routes
      .filter(
        (route) =>
          route.method !== "ALL" && !route.path.startsWith("/internal/"),
      )
      .map(
        (route) =>
          `${route.method} ${route.path.replace(/\/$/, "").replace(/:(\w+)/g, "{$1}") || "/"}`,
      ),
  );
}

function honoRoutes(): Set<string> {
  return new Set(
    [...registeredHonoRoutes()].filter((route) => !NON_API_ROUTES.has(route)),
  );
}

function routesFromDocument(paths: Record<string, object>): Set<string> {
  return new Set(
    Object.entries(paths).flatMap(([path, operations]) =>
      Object.keys(operations).map(
        (method) => `${method.toUpperCase()} ${path}`,
      ),
    ),
  );
}

function openApiRoutes(): Set<string> {
  return routesFromDocument(buildOpenApiDocument().paths);
}

test("every Hono handler is declared in the OpenAPI route table", () => {
  const declared = openApiRoutes();
  for (const route of honoRoutes()) {
    expect(declared, `${route} is served but not in OpenAPI`).toContain(route);
  }
});

test("only the documentation UI routes are excluded from OpenAPI", () => {
  const served = registeredHonoRoutes();
  for (const route of NON_API_ROUTES) {
    expect(served).toContain(route);
    expect(openApiRoutes()).not.toContain(route);
  }
});

// This file mounts routes in its own order, so the server's is read from source.
test("the server mounts the fixed /v1/agents routes before /v1/agents/{id}", async () => {
  const assembly = (file: string) =>
    Bun.file(`${import.meta.dir}/assembly/${file}.ts`).text();
  expect(await assembly("conversations")).toContain("agentSettings(router);");
  expect(await assembly("agents")).toContain(
    "registerAgentRoutes(router, agents);",
  );
  const source = await assembly("routes");
  const fixed = source.indexOf("conversationsRoutes(router, parts);");
  expect(fixed).toBeGreaterThan(-1);
  expect(fixed).toBeLessThan(source.indexOf("agentsRoutes(router, parts);"));
});

test("the production OpenAPIHono registry contains every declared route", () => {
  const document = apiApp().getOpenAPI31Document({
    openapi: "3.1.0",
    info: { title: "test", version: "test" },
  });
  expect(routesFromDocument(document.paths ?? {})).toEqual(openApiRoutes());
});

// The statuses themselves are compared where the handlers answer them: each
// route test file records its responses (route-error-coverage.ts).
test("every Hono handler has one test file that checks its error statuses", async () => {
  const owners = routeErrorTests();
  const owned = Object.values(owners).flat();
  expect(owned.length, "a route is owned by two files").toBe(
    new Set(owned).size,
  );
  expect(owned.sort()).toEqual([...honoRoutes()].sort());
  for (const file of Object.keys(owners)) {
    const source = await Bun.file(`${import.meta.dir}/${file}`).text();
    const oneLine = source.replace(/\s+/g, "").replace(/,\)/g, ")");
    expect(oneLine, `${file} does not record its route errors`).toContain(
      `recordRouteErrors("${file}")`,
    );
  }
});

test("OpenAPI routes without a handler are exactly the pending list", () => {
  const served = honoRoutes();
  const pending = [...openApiRoutes()].filter((route) => !served.has(route));
  expect(pending.sort()).toEqual([...NOT_YET_IMPLEMENTED].sort());
});

test("every operation that requires an Idempotency-Key refuses a request without one", async () => {
  const app = apiApp();
  const accepted: string[] = [];
  for (const [path, operations] of Object.entries(
    buildOpenApiDocument().paths,
  )) {
    for (const [method, raw] of Object.entries(operations)) {
      const { parameters = [], requestBody } = raw as {
        parameters?: { name: string; in: string; required: boolean }[];
        requestBody?: { content: Record<string, { example?: unknown }> };
      };
      const keyed = parameters.some(
        ({ name, required }) => name === "Idempotency-Key" && required,
      );
      if (!keyed) continue;
      const response = await app.request(
        path.replace(/\{\w+\}/g, () => crypto.randomUUID()),
        {
          method: method.toUpperCase(),
          headers: signedIn(crypto.randomUUID(), {
            "Content-Type": "application/json",
          }),
          body: JSON.stringify(
            requestBody?.content["application/json"]?.example,
          ),
        },
      );
      const answer = await response.text();
      if (!answer.includes("Idempotency-Key header is required")) {
        accepted.push(
          `${method.toUpperCase()} ${path}: ${response.status} ${answer}`,
        );
      }
    }
  }
  expect(accepted).toEqual([]);
});

test("every OpenAPI x-scope matches the enforced scope map", () => {
  const documented = Object.entries(buildOpenApiDocument().paths).flatMap(
    ([path, operations]) =>
      Object.entries(operations).flatMap(([method, raw]) => {
        const scope = (raw as { "x-scope"?: string })["x-scope"];
        return scope ? [{ method: method.toUpperCase(), path, scope }] : [];
      }),
  );
  expect(documented).toEqual(
    DOCUMENTED_ROUTE_SCOPES.map(({ method, path, scope }) => ({
      method,
      path,
      scope,
    })),
  );
});
