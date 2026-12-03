import {
  type AgentId,
  EGRESS_TURN_STOPPED_REASON,
  type WorkspaceId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agentDeleted,
  budgetChoiceOfCall,
  COMPONENT_ADDRESS_TIMES,
  checkStorageCounter,
  closeLostCheckpointNotices,
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresAchievementJudgments,
  createPostgresAchievementRuleStore,
  createPostgresAgentAdminStore,
  createPostgresAgentCallerLimitsStore,
  createPostgresAgentGitHubStore,
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresAgentUsageStore,
  createPostgresAgentWorkspaceMcpStore,
  createPostgresAuditLogReader,
  createPostgresAuditRetention,
  createPostgresAuthAttemptStore,
  createPostgresCallerLimitGate,
  createPostgresCatalogRepositoryStore,
  createPostgresChannelMemberStore,
  createPostgresCommitAttributionLedger,
  createPostgresConversationCalls,
  createPostgresConversationReadToolStore,
  createPostgresConversationTurnListStore,
  createPostgresConversationTurnQueue,
  createPostgresCredentialBindingStore,
  createPostgresDecisionLog,
  createPostgresEnvVariableStore,
  createPostgresExtensionBundleStore,
  createPostgresGitHubAppManifestStore,
  createPostgresGitHubAppStore,
  createPostgresGitHubGateStore,
  createPostgresGitHubInstallationStore,
  createPostgresGitHubMcpStore,
  createPostgresGitHubOAuthStore,
  createPostgresGitHubPackagesStore,
  createPostgresGitHubPinStore,
  createPostgresGitHubSettingsStore,
  createPostgresGitHubWebhookSettingsStore,
  createPostgresInstallationConfigStore,
  createPostgresInstallationSettingsStore,
  createPostgresInviteStore,
  createPostgresJudgmentAnswers,
  createPostgresJudgmentEgress,
  createPostgresJudgmentReviewStore,
  createPostgresLinkedAccountStore,
  createPostgresLoginMethodStore,
  createPostgresLoginProviderAdminStore,
  createPostgresLoginProviderStore,
  createPostgresLoginSettingsStore,
  createPostgresMcpEgressStore,
  createPostgresMemberStore,
  createPostgresMemoryRefusalListStore,
  createPostgresMemoryStore,
  createPostgresMentionTurnStatuses,
  createPostgresPendingRequests,
  createPostgresPullRequestDrain,
  createPostgresPullRequests,
  createPostgresPushIntents,
  createPostgresPushRequests,
  createPostgresRepositoryAttachments,
  createPostgresRepositoryPins,
  createPostgresSecretStore,
  createPostgresSessionAttributionStore,
  createPostgresSessionControl,
  createPostgresSessionOutcomes,
  createPostgresSessionPlaceChannels,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  createPostgresSessionTitleStore,
  createPostgresSessionUnitOfWork,
  createPostgresSettingsDocumentStore,
  createPostgresSkillGitSourceStore,
  createPostgresSkillRepositoryStore,
  createPostgresSlackAppStore,
  createPostgresSlackConfigTokenStore,
  createPostgresSlackGuestSetting,
  createPostgresSlackInboundEventStore,
  createPostgresSlackInstallStore,
  createPostgresSlackOutboxStore,
  createPostgresSlackSettingsStore,
  createPostgresSlackSourceMarkStore,
  createPostgresSurfaceBindingStore,
  createPostgresTaskCloses,
  createPostgresTeamStore,
  createPostgresTopicTurnContexts,
  createPostgresTurnInterrupts,
  createPostgresUsageReader,
  createPostgresWebFetchPreflightSetting,
  createPostgresWerftStatusStore,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  createPostgresWorkspaceKeyStore,
  createPostgresWorkspaceMcpEgressStore,
  createPostgresWorkspaceMcpStore,
  createProviderExchangeLedger,
  DatabaseServerAddressesError,
  databaseServerAddresses,
  fillSessionParents,
  forgetComponentAddresses,
  forgetLostCheckpointsAtStart,
  hasUncollectedCheckpoint,
  listGitHubWebhookApps,
  moveSummaryLinks,
  newSessionGitHubReaders,
  openLostCheckpointNotices,
  purgeStoredCodex,
  readSettingsGeneration,
  recordBudgetAccountRefusal,
  recordEgressDenial,
  recordInstallationHostsHeld,
  recordPackageHold,
  recordSessionLimitRefusal,
  reportComponentAddresses,
  reportedComponentAddresses,
  sessionPackagesEnabled,
  sessionResponseLanguage,
  slackAppKind,
  tellConversationTurnQueue,
  workspaceRepositoryCeiling,
} from "@werft-ai/db";
import {
  createLogger,
  createTelemetryPolicy,
  noopTracer,
  parseTracingSettings,
  sanitizeText,
  type Tracer,
} from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  admitsReservations,
  CATALOG_REFRESH_MS,
  createAchievementJudge,
  createAchievementRuleService,
  createAgentAdminService,
  createAgentCallerLimitsService,
  createAgentGitHubService,
  createAgentIdentityService,
  createAgentPullRequestService,
  createAgentService,
  createAgentUsageService,
  createAgentWorkspaceMcpService,
  createApiKeyService,
  createAuditLogService,
  createAuthorizationPolicy,
  createCatalogRegistry,
  createConversationCalls,
  createConversationReadTools,
  createConversationRuntimeTurns,
  createConversationTurnListService,
  createCredentialBindingService,
  createDecisionsClient,
  createEnvVariableService,
  createExtensionBundleService,
  createGitHubAppService,
  createGitHubConnectionResolver,
  createGitHubGate,
  createGitHubMcpServer,
  createGitHubPackagesService,
  createGitHubPackagesTokenVerifier,
  createGitHubRepositoryService,
  createGitHubSettingsService,
  createGitHubWebhookDeliveries,
  createGitHubWorkService,
  createInstructionsHeadService,
  createInterruptService,
  createInviteService,
  createJudgmentReviewService,
  createLinkedAccountService,
  createMemberService,
  createMemoryRefusalListService,
  createMemoryService,
  createModelMoveRunner,
  createOutcomeRefresher,
  createPendingRequestService,
  createPullRequestDrain,
  createPullRequestService,
  createPushExecutor,
  createPushIntentRunner,
  createPushRequestService,
  createRepositoryAttachmentService,
  createSessionAchievementService,
  createSessionAttributionService,
  createSessionOutcomeService,
  createSessionOutputService,
  createSessionService,
  createSessionShareService,
  createSessionTitler,
  createSettingsConsoleService,
  createSettingsDocumentService,
  createSkillRepositoryService,
  createSkillService,
  createSurfaceBindingService,
  createTaskClose,
  createTeamService,
  createTopicSessionChecks,
  createUnsolicitedTurnSpeaker,
  createUsageService,
  createWerftMcpServer,
  createWorkerGateway,
  createWorkspaceMcpService,
  derivedSecretKey,
  InstallationConfigError,
  installationLimitsFromEnv,
  messageOf,
  registryCatalog,
  resolveAgentRelease,
  SessionServiceError,
  SKILL_DAILY_CHECK_PASS_MS,
  settingsJudgeConnections,
  turnNoApprover,
  werftMcpToolNames,
  werftVersionOf,
  withConsoleRepositories,
} from "@werft-ai/platform";
import { installedDescriptors } from "@werft-ai/runtime-codecs";
import { isObjectStoreUnreachable } from "@werft-ai/storage";
import { drizzle } from "drizzle-orm/node-postgres";
import { installationProfileFromEnv } from "../installation-profile.ts";
import {
  forgettingChannelsOnBindingPut,
  slackOriginWording,
} from "../wiring/chat-slack.ts";
import {
  wireAppBotUsers,
  wireGitHubAppDirectory,
  wireGitHubAppHookConfig,
  wireGitHubConnections,
  wireGitHubManifestConverter,
  wireGitHubRegistry,
  wireGitHubSkillReader,
  wireGitPusher,
} from "../wiring/github-api.ts";
import { gitleaksScanner } from "../wiring/gitleaks.ts";
import { createInstallationConfigSource } from "../wiring/installation-config.ts";
import { wireM1JudgmentRunner } from "../wiring/m1-judgments.ts";
import {
  wireBranchHeads,
  wireReleaseInstructions,
} from "../wiring/release-instructions.ts";
import { releaseStartableIn } from "../wiring/release-startable.ts";
import { skillGateProcess } from "../wiring/skill-gate.ts";
import { renderedHostExtractor } from "../wiring/skill-hosts.ts";
import {
  type SlackServicesStageDeps,
  wireSlackBot,
  wireSlackChannelMembers,
  wireSlackChannels,
  wireSlackConfig,
  wireSlackInteractions,
  wireSlackServices,
  wireSlackSessionPlace,
  wireSlackThreadReader,
} from "../wiring/slack-api.ts";
import { createAccountLinkCookies } from "./account-link-cookie.ts";
import {
  createAddressPool,
  STOP_UNSAID,
  startAddressReports,
} from "./address-reports.ts";
import { ambiguousPathGuard } from "./ambiguous-path.ts";
import { createSlackEventResponses, serveApiMetrics } from "./api-metrics.ts";
import {
  API_READINESS_REQUIRED_ENV,
  ApiSettingsError,
  apiReadinessConfigProblems,
  apiSettingsFromEnv,
} from "./api-settings.ts";
import {
  createApiApp,
  createInternalApiApp,
  isStorageUnavailable,
} from "./app.ts";
import { DatabaseIdentityStore } from "./auth.ts";
import { AuthAttemptKeys } from "./auth-attempts.ts";
import {
  installedRuntimeKinds,
  installedRuntimeVersions,
  launchableKindsFromEnv,
  loadSecretKey,
  runtimeVersionsFromEnv,
} from "./catalog-config.ts";
import {
  archivedEventSource,
  assertCheckpointBucketEncryption,
  assertCheckpointBucketProtection,
  checkpointGitMemoryBytesFromEnv,
  checkpointObjectRouteSigner,
  checkpointObjectStoreHost,
  checkpointObjectsAtStart,
  checkpointStorageConfigFromEnv,
  createApiCheckpoints,
  extensionBundleObjects,
  extensionBundleSource,
} from "./checkpoints.ts";
import {
  createComponentAddressHandler,
  routeComponentAddresses,
} from "./component-addresses.ts";
import {
  carryOperatorPrivateConnections,
  carryOperatorPrivateMcpServers,
  connectionNetworkCheck,
  privateConnectionOutbound,
  publicUpstreamJudge,
} from "./connection-network.ts";
import {
  assertConversationTurnDispatch,
  conversationRuntimeBearer,
  conversationRuntimeConfigFromEnv,
  createOperatorConversationTurns,
  createUnsolicitedConversationTurns,
  serveOperatorConversationTurns,
} from "./conversation-runtime.ts";
import { PostgresConversationTurnNotifier } from "./conversation-turn-notifier.ts";
import {
  createDatabaseAddresses,
  databaseComponent,
} from "./database-addresses.ts";
import { workerEgressHosts } from "./egress-allowlist.ts";
import {
  createEgressAuthorizer,
  egressAuthorizerConfigFromEnv,
  githubMcpGrantKeyOf,
  sessionTitleEgressUrlFromEnv,
  werftMcpGrantKeyOf,
} from "./egress-authorizer.ts";
import {
  createEgressDenialHandler,
  routeEgressDenials,
} from "./egress-denials.ts";
import { extensionDepsFor } from "./extension-deps.ts";
import {
  githubApiEnvWarnings,
  githubAppApiBaseFrom,
} from "./github-api-config.ts";
import { githubCallbackUrl } from "./github-link.ts";
import {
  githubPackagesConfigFromEnv,
  githubPackagesOutbound,
} from "./github-packages-config.ts";
import {
  carryOverGitHubWebhookSettings,
  createGitHubWebhookSettingsAdmin,
  githubWebhookUrlFrom,
} from "./github-webhook-settings.ts";
import {
  createInstallationConfigAdmin,
  sessionArchiveStatusOf,
} from "./installation-config.ts";
import {
  componentHostNames,
  createInstallationHosts,
  inspectedByDeployment,
  installationHostNames,
  proxyAddressesEndpoint,
  reportingHostComponents,
} from "./installation-hosts.ts";
import {
  createInstallationHostsHealth,
  INSTALLATION_HOSTS_FIX,
  installationHostsBeat,
} from "./installation-hosts-health.ts";
import { leftOutReporter, settingsSource } from "./installation-settings.ts";
import {
  createInstallationStatusReader,
  noDiskQuotaFromEnv,
  noDiskQuotaWarning,
} from "./installation-status.ts";
import { DatabaseApiKeyStore, generateApiKey, hashApiKey } from "./keys.ts";
import { internalApiPortFromEnv, serveApiApp } from "./listeners.ts";
import { createLoginSettingsAdmin } from "./login-settings.ts";
import { createLostCheckpointNoticesAdmin } from "./lost-checkpoint-notices.ts";
import { eventNeutralizer, startNeutralFill } from "./neutral-fields.ts";
import { endpointProblem } from "./oidc/provider-http.ts";
import { oneHostOutbound, outboundUnder } from "./outbound-http.ts";
import {
  createPackageHoldHandler,
  routePackageHolds,
} from "./package-holds.ts";
import {
  internalRouteOriginFromEnv,
  packagesMinReleaseAgeDaysFromEnv,
} from "./packages-config.ts";
import { PasswordChecks } from "./password-checks.ts";
import { createApiPool, createProbePool } from "./pool.ts";
import { createProviderAdmin } from "./provider-admin.ts";
import { createProviderLogin } from "./provider-login.ts";
import {
  createProxyAddressReader,
  proxyAddressesDirect,
} from "./proxy-addresses.ts";
import { createSlackEventsLimiter } from "./rate-limit.ts";
import { createReadinessProbe } from "./readiness.ts";
import { RequestTracing } from "./request-tracing.ts";
import { registerAgentCallerLimitsRoutes } from "./routes/access-control/agent-caller-limits.ts";
import { registerAgentIdentityRoutes } from "./routes/access-control/agent-identities.ts";
import { registerAgentUsageRoutes } from "./routes/access-control/agent-usage.ts";
import { registerApiKeyRoutes } from "./routes/access-control/api-keys.ts";
import { registerAuditLogRoutes } from "./routes/access-control/audit-log.ts";
import {
  registerAuthRoutes,
  registerPublicAuthRoutes,
} from "./routes/access-control/auth.ts";
import { registerCredentialBindingRoutes } from "./routes/access-control/credential-bindings.ts";
import { registerEnvVariableRoutes } from "./routes/access-control/env-variables.ts";
import {
  registerInviteRoutes,
  registerPublicInviteRoutes,
} from "./routes/access-control/invites.ts";
import { registerLinkedAccountRoutes } from "./routes/access-control/linked-accounts.ts";
import { registerLoginProviderRoutes } from "./routes/access-control/login-providers.ts";
import { registerLoginSettingsRoutes } from "./routes/access-control/login-settings.ts";
import { registerMemberRoutes } from "./routes/access-control/members.ts";
import { registerSessionShareRoutes } from "./routes/access-control/session-shares.ts";
import { registerTeamRoutes } from "./routes/access-control/teams.ts";
import { registerWorkspaceRoutes } from "./routes/access-control/workspaces.ts";
import { registerAgentPullRequestRoutes } from "./routes/action/agent-pull-request.ts";
import { registerPullRequestRoutes } from "./routes/action/pull-requests.ts";
import { registerPushRequestRoutes } from "./routes/action/push-requests.ts";
import {
  refuseDeletedAgents,
  registerAgentRoutes,
} from "./routes/agents/agents.ts";
import { werftMcpParts } from "./routes/extensions/builtin/werft-mcp.ts";
import { registerAgentWorkspaceMcpRoutes } from "./routes/extensions/mcp/agent-mcp.ts";
import {
  connectionEndpointProblem,
  connectionModelsOutbound,
  publicConnectionOutbound,
  workspaceMcpHostsFromEnv,
  workspaceMcpListed,
  workspaceMcpOutbound,
  workspaceMcpPolicy,
  workspaceMcpRedirectUri,
  workspaceMcpServerUrlProblem,
} from "./routes/extensions/mcp/workspace-mcp.ts";
import { registerWorkspaceMcpServerRoutes } from "./routes/extensions/mcp/workspace-mcp-servers.ts";
import {
  checkBeyondRequest,
  listingBeyondRequest,
  registerSkillRepositoryRoutes,
} from "./routes/extensions/skills/skill-repositories.ts";
import { registerSkillRoutes } from "./routes/extensions/skills/skills.ts";
import { registerAgentGitHubRoutes } from "./routes/github/agent-github.ts";
import { registerGitHubAppRoutes } from "./routes/github/github-app.ts";
import { registerGitHubPackagesRoutes } from "./routes/github/github-packages.ts";
import { registerGitHubRepositoryRoutes } from "./routes/github/github-repositories.ts";
import { registerGitHubSettingsRoutes } from "./routes/github/github-settings.ts";
import { registerGitHubWebhookRoutes } from "./routes/github/github-webhook.ts";
import { registerGitHubWebhookSettingsRoutes } from "./routes/github/github-webhook-settings.ts";
import {
  registerGitHubWorkRoutes,
  registerSessionAttributionRoutes,
  registerSessionOutcomeRoutes,
} from "./routes/github/github-work.ts";
import { registerInstallationConfigRoutes } from "./routes/limits/installation-config.ts";
import { registerInstallationStatusRoutes } from "./routes/limits/installation-status.ts";
import { registerLostCheckpointNoticeRoutes } from "./routes/limits/lost-checkpoint-notices.ts";
import { registerMemoryRefusalRoutes } from "./routes/memory/memory-refusals.ts";
import {
  registerAchievementRoutes,
  registerSessionAchievementRoutes,
} from "./routes/sessions/achievements.ts";
import { registerCloseRoutes } from "./routes/sessions/close.ts";
import { registerEventRoutes } from "./routes/sessions/events.ts";
import {
  registerInstallationSettingsRoutes,
  registerSettingsConsoleRoutes,
} from "./routes/sessions/installation-settings.ts";
import { registerInterruptRoutes } from "./routes/sessions/interrupt.ts";
import { registerSessionOutputRoutes } from "./routes/sessions/outputs.ts";
import { registerPauseRoutes } from "./routes/sessions/pause.ts";
import { registerPendingRoutes } from "./routes/sessions/pending.ts";
import { registerReceiptRoutes } from "./routes/sessions/receipts.ts";
import { registerSessionRoutes } from "./routes/sessions/sessions.ts";
import { registerConversationTurnRoutes } from "./routes/surface/conversation-turns.ts";
import { registerSlackAppRoutes } from "./routes/surface/slack-apps.ts";
import { registerSlackBindingRoutes } from "./routes/surface/slack-bindings.ts";
import { registerSlackChannelRoutes } from "./routes/surface/slack-channels.ts";
import { registerSlackEventRoutes } from "./routes/surface/slack-events.ts";
import { registerSlackInstallRoutes } from "./routes/surface/slack-install.ts";
import { registerSlackInstructionsHeadRoutes } from "./routes/surface/slack-instructions-head.ts";
import { registerSlackInteractionRoutes } from "./routes/surface/slack-interactions.ts";
import { registerSlackJudgmentRoutes } from "./routes/surface/slack-judgments.ts";
import { registerSlackNoticeRoutes } from "./routes/surface/slack-notice.ts";
import { registerSlackSecretRoutes } from "./routes/surface/slack-secrets.ts";
import { registerSlackSettingsRoutes } from "./routes/surface/slack-settings.ts";
import { registerUsageRoutes } from "./routes/usage/usage.ts";
import { registerInternalApiRoutes } from "./routes/workers/internal.ts";
import { PostgresSessionNotifier } from "./session-notifier.ts";
import { createShutdown } from "./shutdown.ts";
import {
  consoleOriginFrom,
  slackApiUrlFrom,
  slackEnvWarnings,
  slackIssuerFrom,
} from "./slack-config.ts";
import { createSlackOidcTransport, signInWithSlackOff } from "./slack-link.ts";
import { createSlackNoticeService } from "./slack-notice-service.ts";
import {
  carryOverSlackSettings,
  createSlackSettingsAdmin,
  slackEventsBaseOf,
} from "./slack-settings.ts";
import { createStartupWait } from "./startup-wait.ts";
import {
  runStorageCounterCheck,
  STORAGE_COUNTER_CHECK_TIMEOUT_MS,
  scheduleStorageCounterCheck,
} from "./storage-counter-check.ts";
import { installedToolCatalogView } from "./tool-catalogs.ts";
import {
  startTelemetryIngest,
  warnCollectorOnEgressAllowlist,
} from "./tracing-startup.ts";

const authMode = process.env.AUTH_MODE;
const databaseUrl = process.env.DATABASE_URL;

// The sessions API is storage-backed, so a process without a database would
// advertise routes it cannot serve; refuse to start instead.
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const logger = createLogger();
// A bad OTEL_* value throws here and stops the process at startup. The SDK
// adapter is only loaded when tracing is on.
const tracingSettings = parseTracingSettings(process.env);
warnCollectorOnEgressAllowlist(tracingSettings, process.env, logger);
const telemetry = createTelemetryPolicy(tracingSettings);
const otelTracer =
  tracingSettings === undefined
    ? undefined
    : (await import("@werft-ai/observability/otel")).createOtelTracer(
        tracingSettings,
      );
const tracer: Tracer = otelTracer ?? noopTracer;
const limits = (() => {
  try {
    return installationLimitsFromEnv(process.env);
  } catch (error) {
    // Every problem in one line before the process dies, so the operator
    // fixes the env file once instead of once per variable.
    if (error instanceof InstallationConfigError) {
      logger.error("Refusing to start: installation limits are invalid", {
        problems: error.problems,
      });
    }
    throw error;
  }
})();
const settings = (() => {
  try {
    return apiSettingsFromEnv(process.env);
  } catch (error) {
    if (error instanceof ApiSettingsError) {
      logger.error("Refusing to start: API settings are invalid", {
        problems: error.problems,
      });
    }
    throw error;
  }
})();
const secretKey = loadSecretKey(process.env);

// Checked before the pool exists: a bucket that is missing is a startup
// error, not a warning, unless the operator said there is none.
const checkpointStorage = checkpointStorageConfigFromEnv(process.env);
const checkpointGitMemoryBytes = checkpointGitMemoryBytesFromEnv(process.env);
const internalRouteOrigin = internalRouteOriginFromEnv(process.env);
const installationProfile = installationProfileFromEnv(process.env);
const noDiskQuota = noDiskQuotaFromEnv(process.env);
const startupWait = createStartupWait({ logger });
if (internalRouteOrigin === null) {
  logger.warn(
    "EXECUTION_EGRESS_PROXY_URL is not set for the API; a push is refused for adding any packages route path, on whatever host",
    {},
  );
}
if (noDiskQuota) {
  logger.warn(noDiskQuotaWarning(installationProfile), {
    profile: installationProfile,
  });
}
if (checkpointStorage === "disabled") {
  logger.warn(
    "Checkpoint object store is disabled; every checkpoint will be refused and no session can be restored",
    {},
  );
} else if (checkpointStorage.protection === "unversioned") {
  logger.warn(
    "Checkpoint objects are not pinned by version or held; an object deleted or overwritten after its checkpoint committed is found at restore, not prevented",
    { bucket: checkpointStorage.bucket },
  );
} else {
  await startupWait(
    "object store",
    () => assertCheckpointBucketProtection(checkpointStorage),
    isObjectStoreUnreachable,
  );
}
if (checkpointStorage !== "disabled") {
  await startupWait(
    "object store",
    () =>
      assertCheckpointBucketEncryption(checkpointStorage, {
        warn: (message, fields) => logger.warn(message, fields),
      }),
    isObjectStoreUnreachable,
  );
}

const pool = createApiPool(databaseUrl, logger);
// Before anything below reads it: the passes that run once per start leave
// what they could not read to the next start.
await startupWait(
  "database",
  () => pool.query("SELECT 1"),
  isStorageUnavailable,
);
const db = drizzle(pool, { schema });
const installationConfigStore = createPostgresInstallationConfigStore(db);
const installationConfig = createInstallationConfigSource({
  store: installationConfigStore,
  warn: (message, fields) => logger.warn(message, fields ?? {}),
});
const catalogRepositoryStore = createPostgresCatalogRepositoryStore(db);
const installationSettings = settingsSource({
  store: createPostgresInstallationSettingsStore(db, secretKey),
});
const reportLeftOut = leftOutReporter((message, fields) =>
  logger.warn(message, fields),
);
const catalogRegistry = createCatalogRegistry({
  repositories: catalogRepositoryStore,
  generation: { read: () => readSettingsGeneration(db) },
  settings: {
    async read() {
      const snapshot = await installationSettings.read();
      reportLeftOut(snapshot);
      return snapshot;
    },
  },
});
const runtimeVersions = runtimeVersionsFromEnv(process.env);
const launchableKind = launchableKindsFromEnv(process.env);
const catalog = registryCatalog(
  {
    repositories: {},
    ...(runtimeVersions === undefined
      ? {}
      : { runtime_versions: runtimeVersions }),
    tool_catalogs: installedToolCatalogView,
  },
  catalogRegistry,
  (rows, settings) => withConsoleRepositories(rows, settings?.repositories),
);
const logCatalog = (message: string): void => {
  logger.info(message, {
    connections: Object.keys(catalog.connections).length,
    repositories: Object.keys(catalog.repositories).length,
  });
};
const refreshCatalog = (): void => {
  catalogRegistry.refresh(CATALOG_REFRESH_MS).catch((error: unknown) => {
    logger.warn("Installation settings could not be read; retrying", {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  });
};
const CATALOG_READ_RETRY_MS = 30_000;
const readCatalog = (): void => {
  catalogRegistry.refresh().then(
    () => {
      logCatalog("Session catalog loaded");
      setInterval(refreshCatalog, CATALOG_REFRESH_MS).unref();
    },
    (error: unknown) => {
      logger.warn("Installation settings could not be read; retrying", {
        error_name: error instanceof Error ? error.name : typeof error,
      });
      setTimeout(readCatalog, CATALOG_READ_RETRY_MS).unref();
    },
  );
};
readCatalog();
const neutralize = eventNeutralizer(logger);
startNeutralFill(db, neutralize, logger, () => catalogRegistry.refresh());
scheduleStorageCounterCheck(() =>
  runStorageCounterCheck(
    () =>
      checkStorageCounter(db, { timeoutMs: STORAGE_COUNTER_CHECK_TIMEOUT_MS }),
    logger,
  ),
);
// Links from before the posting columns: each start moves the `summary` ones
// left, so a failed start tries again on the next.
moveSummaryLinks(db).then(
  (moved) => {
    if (moved > 0) logger.info("Summary session links moved", { links: moved });
  },
  (error: unknown) => {
    logger.warn(
      "Summary session links could not be moved; the next start tries again",
      { error_name: error instanceof Error ? error.name : typeof error },
    );
  },
);
// The Codex engine is gone: each start and every ten minutes after delete
// its stored releases, sessions and connections, and what an older replica
// still writes during a rolling upgrade. The line carries counts and
// failure codes only. A run still going when the next is due skips it.
const CODEX_PURGE_INTERVAL_MS = 10 * 60_000;
let codexPurgeRunning = false;
const purgeCodex = async () => {
  if (codexPurgeRunning) return;
  codexPurgeRunning = true;
  try {
    const purged = await purgeStoredCodex(db);
    const counts = {
      agents: purged.agents,
      releases: purged.releases,
      sessions: purged.sessions,
      activation_events: purged.activationEvents,
      connections: purged.connections,
      credentials: purged.credentials,
      drafts: purged.drafts,
      child_rows: purged.childRows,
      failed: purged.failed,
    };
    if (Object.values(counts).every((count) => count === 0)) return;
    if (purged.failed > 0) {
      logger.warn("Stored Codex rows deleted", {
        ...counts,
        failures: Object.entries(purged.failures)
          .map(([failure, count]) => `${failure}:${count}`)
          .join(","),
      });
    } else logger.info("Stored Codex rows deleted", counts);
  } catch (error) {
    logger.warn(
      "Stored Codex rows could not be deleted; the next run tries again",
      { error_name: error instanceof Error ? error.name : typeof error },
    );
  } finally {
    codexPurgeRunning = false;
  }
};
void purgeCodex();
setInterval(() => void purgeCodex(), CODEX_PURGE_INTERVAL_MS).unref();
// Linked sessions from before their parent conversation was kept; each start
// fills what is left, so one that failed or had no person is tried again.
fillSessionParents(db).then(
  ({ filled, skipped, failed }) => {
    if (filled > 0) {
      logger.info("Parent conversations filled", { sessions: filled });
    }
    if (skipped.no_person + skipped.no_membership > 0) {
      logger.info("Linked DM sessions left without a parent conversation", {
        no_person: skipped.no_person,
        no_membership: skipped.no_membership,
      });
    }
    for (const { sessionId, error } of failed) {
      logger.warn(
        "A session's parent conversation could not be filled; the next start tries again",
        {
          session_id: sessionId,
          error_name: error instanceof Error ? error.name : typeof error,
        },
      );
    }
  },
  (error: unknown) => {
    logger.warn(
      "Sessions without a parent conversation could not be read; the next start tries again",
      { error_name: error instanceof Error ? error.name : typeof error },
    );
  },
);
if (checkpointStorage !== "disabled") {
  const forgotten = await startupWait(
    "object store",
    () =>
      checkpointObjectsAtStart(checkpointStorage, {
        hasUncollectedCheckpoint: () => hasUncollectedCheckpoint(db),
        forget: (stillLost) =>
          forgetLostCheckpointsAtStart(db, new Date(), stillLost),
      }),
    isObjectStoreUnreachable,
  );
  if (forgotten) {
    logger.warn(
      "The object store came back empty, so the checkpoints it held were given up at start (CHECKPOINT_OBJECTS_LOST=forget); the recovery_required sessions wait for a recovery decision",
      {
        bucket: checkpointStorage.bucket,
        sessions: forgotten.held.length + forgotten.unchanged.length,
        recovery_required: forgotten.held,
        unchanged: forgotten.unchanged,
      },
    );
  }
}
const checkpoints = createApiCheckpoints(
  db,
  checkpointStorage,
  checkpointGitMemoryBytes,
  () => installationConfig.get("checkpoint_workspace_limit_bytes"),
);
const credentialBindings = createPostgresCredentialBindingStore(db);
const slackGuests = createPostgresSlackGuestSetting(db);
const sessionShares = createPostgresSessionShareStore(db);
const slackSecretStore = () => createPostgresSecretStore(db, secretKey);
const slackAppStore = createPostgresSlackAppStore(db, secretKey);
const slackChannelMembers = wireSlackChannelMembers({
  apiUrl: slackApiUrlFrom(process.env),
  appStore: slackAppStore,
  secrets: slackSecretStore,
  store: createPostgresChannelMemberStore(db),
  storageUnavailable: isStorageUnavailable,
  logger,
});
const authorization = createAuthorizationPolicy({
  ...(authMode === "none"
    ? {}
    : { identity: createDatabaseIdentityReader(db) }),
  agents: createDatabaseAgentAuthority(db),
  credentials: credentialBindings,
  slackGuests,
  sessions: sessionShares,
  channelMembers: slackChannelMembers,
  decisions: createPostgresDecisionLog(db),
  storageUnavailable: isStorageUnavailable,
  logger,
});
const agentStore = createPostgresAgentStore(db);
const surfaceBindingStore = createPostgresSurfaceBindingStore(db);
const {
  api: slackBotApi,
  join: slackJoin,
  welcome: slackWelcome,
} = wireSlackBot({
  apiUrl: slackApiUrlFrom(process.env),
  appStore: slackAppStore,
  secrets: slackSecretStore,
  bindings: surfaceBindingStore,
  agents: agentStore,
  outbox: createPostgresSlackOutboxStore(db),
  logger,
});
// Asked for every turn a session takes, from the web, a key or Slack, and
// by its MCP calls once Slack's word on a channel has grown old.
const sessionPlace = wireSlackSessionPlace({
  apiUrl: slackApiUrlFrom(process.env),
  appStore: slackAppStore,
  secrets: slackSecretStore,
  bindings: surfaceBindingStore,
  channels: createPostgresSessionPlaceChannels(db),
});
const githubSettingsStore = createPostgresGitHubSettingsStore(db);
const extensionDeps = extensionDepsFor(db);
const agents = createAgentService({
  authorization,
  store: agentStore,
  catalog,
  credentials: credentialBindings,
  githubSettings: githubSettingsStore,
  repositoryCeiling: (workspaceId) =>
    workspaceRepositoryCeiling(db, workspaceId),
  welcome: slackWelcome,
  keys: createPostgresWorkspaceKeyStore(db),
  runtimes: installedRuntimeVersions,
  releaseInstructions: wireReleaseInstructions({
    catalog,
    gate: () => github,
    descriptors: installedDescriptors,
    logger,
  }),
  extensions: extensionDeps,
});
const archivedEvents = archivedEventSource(checkpointStorage);
const sessions = createSessionService({
  originWording: slackOriginWording,
  authorization,
  inputs: createPostgresSessionUnitOfWork(db),
  controls: createPostgresSessionControl(db, {
    connect: () => pool.connect(),
    logger,
  }),
  reader: createPostgresSessionReader(db, {
    logger,
    neutralize,
    ...(archivedEvents === undefined ? {} : { archivedEvents }),
  }),
  catalog,
  releases: { ...agents, ...newSessionGitHubReaders(db) },
  extensions: extensionDeps,
  credentials: credentialBindings,
  callerLimits: createPostgresCallerLimitGate(db, logger),
  launchable: (spec) => launchableKind(spec.runtime.kind),
  limits: installationConfig.sessionLimits,
  place: sessionPlace,
});
const sessionOutputs = createSessionOutputService({
  sessions,
  source: checkpoints.outputs,
});
// The same limits admission and dispatch run under, so what this reports is
// what the gates enforce; the worker limits are what the next launch takes.
const usage = createUsageService({
  authorization,
  reader: createPostgresUsageReader(db),
  limits: async () => ({
    ...limits,
    ...(await installationConfig.sessionLimits()),
    ...(await installationConfig.workerLimits()),
  }),
});
const pendingRequests = createPendingRequestService({
  authorization,
  store: createPostgresPendingRequests(db),
});
const members = createMemberService({
  authorization,
  store: createPostgresMemberStore(db),
  sessions: sessionShares,
});
const slackInstallStore = createPostgresSlackInstallStore(db);
const slackIdentityStore = createPostgresAgentIdentityStore(db);
const agentIdentities = createAgentIdentityService({
  authorization,
  store: slackIdentityStore,
});
const { tokenRevoked: slackTokenRevoked, channelKinds: slackChannelKinds } =
  wireSlackChannels({
    api: slackBotApi,
    appStore: slackAppStore,
    secrets: slackSecretStore,
    identities: slackIdentityStore,
    installs: slackInstallStore,
    bindings: surfaceBindingStore,
    onTokenRevokedError: (error) =>
      logger.warn("Slack token_revoked could not revoke the install", {
        error: messageOf(error),
      }),
  });
const slackBindings = createSurfaceBindingService({
  authorization,
  store: surfaceBindingStore,
  channels: slackChannelKinds,
  join: slackJoin,
  welcome: slackWelcome,
});
const slackJudgments = createJudgmentReviewService({
  authorization,
  store: createPostgresJudgmentReviewStore(db),
});
const conversationTurnList = createConversationTurnListService({
  authorization,
  agents: agentStore,
  store: createPostgresConversationTurnListStore(db),
});
const memoryRefusalList = createMemoryRefusalListService({
  authorization,
  agents: agentStore,
  store: createPostgresMemoryRefusalListStore(db),
});
const slackInstructionsHead = createInstructionsHeadService({
  authorization,
  agents: agentStore,
  heads: wireBranchHeads({ catalog, gate: () => github, logger }),
});
const linkedAccounts = createLinkedAccountService({
  authorization,
  store: createPostgresLinkedAccountStore(db),
});
const slackIssuer = slackIssuerFrom(process.env);
for (const warning of slackEnvWarnings(process.env)) logger.warn(warning, {});
for (const warning of githubApiEnvWarnings(process.env)) {
  logger.warn(warning, {});
}
const { api: slackConfigApi, tokens: slackConfigTokens } = wireSlackConfig({
  apiUrl: slackApiUrlFrom(process.env),
  tokenStore: createPostgresSlackConfigTokenStore(db, secretKey),
});
const consoleOrigin = consoleOriginFrom(process.env);
if (consoleOrigin === null) {
  logger.warn(
    "Slack apps cannot be created (CONSOLE_ORIGIN unset): their OAuth redirect is on the console's origin",
    {},
  );
}
const slackLinkOff = signInWithSlackOff(consoleOrigin, true);
if (slackLinkOff !== null) logger.warn(slackLinkOff, {});
const { store: slackSettingsStore } = carryOverSlackSettings({
  env: process.env,
  store: createPostgresSlackSettingsStore(db),
  consoleOrigin,
  warn: (message, fields) => logger.warn(message, fields ?? {}),
  retryMs: CATALOG_READ_RETRY_MS,
});
const slackEventsBase = slackEventsBaseOf(slackSettingsStore, consoleOrigin);
const installationConfigAdmin = createInstallationConfigAdmin({
  authorization,
  source: installationConfig,
  store: installationConfigStore,
  sessionArchive: sessionArchiveStatusOf(checkpointStorage),
});
const lostCheckpointNoticesAdmin = createLostCheckpointNoticesAdmin({
  authorization,
  store: {
    open: () => openLostCheckpointNotices(db),
    close: (input) => closeLostCheckpointNotices(db, input),
  },
});
const installationStatusReader = createInstallationStatusReader({
  authorization,
  status: { profile: installationProfile, no_disk_quota: noDiskQuota },
  // Declared with the hosts below; read only once a request comes.
  installationHosts: () => hostsHealth.state(),
});
const slackActiveReleaseWarning: SlackServicesStageDeps["activeReleaseWarning"] =
  async (workspaceId, agentId) => {
    const release = (await agentStore.get(workspaceId, agentId))
      ?.active_release;
    if (!release) return { code: "no_active_release" };
    try {
      await resolveAgentRelease(
        { store: agentStore, catalog },
        workspaceId,
        release.id,
      );
    } catch (error) {
      if (
        error instanceof SessionServiceError &&
        error.code === "RELEASE_SPEC_UNAVAILABLE"
      ) {
        return { code: "release_unavailable", release_id: release.id };
      }
      throw error;
    }
    // Missing and dropped from the catalog take the same fix: a new release.
    return (await releaseStartableIn(db, catalog, workspaceId, release))
      ? null
      : { code: "repository_required", release_id: release.id };
  };
const {
  secrets: slackSecrets,
  signingSecrets: slackSigningSecrets,
  channels: slackChannels,
  apps: slackApps,
  events: slackEvents,
  install: slackInstall,
  linkApps: slackLinkApps,
} = wireSlackServices({
  authorization,
  appStore: slackAppStore,
  secrets: slackSecretStore,
  config: { api: slackConfigApi, tokens: slackConfigTokens },
  botApi: slackBotApi,
  welcome: slackWelcome,
  tokenRevoked: slackTokenRevoked,
  agentAuthority: createDatabaseAgentAuthority(db),
  inbox: createPostgresSlackInboundEventStore(db),
  sourceMarks: createPostgresSlackSourceMarkStore(db),
  mirrorEchoes: createPostgresSlackOutboxStore(db),
  identities: slackIdentityStore,
  installs: slackInstallStore,
  bindings: surfaceBindingStore,
  installStates: slackInstallStore,
  consoleOrigin,
  eventsPublicUrl: slackEventsBase,
  appKind: (workspaceId, slackAppId) =>
    slackAppKind(db, workspaceId, slackAppId),
  activeReleaseWarning: slackActiveReleaseWarning,
  logger,
});
// Once per start: an agent app whose manifest lacks only the events this
// build subscribes to is sent them, so a deploy needs no recheck per agent.
void slackApps
  .syncAgentAppManifests()
  .then((summary) => {
    if (summary.checked > 0)
      logger.info("Slack app manifests checked", summary);
  })
  .catch((error: unknown) =>
    logger.warn("The Slack app manifest check failed", {
      error_name: error instanceof Error ? error.name : typeof error,
    }),
  );
const slackNotices = createSlackNoticeService({ authorization, db });
const slackSettingsAdmin = createSlackSettingsAdmin({
  authorization,
  store: slackSettingsStore,
  consoleOrigin,
  resend: (slackAppIds, waitMs) =>
    slackApps.resendAgentAppEvents(slackAppIds, waitMs),
});
const credentialBindingService = createCredentialBindingService({
  authorization,
  store: credentialBindings,
});
const envVariableService = createEnvVariableService({
  authorization,
  store: createPostgresEnvVariableStore(db),
});
const workspaceMcpHosts = workspaceMcpHostsFromEnv(process.env);
// The egress proxy's authorizer, on a port of its own that no
// worker allowlist names. Read before anything listens, so a half-set pair
// stops the process instead of starting an API whose workers cannot reach
// their provider.
const egressAuthorizer = egressAuthorizerConfigFromEnv(process.env);
// Kept off every upstream registered as private, at registration and in
// each grant's deny list. A value that names no host stops the start.
const componentHosts = componentHostNames(process.env);
if (componentHosts === null) {
  logger.warn(
    "INSTALLATION_COMPONENT_HOSTS is not set: nothing private is registered or granted; compose and the chart set it",
    {},
  );
}
// The components whose processes report their own addresses. A name the
// component list does not hold stops the start; with none named the API
// starts, warns and opens nothing private.
const reportingComponents = reportingHostComponents(
  process.env,
  componentHosts,
);
const reportingHosts =
  reportingComponents === null ? null : [...reportingComponents.keys()];
if (componentHosts !== null && reportingHosts === null) {
  logger.warn(
    "INSTALLATION_REPORTING_HOSTS is not set: nothing private is registered or granted; compose and the chart set it",
    {},
  );
}
// Where each egress proxy process is asked for its own addresses, under the
// authorizer's bearer. With no place to ask, or no bearer to ask under, the
// API starts, warns and opens nothing private.
const proxyAddresses = proxyAddressesEndpoint(process.env, reportingHosts);
if (
  reportingHosts !== null &&
  (proxyAddresses === null || egressAuthorizer === null)
) {
  logger.warn(
    "INSTALLATION_PROXY_ADDRESSES_URL or the egress authorizer is not set: nothing private is registered or granted; compose and the chart set both",
    {},
  );
}
// Off the pool requests are served from: a request reads the reports while
// it holds a connection of that pool (an MCP token is refreshed inside a
// transaction), and on that pool ten of those would wait on one another.
// Two: one read goes on beside one write a slow database holds; behind two
// writes a read waits for one to come free, 2 seconds at most.
const addressPool = createAddressPool(databaseUrl, logger, "api-addresses", 2);
const addressDb = drizzle(addressPool, { schema });
// This process's own, for the other replicas: a name answers each of them
// with one address of it.
const addressReports = startAddressReports({
  report: async (report) => {
    await reportComponentAddresses(addressDb, { component: "api", ...report });
  },
  failed: (error) =>
    logger.warn(
      "Own addresses not reported; nothing private is registered or granted by a replica that cannot tell them",
      // The name alone: a failed query's message spells out its parameters.
      { error: error instanceof Error ? error.name : "error" },
    ),
  unsaid: (error) =>
    logger.warn(STOP_UNSAID, {
      error: error instanceof Error ? error.name : "error",
    }),
});
// Rows last reported over an hour ago: processes long gone, and read by
// nothing since five minutes after that report.
setInterval(
  () => void forgetComponentAddresses(addressDb, 60 * 60_000).catch(() => {}),
  10 * 60_000,
).unref();
// Where the database is one of the installation's own services, its server
// says nothing of itself and its name answers with one address: its
// addresses are read from the server whenever the hosts are told. A
// database the deployment does not run is held off by name and answer.
const databaseHost = databaseComponent(databaseUrl, componentHosts);
if (databaseHost === null) {
  logger.info(
    "The database server's addresses are not read: DATABASE_URL names none of this installation's components, so the database is held off by its name and what the name answers with",
    {},
  );
} else {
  logger.info(
    "The database server's addresses are read whenever this installation's hosts are told: DATABASE_URL names one of its components",
    { component: databaseHost },
  );
}
// Since when the hosts cannot be told, and why: past a restart's window an
// error says what to fix, as every public model call waits on them too.
const hostsHealth = createInstallationHostsHealth({
  stuck: (cause, forMs) =>
    logger.error(
      "The installation's own addresses have not been told for longer than a restart takes: every public model call, model list read and workspace MCP request waits on them, and a model call fails once the egress proxy stops holding it",
      {
        reason_code: "installation_hosts_pending",
        cause: cause ?? "untold",
        for_ms: forMs,
        fix:
          cause === null
            ? "the warnings before this line name what did not answer"
            : INSTALLATION_HOSTS_FIX[cause],
      },
    ),
  recovered: (forMs) =>
    logger.info("The installation's own addresses are told again", {
      for_ms: forMs,
    }),
});
const databaseAddresses =
  databaseHost === null
    ? null
    : createDatabaseAddresses({
        read: () => databaseServerAddresses(addressDb),
        changed: (addresses) =>
          logger.info("The database server's addresses, as it lists them", {
            addresses,
          }),
        failed: (problem) => {
          logger.warn(
            "The database server's addresses could not be read; nothing private is registered or granted until they are",
            { problem },
          );
        },
      });
// The proxies' silence told on every ask and cleared once they all answer.
const toldEachAsk =
  (
    ask: (
      addresses: readonly string[],
      heard?: (said: readonly string[]) => void,
    ) => Promise<readonly string[] | null>,
  ): typeof ask =>
  async (addresses, heard) => {
    const said = await ask(addresses, heard);
    if (said === null) hostsHealth.noted("egress_proxy_silent");
    else hostsHealth.cleared("egress_proxy_silent");
    return said;
  };
const askInstallationHosts = createInstallationHosts({
  // Null when the deployment names none: no private upstream then.
  components: componentHosts,
  reporting: reportingHosts,
  // With nowhere to ask the proxies, or no bearer to ask under, what to
  // ask cannot be told, and neither can the list.
  direct:
    proxyAddresses === null || egressAuthorizer === null
      ? null
      : [
          ...(databaseAddresses === null
            ? []
            : [
                // Told on every ask, not only when the problem changes: a
                // cause that cleared must give way to one that stays.
                () =>
                  databaseAddresses.read().then(
                    (addresses) => {
                      hostsHealth.cleared("database_function_refused");
                      hostsHealth.cleared("database_addresses_unreadable");
                      return addresses;
                    },
                    (error: unknown) => {
                      if (error instanceof DatabaseServerAddressesError) {
                        hostsHealth.noted(
                          error.problem === "refused"
                            ? "database_function_refused"
                            : "database_addresses_unreadable",
                        );
                      }
                      throw error;
                    },
                  ),
              ]),
          proxyAddressesDirect({
            host: proxyAddresses.host,
            ask: toldEachAsk(
              createProxyAddressReader({
                port: proxyAddresses.port,
                token: egressAuthorizer.token,
                unsaid: (reason) => {
                  logger.warn(
                    "An egress proxy did not say its own addresses; nothing private is registered or granted until every one does",
                    { reason },
                  );
                },
              }),
            ),
          }),
        ],
  reported: () =>
    reportedComponentAddresses(addressDb, COMPONENT_ADDRESS_TIMES),
  // A name answers only with its own component's processes: a row a killed
  // process of another component left covers nothing under this name.
  ...(reportingComponents === null ? {} : { componentOf: reportingComponents }),
  self: "api",
  inspected: inspectedByDeployment(process.env),
  uninspected: () => {
    hostsHealth.noted("address_unreported");
    logger.warn(
      "No running scheduler reports the addresses of the containers that report none; nothing private is registered or granted until one does",
      {},
    );
  },
  unreported: (host) => {
    hostsHealth.noted("address_unreported");
    logger.warn(
      "An installation component answers with an address no process reported; nothing private is registered or granted until one does",
      { host },
    );
  },
  overflowed: () => hostsHealth.noted("too_many_hosts"),
  unanswered: (host, reason) => {
    hostsHealth.noted("component_unresolved");
    logger.warn(
      "An installation host did not answer; nothing private is registered or granted until it does",
      { host, reason },
    );
  },
  names: [
    ...new Set([
      ...installationHostNames(process.env),
      // The object store as its signer addresses it: with no endpoint set
      // that is the bucket's own name at AWS, which a private zone may
      // answer with an address inside.
      ...(checkpointStorage === "disabled"
        ? []
        : [checkpointObjectStoreHost(checkpointStorage)]),
    ]),
  ],
});
// Every ask is watched for how long the hosts go untold. A throw is an
// untold list too.
const installationHosts: typeof askInstallationHosts = async (watch) => {
  let list: readonly string[] | null = null;
  try {
    list = await askInstallationHosts(watch);
    return list;
  } finally {
    hostsHealth.listed(list);
  }
};
// Asked once now, so a list that never comes is timed from the start.
void installationHosts().catch(() => {});
// Asked on a timer too, not only when a private grant is: a replica that
// has given none for a while still learns the addresses its hosts hold, and
// so keeps one denied for the five minutes after the name leaves it.
setInterval(() => void installationHosts().catch(() => {}), 30_000).unref();
// Untold, they are asked again on the watch's beat rather than half a
// minute on: a component that reported just after the first ask is not
// called stuck.
const hostsBeat = installationHostsBeat(hostsHealth, installationHosts);
setInterval(() => void hostsBeat(), 5_000).unref();
// A refusal for hosts that cannot be told says why, where the database is
// what could not tell.
const connectionNetworkJudged = connectionNetworkCheck(
  installationHosts,
  undefined,
  (error) => {
    if (!(error instanceof DatabaseServerAddressesError)) return null;
    return error.problem === "refused"
      ? "database_function_refused"
      : "database_addresses_unreadable";
  },
);
// Each endpoint held for hosts that cannot be told is logged under its own
// word: a public one held too says a component (most often the egress
// proxy) has not said its addresses, not that the endpoint is private.
const connectionNetwork = async (endpoint: string) => {
  const judged = await connectionNetworkJudged(endpoint);
  if (
    "problem" in judged &&
    (judged.problem === "installation_hosts_unavailable" ||
      judged.problem === "installation_hosts_pending")
  ) {
    logger.warn(
      judged.problem === "installation_hosts_pending"
        ? "A public endpoint was held: the installation's own addresses cannot be told, as an egress proxy or component has not said them, and a public address may be one of them"
        : "An internal-network endpoint was held: the installation's own addresses cannot be told",
      { reason_code: judged.problem, cause: judged.cause ?? "none" },
    );
  }
  return judged;
};
/** The installation's own hosts as keys; null while they cannot be told. */
const installationOwn = async (): Promise<ReadonlySet<string> | null> => {
  const own = await installationHosts();
  return own === null ? null : new Set(own);
};
const workspaceMcpStore = createPostgresWorkspaceMcpStore(db, secretKey);
const workspaceMcp = createWorkspaceMcpService({
  authorization,
  store: workspaceMcpStore,
  secretStoreOn: secretKey !== null,
  remote: {
    // A host on the operator's private list is held off the installation's
    // own too: a private server's authorization server on another origin,
    // and a server from before the network column, are sent to under this.
    http: workspaceMcpOutbound(workspaceMcpHosts, undefined, installationOwn),
    allowsUrl: (url) =>
      endpointProblem(url, workspaceMcpPolicy(workspaceMcpHosts)) === null,
  },
  serverUrlProblem: workspaceMcpServerUrlProblem,
  // The one judgment a model connection's endpoint has too.
  serverNetwork: connectionNetwork,
  publicRemote: {
    // Judged again on every request: a name registered as public may since
    // answer with one of the installation's own addresses.
    http: outboundUnder({
      plainHttp: "refuse",
      privateHosts: [],
      registeredPublic: { own: installationOwn },
    }),
    allowsUrl: (url) =>
      endpointProblem(url, { plainHttp: "refuse", privateHosts: [] }) === null,
  },
  privateRemote: {
    http: privateConnectionOutbound(installationHosts),
    allowsUrl: (url) => {
      const { protocol } = new URL(url);
      return protocol === "https:" || protocol === "http:";
    },
  },
  redirectUriFor: (serverId) =>
    workspaceMcpRedirectUri(consoleOrigin, serverId),
});
const apiKeys = createApiKeyService({
  authorization,
  store: createPostgresWorkspaceKeyStore(db),
  mint: () => {
    const secret = generateApiKey();
    return { secret, hash: hashApiKey(secret) };
  },
});
const shares = createSessionShareService({
  authorization,
  store: sessionShares,
});
const teams = createTeamService({
  authorization,
  store: createPostgresTeamStore(db),
});
const judgeConnections = settingsJudgeConnections(catalogRegistry);
const achievementRules = createAchievementRuleService({
  authorization,
  store: createPostgresAchievementRuleStore(db),
  judgeConnections,
});
const settingsDocumentStore = createPostgresSettingsDocumentStore(
  db,
  secretKey,
);
// The write already committed; the periodic refresh picks it up if this fails.
const rereadSettings = () =>
  catalogRegistry.refresh().catch((error: unknown) => {
    logger.warn("Installation settings could not be reread after a write", {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  });
const settingsDocument = createSettingsDocumentService({
  authorization,
  store: settingsDocumentStore,
  reread: rereadSettings,
});
const settingsConsole = createSettingsConsoleService({
  authorization,
  store: settingsDocumentStore,
  leftOut: () => catalogRegistry.settings?.left_out ?? [],
  secretStoreOn: true,
  credentialHosts: workspaceMcpHosts?.credential ?? null,
  reread: rereadSettings,
  endpointNetwork: connectionNetwork,
  discovery: {
    connection: (id) => catalogRegistry.settings?.connections[id],
    urlProblem: (url) => connectionEndpointProblem(workspaceMcpHosts, url),
    // A connection from before its network was written down: its host on
    // the operator's private list is held off the installation's own too.
    http: connectionModelsOutbound(
      workspaceMcpHosts,
      undefined,
      installationOwn,
    ),
    publicHttp: publicConnectionOutbound(installationOwn),
    privateHttp: privateConnectionOutbound(installationHosts),
    log: (fields) => logger.info("Connection model list read", fields),
    caughtUp: () => catalogRegistry.caughtUp(),
  },
});
// Not awaited: each name is resolved, and until a row is carried the proxy's
// own lists hold it as they did. Both passes end on shutdown (wired below,
// where it is made).
const carryStop = new AbortController();
void carryOperatorPrivateConnections({
  rows: () => settingsDocumentStore.listRows("connection"),
  carry: (id) => settingsDocumentStore.carryOperatorPrivate(id),
  privateHosts: workspaceMcpHosts?.private ?? [],
  // Unlogged: the pass asks again until the hosts can be told.
  network: connectionNetworkJudged,
  stop: carryStop.signal,
})
  .then(async ({ carried, left }) => {
    if (carried.length > 0) {
      logger.info("Connections on the private allowlist kept as private", {
        connection_ids: carried,
      });
      // Shutting down, the pools may be closing: the next start reads them.
      if (!carryStop.signal.aborted) await rereadSettings();
    }
    if (left.length > 0) {
      logger.warn(
        "Connections on the private allowlist may not be registered as private and stay on the proxy's lists; give each an address that is not loopback or the installation's own",
        { connection_ids: left },
      );
    }
  })
  .catch((error: unknown) => {
    logger.warn("Connections on the private allowlist were not carried", {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  });
// The same for workspace MCP servers. Not awaited: until a server is
// carried the proxy's own lists hold it as they did.
void carryOperatorPrivateMcpServers({
  rows: () => workspaceMcpStore.unjudged(),
  carry: (workspaceId, serverId) =>
    workspaceMcpStore.carryOperatorPrivate(workspaceId, serverId),
  privateHosts: workspaceMcpHosts?.private ?? [],
  // Unlogged: the pass asks again until the hosts can be told.
  network: connectionNetworkJudged,
  stop: carryStop.signal,
})
  .then(({ carried, left }) => {
    if (carried.length > 0) {
      logger.info("MCP servers on the private allowlist kept as private", {
        server_ids: carried,
      });
    }
    if (left.length > 0) {
      logger.warn(
        "MCP servers on the private allowlist may not be registered as private and stay on the proxy's lists; register each again at an address that is not loopback or the installation's own",
        { server_ids: left },
      );
    }
  })
  .catch((error: unknown) => {
    logger.warn("MCP servers on the private allowlist were not carried", {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  });
const agentAdmins = createAgentAdminService({
  authorization,
  store: createPostgresAgentAdminStore(db),
});
const agentUsage = createAgentUsageService({
  authorization,
  store: createPostgresAgentUsageStore(db),
});
const agentCallerLimits = createAgentCallerLimitsService({
  authorization,
  store: createPostgresAgentCallerLimitsStore(db),
});
const inviteStore = createPostgresInviteStore(db);
const invites = createInviteService({ authorization, store: inviteStore });
const githubAppStore = createPostgresGitHubAppStore(db, secretKey);
const registeredGitHub = wireGitHubRegistry({
  appStore: githubAppStore,
  logger,
});
const reloadRegisteredGitHub = (): Promise<void> => registeredGitHub.refresh();
const githubPins = createPostgresGitHubPinStore(db);
// Another replica's change arrives with the next read.
const refreshRegisteredGitHub = (): Promise<void> =>
  reloadRegisteredGitHub().catch((error: unknown) => {
    logger.warn("The GitHub App could not be read; retrying", {
      error_name: error instanceof Error ? error.name : typeof error,
    });
  });
void refreshRegisteredGitHub();
setInterval(refreshRegisteredGitHub, CATALOG_REFRESH_MS).unref();
const githubAppDirectory = wireGitHubAppDirectory({ logger });
const githubRepositories = createGitHubRepositoryService({
  authorization,
  store: catalogRepositoryStore,
  apps: githubAppStore,
  pins: githubPins,
  directory: githubAppDirectory,
  agents: agentStore,
  repositoryCeiling: (workspaceId) =>
    workspaceRepositoryCeiling(db, workspaceId),
  changed: () => catalogRegistry.refresh(),
});
const githubInstallations = createPostgresGitHubInstallationStore(db);
const { store: githubWebhookSettingsStore } = carryOverGitHubWebhookSettings({
  env: process.env,
  store: createPostgresGitHubWebhookSettingsStore(db),
  warn: (message, fields) => logger.warn(message, fields ?? {}),
  info: (message, fields) => logger.info(message, fields ?? {}),
  retryMs: CATALOG_READ_RETRY_MS,
});
const githubWebhookUrl = githubWebhookUrlFrom(githubWebhookSettingsStore);
const githubWebhookSettingsAdmin = createGitHubWebhookSettingsAdmin({
  authorization,
  store: githubWebhookSettingsStore,
  apps: () => listGitHubWebhookApps(db, secretKey),
  setHook: wireGitHubAppHookConfig({ logger }),
  warn: (message, fields) => logger.warn(message, fields ?? {}),
});
const githubApps = createGitHubAppService({
  authorization,
  store: githubAppStore,
  directory: githubAppDirectory,
  apiBase: githubAppApiBaseFrom(process.env),
  webhookUrl: githubWebhookUrl,
  repositories: () =>
    Object.entries(catalog.repositories)
      .filter(
        ([, repository]) =>
          repository.auth?.kind === "github_app" &&
          "registered" in repository.auth,
      )
      .map(([id, repository]) => ({ id, url: repository.url })),
  changed: reloadRegisteredGitHub,
  manifests: {
    states: createPostgresGitHubAppManifestStore(db),
    convert: wireGitHubManifestConverter({ logger }),
    consoleOrigin,
    callbackUrl: githubCallbackUrl(consoleOrigin),
    webBase: "https://github.com",
    refused: (check) =>
      logger.warn("GitHub App manifest state refused", { check }),
    // The App and its key are stored by then: a failed follow must not turn
    // the completion into an error the spent state cannot retry.
    followHook: (app) =>
      githubWebhookSettingsAdmin.follow(app).catch((error: unknown) => {
        logger.warn("A new GitHub App's webhook URL was not checked", {
          app_id: app.appId,
          error: error instanceof Error ? error.name : "error",
        });
        return null;
      }),
  },
  installations: {
    store: githubInstallations,
    refused: (check) =>
      logger.warn("GitHub installation state refused", { check }),
  },
});
// Every GitHub token (clone, push, pull requests, Actions) is issued here,
// from one connection per repository and so one token cache.
const githubGateStore = createPostgresGitHubGateStore(db);
const githubConnections = wireGitHubConnections({
  catalog,
  registry: registeredGitHub,
  logger,
});
const githubResolver = createGitHubConnectionResolver({
  connections: githubConnections,
  pins: githubPins,
});
const github = createGitHubGate({
  store: githubGateStore,
  catalog,
  connections: githubConnections,
  resolver: githubResolver,
});
const githubWorkFor = (authorization: AuthorizationPolicy) =>
  createGitHubWorkService({
    authorization,
    gate: github,
    store: githubGateStore,
    redact: sanitizeText,
  });
const githubWork = githubWorkFor(authorization);
const githubOAuth = createPostgresGitHubOAuthStore(db, secretKey);
const githubCallback = githubCallbackUrl(consoleOrigin);
const githubSettings = createGitHubSettingsService({
  authorization,
  store: githubSettingsStore,
  oauth: githubOAuth,
  callbackUrl: githubCallback,
  secretsOn: true,
  apps: githubAppStore,
  directory: githubAppDirectory,
  installations: githubInstallations,
});
const githubPackagesConfig = githubPackagesConfigFromEnv(process.env);
const packagesMinReleaseAgeDays = packagesMinReleaseAgeDaysFromEnv(process.env);
const githubPackagesStore = createPostgresGitHubPackagesStore(db, secretKey);
const githubPackages = createGitHubPackagesService({
  authorization,
  store: githubPackagesStore,
  verifier: createGitHubPackagesTokenVerifier({
    apiBase: githubPackagesConfig.apiBase,
    http: githubPackagesOutbound(githubPackagesConfig.apiBase),
  }),
  secretsOn: true,
});
const sessionAttribution = createPostgresSessionAttributionStore(db);
const commitAttributions = createPostgresCommitAttributionLedger(db);
const agentGitHub = createAgentGitHubService({
  authorization,
  agents: agentStore,
  store: createPostgresAgentGitHubStore(db),
  catalog,
  githubSettings: githubSettingsStore,
  connections: githubConnections,
  resolver: githubResolver,
  selection: githubRepositories.selection,
  pinned: { apps: githubAppStore, pins: githubPins },
});
const agentWorkspaceMcp = createAgentWorkspaceMcpService({
  authorization,
  store: createPostgresAgentWorkspaceMcpStore(db),
});
const agentPullRequest = createAgentPullRequestService({
  authorization,
  agents: agentStore,
});
const pushStore = createPostgresPushRequests(db);
const pushIntentStore = createPostgresPushIntents(db);
const pushRequestsFor = (authorization: AuthorizationPolicy) =>
  createPushRequestService({
    authorization,
    store: pushStore,
    intents: pushIntentStore,
    source: checkpoints.pushSource,
    catalog,
  });
const pushRequests = pushRequestsFor(authorization);
const pullRequestStore = createPostgresPullRequests(db);
const pullRequestsFor = (authorization: AuthorizationPolicy) =>
  createPullRequestService({
    authorization,
    store: pullRequestStore,
    catalog,
    gate: github,
    redact: sanitizeText,
    attribution: sessionAttribution,
    consoleOrigin,
    logger,
  });
const pullRequests = pullRequestsFor(authorization);
// The built-in `github` MCP server: the same services as the session API,
// each made with the authorization of the one session a grant names.
const githubMcpStore = createPostgresGitHubMcpStore(db);
const repositoryAttachmentStore = createPostgresRepositoryAttachments(db);
const repositoryPinStore = createPostgresRepositoryPins(db);
const repositoryAttachments = createRepositoryAttachmentService({
  store: repositoryAttachmentStore,
  pins: repositoryPinStore,
  context: githubGateStore,
  catalog,
});
const githubMcp = createGitHubMcpServer({
  store: githubMcpStore,
  // The same fields the egress authorizer logs for a failed call: no message,
  // which can carry a connection string or GitHub's text.
  onInternalError: (error, { tool, sessionId, requestId }) =>
    logger.error("GitHub MCP call failed", {
      session_id: sessionId,
      tool,
      request_id: requestId,
      error: error instanceof Error ? error.name : "error",
    }),
  services: (bound) => ({
    pushRequests: pushRequestsFor(bound),
    pullRequests: pullRequestsFor(bound),
    githubWork: githubWorkFor(bound),
    attachments: repositoryAttachments,
  }),
});
const pushExecutor = createPushExecutor({
  store: pushStore,
  catalog,
  gate: github,
  bundles: checkpoints.pushSource,
  pusher: wireGitPusher({
    maxGitMemoryBytes: checkpointGitMemoryBytes,
    internalOrigins: internalRouteOrigin === null ? [] : [internalRouteOrigin],
  }),
  attributions: commitAttributions,
  logger,
}).start();
// The control-host action-broker's intent runner. It makes push requests as
// the stored actor and approves nothing.
const pushIntentRunner = createPushIntentRunner({
  store: pushIntentStore,
  createFromIntent: (job) => pushRequests.createFromIntent(job),
  logger,
}).start();
const modelMoveRunner = createModelMoveRunner({
  store: agentStore,
  catalog,
  agents,
  logger,
}).start();
// The pull request drain of the control-host's action-broker: a stage left
// from before a restart is still finished.
const pullRequestDrain = createPullRequestDrain({
  store: createPostgresPullRequestDrain(db),
  opener: pullRequests,
  logger,
}).start();
// Each replica reads the state of the pull requests sessions opened; the
// rate-limit budget is shared through the database (§10).
const sessionOutcomes = createPostgresSessionOutcomes(db);
const taskCloses = createPostgresTaskCloses(db);
const outcomeRefresher = createOutcomeRefresher({
  store: sessionOutcomes,
  tasks: taskCloses,
  gate: github,
  catalog,
  connections: githubConnections,
  resolver: githubResolver,
  logger,
}).start();
// Each replica judges the sessions whose evidence changed; only it writes
// achievements.
const achievementJudgments = createPostgresAchievementJudgments(db);
const judgmentEgress = createPostgresJudgmentEgress(db);
// The judge calls Luna through the egress proxy's credential listener, the
// one generated titles use, on an `openai_decisions` connection of the
// installation settings.
const judgeEgressUrl = sessionTitleEgressUrlFromEnv(process.env);
const achievementJudge = createAchievementJudge({
  store: achievementJudgments,
  outputs: checkpoints.outputs,
  logger,
  models: judgeConnections,
  ...(judgeEgressUrl === null
    ? {}
    : {
        luna: {
          connections: judgeConnections,
          tokens: judgmentEgress,
          decisions: createDecisionsClient({
            egressUrl: judgeEgressUrl,
            http: oneHostOutbound(judgeEgressUrl, { private: true }),
          }),
        },
      }),
}).start();
// M1 judges unmentioned Slack posts for the record, through the same
// listener; without it no judgment is made and the buffer's posts expire.
const m1Judgments =
  judgeEgressUrl === null
    ? undefined
    : wireM1JudgmentRunner({
        db,
        agents: agentStore,
        catalog,
        egressUrl: judgeEgressUrl,
        logger,
        // A judgment that spoke, under the rollout on: the agent's own turn.
        speaker: createUnsolicitedTurnSpeaker({
          start: createUnsolicitedConversationTurns({
            calls: createConversationCalls({
              store: createPostgresConversationCalls(db),
              catalog,
            }),
            queue: createPostgresConversationTurnQueue(db, secretKey),
            statuses: createPostgresMentionTurnStatuses(db),
            agents: agentStore,
            catalog,
            runtimeKinds: installedRuntimeKinds,
          }).start,
          answers: createPostgresJudgmentAnswers(db),
          logger,
        }),
      }).start();
const interrupts = createInterruptService({
  authorization,
  store: createPostgresTurnInterrupts(db, { logger }),
});
const shutdown = createShutdown({ logger });
shutdown.stopWaiting.addEventListener("abort", () => carryStop.abort(), {
  once: true,
});
const titleEgressUrl = sessionTitleEgressUrlFromEnv(process.env);
const titleStore = createPostgresSessionTitleStore(db);
if (titleEgressUrl === null) {
  logger.info(
    "Generated session titles are off (SESSION_TITLE_EGRESS_URL unset)",
    {},
  );
}
const githubMcpGrantKey =
  egressAuthorizer === null ? null : githubMcpGrantKeyOf(egressAuthorizer);
// The built-in `werft` MCP server every session has: what it serves is its
// parts', and a claim trusts exactly the tools they name.
const werftVersion = werftVersionOf(process.env);
const werftMcpServerParts = werftMcpParts(
  { version: werftVersion },
  {
    statusStore: createPostgresWerftStatusStore(db),
    responseLanguageOf: (sessionId) => sessionResponseLanguage(db, sessionId),
    authorization,
  },
);
const werftMcp = createWerftMcpServer({
  parts: werftMcpServerParts,
  version: werftVersion,
  // No message: an exception's text can carry what a part read.
  onInternalError: (error, { method, name, call }) =>
    logger.error("Werft MCP call failed", {
      session_id: call.sessionId,
      request_id: call.requestId,
      method,
      name,
      error: error instanceof Error ? error.name : "error",
    }),
});
const werftMcpGrantKey =
  egressAuthorizer === null ? null : werftMcpGrantKeyOf(egressAuthorizer);
const extensionBundles = extensionBundleSource(checkpointStorage, db);
// Skill trees live in the checkpoint bucket; without one the routes are absent.
const skillObjects = extensionBundleObjects(checkpointStorage);
// One host reader for the repository gate and the review screen, so they agree.
const skillHosts = renderedHostExtractor;
const skillReader = wireGitHubSkillReader({ logger });
// Versions a registered repository reads from GitHub pass its gate: the
// rules and the secret scan, each in a child process of its own.
const skillBundles =
  skillObjects === undefined
    ? undefined
    : createExtensionBundleService({
        store: createPostgresExtensionBundleStore(db),
        objects: skillObjects,
        hosts: skillHosts,
        gate: {
          runner: skillGateProcess(),
          secrets: gitleaksScanner(),
          allowedHosts: () => workerEgressHosts(process.env),
        },
      });
// Registered repositories list their skills switched off; without the bucket
// a skill could never be switched on, so the routes are absent with the rest.
const skillRepositoryListing = listingBeyondRequest(
  createPostgresSkillRepositoryStore(db),
  (workspaceId: string) => githubAppStore.credentials("author", workspaceId),
);
const skillRepositories =
  skillBundles === undefined
    ? undefined
    : createSkillRepositoryService({
        authorization,
        store: skillRepositoryListing.store,
        reader: skillReader,
        apps: skillRepositoryListing.apps,
        installations: (app) => githubAppDirectory.installations(app),
        installationFor: (app, repo) =>
          githubAppDirectory.installationFor(app, repo),
        installation: (app, installationId) =>
          githubAppDirectory.installation(app, installationId),
        bundles: checkBeyondRequest(skillBundles),
        // No error message: a store's can quote what a check found in a file.
        failed: (error, fields) =>
          logger.warn("A skill repository check failed", {
            ...fields,
            error_name: error instanceof Error ? error.name : typeof error,
          }),
        skipped: (fields) =>
          logger.info(
            "A skill repository check skipped skills whose tree already passed",
            fields,
          ),
        unguarded: (fields) =>
          logger.info(
            "A skill repository write came without If-Match, so no generation was checked",
            fields,
          ),
      });
if (skillRepositories !== undefined) {
  // A repository's listing and every skill switched on in it, about once a
  // day.
  const daily = () => {
    void skillRepositories.daily().catch((error: unknown) =>
      logger.warn("The daily skill repository check failed", {
        error_name: error instanceof Error ? error.name : typeof error,
      }),
    );
  };
  setInterval(daily, SKILL_DAILY_CHECK_PASS_MS).unref();
}
const skillGitSources = createPostgresSkillGitSourceStore(db);
const skills =
  skillObjects === undefined
    ? undefined
    : createSkillService({
        authorization,
        store: createPostgresExtensionBundleStore(db),
        objects: skillObjects,
        hosts: skillHosts,
        gitSources: (workspaceId) => skillGitSources.list(workspaceId),
        ...(skillRepositories === undefined
          ? {}
          : {
              repositoryAccess: (workspaceId, name) =>
                skillRepositories.readableForApproval(workspaceId, name),
            }),
      });
const conversationCallStore = createPostgresConversationCalls(db);
// Off unless the runtime's bearer is set.
const conversationRuntime = conversationRuntimeConfigFromEnv(process.env);
const conversationTurnQueue = createPostgresConversationTurnQueue(
  db,
  secretKey,
);
assertConversationTurnDispatch(process.env, conversationTurnQueue);
const topicTurnContexts = createPostgresTopicTurnContexts(db);
const conversationReadToolStore = createPostgresConversationReadToolStore(db);
// What a topic's live session read, in this process's memory.
const topicSessionChecks = createTopicSessionChecks({
  contexts: topicTurnContexts,
  turns: conversationReadToolStore,
});
// Wakes the polls on the turn queue; while it hears nothing they poll as before.
const conversationTurnNotifier =
  conversationRuntime === null
    ? undefined
    : new PostgresConversationTurnNotifier(
        databaseUrl,
        (payload) => tellConversationTurnQueue(db, payload),
        logger,
      );
void conversationTurnNotifier?.start();
const agentMemory = createMemoryService(createPostgresMemoryStore(db));
const conversationTurns = createConversationRuntimeTurns({
  queue: conversationTurnQueue,
  memory: (scope) =>
    agentMemory.conversationFolder(
      scope.workspace_id as WorkspaceId,
      scope.agent_id as AgentId,
    ),
  ...(conversationTurnNotifier === undefined
    ? {}
    : { wakeup: conversationTurnNotifier }),
  // A turn's calls end with its runtime's lease, the turn's time limit as
  // the server holds it: at the lease's own end, however late this runs.
  leased: (turn) =>
    conversationCallStore.boundTurnPermitAtomic({
      turnId: turn.turn_id,
      until: new Date(turn.lease_expires_at),
    }),
  topicSessions: topicSessionChecks,
});
// A turn's read tools, answered here: the runtime holds no Slack token.
const conversationReadTools = createConversationReadTools({
  store: conversationReadToolStore,
  threads: wireSlackThreadReader({
    apiUrl: slackApiUrlFrom(process.env),
    appStore: slackAppStore,
    secrets: slackSecretStore,
    bindings: surfaceBindingStore,
    logger,
  }),
  door: slackChannelMembers,
  contexts: topicTurnContexts,
});
// Wakes SSE streams and waiting worker polls on NOTIFY. Both still re-read
// on a clock of their own (the keepalive, the poll interval), so a listener
// that is down only adds latency, never loses an event or an input.
const notifier = new PostgresSessionNotifier(databaseUrl, logger);
void notifier.start();
const workers = createWorkerGateway({
  work: createPostgresWorkerUnitOfWork(db, { logger }),
  engines: installedDescriptors.map(({ checkpointEngine, kind }) => ({
    engine: checkpointEngine,
    runtime: kind,
  })),
  wakeup: notifier,
  telemetry,
  authorization,
  catalog,
  neutralize,
  ...(extensionBundles === undefined ? {} : { extensions: extensionBundles }),
  // The storage-backed verifier: a checkpoint is promoted only after its
  // manifest, objects and workspace bundle were read back from S3 (checked by
  // git), and the pointer itself advances inside the turn's own transaction.
  checkpoints: checkpoints.verifier,
  ...(checkpoints.protocol === undefined
    ? {}
    : { checkpointProtocol: checkpoints.protocol }),
  pending: createPostgresWorkerPendingStore(db),
  noApprover: (turn) =>
    turnNoApprover(
      { sessions: sessionShares, channelMembers: slackChannelMembers },
      turn,
    ),
  github,
  attachments: repositoryAttachmentStore,
  repositoryPins: repositoryPinStore,
  memory: agentMemory,
  attribution: {
    store: sessionAttribution,
    ledger: commitAttributions,
    consoleOrigin,
    appBotUserId: wireAppBotUsers({ logger }),
    commitPin: {
      resolver: githubResolver,
      onFailed: (failure) =>
        logger.warn("Commit author pin not made at claim", failure),
    },
  },
  mcp: createPostgresMcpEgressStore(db),
  workspaceMcp: {
    store: createPostgresWorkspaceMcpEgressStore(db),
    credentialFor: workspaceMcp.credentialFor,
    operatorListed: (url) => workspaceMcpListed(workspaceMcpHosts, url),
    publicUpstream: { judge: publicUpstreamJudge(connectionNetwork) },
    observePlace: sessionPlace,
  },
  privateUpstream: {
    deny: installationHosts,
    operatorListed: (url) =>
      workspaceMcpListed(workspaceMcpHosts, url) === "private",
  },
  publicUpstream: {
    judge: publicUpstreamJudge(connectionNetwork),
    stuck: () => {
      const state = hostsHealth.state();
      return hostsHealth.isStuck() && state.state === "pending"
        ? { cause: state.cause }
        : null;
    },
  },
  onInstallationHostsHeld: (held) =>
    recordInstallationHostsHeld(db, held).catch((error: unknown) =>
      logger.warn("A held model call was not recorded on its session", {
        session_id: held.sessionId,
        attempt_id: held.attemptId,
        error: error instanceof Error ? error.name : "error",
      }),
    ),
  onMcpReceiptError: (error) =>
    logger.error("MCP refusal receipt not recorded", {
      error: error instanceof Error ? error.name : "error",
    }),
  onToolAudit: ({ dropped, conflicts, unverified, sessionId, attemptId }) => {
    // Counts only: what the worker sent is never put in a log.
    const fields = { session_id: sessionId, attempt_id: attemptId };
    if (dropped > 0) logger.warn("tool_audit.dropped", { ...fields, dropped });
    if (conflicts > 0) {
      logger.warn("tool_audit.conflict", { ...fields, conflicts });
    }
    if (unverified > 0) {
      logger.warn("tool_audit.unverified", { ...fields, unverified });
    }
  },
  onTurnStopped: (refused) =>
    logger.info("Egress refused: turn stopped", {
      session_id: refused.sessionId,
      attempt_id: refused.attemptId,
      purpose: refused.purpose,
      reason_code: EGRESS_TURN_STOPPED_REASON,
    }),
  onModelCutError: (error, cut) =>
    logger.error("Model cut note not recorded", {
      session_id: cut.sessionId,
      attempt_id: cut.attemptId,
      error: error instanceof Error ? error.name : "error",
    }),
  ...(githubMcpGrantKey === null
    ? {}
    : { githubMcp: { store: githubMcpStore, grantKey: githubMcpGrantKey } }),
  ...(werftMcpGrantKey === null
    ? {}
    : {
        werftMcp: {
          grantKey: werftMcpGrantKey,
          tools: werftMcpToolNames(werftMcpServerParts),
        },
      }),
  packagesMinReleaseAgeDays,
  packagesEnabled: (sessionId) => sessionPackagesEnabled(db, sessionId),
  githubPackages: {
    store: githubPackagesStore,
    upstreams: githubPackagesConfig.upstreams,
  },
  judgments: {
    store: judgmentEgress,
    upstream: judgeConnections.upstream,
    network: judgeConnections.network,
  },
  settingsCaughtUp: () => catalogRegistry.caughtUp(),
  conversationCalls: { store: conversationCallStore },
  ...(titleEgressUrl === null
    ? {}
    : {
        titles: {
          store: titleStore,
          titler: createSessionTitler({
            store: titleStore,
            catalog,
            egressUrl: titleEgressUrl,
            http: oneHostOutbound(titleEgressUrl, { private: true }),
            onError: (error, context) =>
              logger.warn(
                "Session title not generated; the derived one stays",
                {
                  session_id: context.sessionId,
                  error: error instanceof Error ? error.message : "error",
                },
              ),
          }),
        },
      }),
  options: {
    sessionBudget: installationConfig.sessionBudget,
    workspaceEnforce: () => installationConfig.get("workspace_enforce"),
    checkpointWorkspaceLimitBytes: () =>
      installationConfig.get("checkpoint_workspace_limit_bytes"),
    leaseTtlMs: settings.leaseTtlMs,
    // How long a permission or question takes answers. The worker waits
    // exactly this long once the request is registered.
    pendingTtlMs: async () =>
      (await installationConfig.get("pending_request_ttl_sec")) * 1000,
    timedPark: async () =>
      (await installationConfig.get("timed_park_enabled"))
        ? {
            parkAfterMs:
              (await installationConfig.get("pending_request_park_after_sec")) *
              1000,
            parkedTtlMs:
              (await installationConfig.get("parked_request_ttl_sec")) * 1000,
          }
        : null,
    stopWaiting: shutdown.stopWaiting,
  },
});
// Shared by every listener below, so the count is the process's.
const ambiguousPaths = ambiguousPathGuard(logger);
const authorizerListener =
  egressAuthorizer === null
    ? undefined
    : Bun.serve({
        hostname: egressAuthorizer.hostname,
        port: egressAuthorizer.port,
        fetch: ambiguousPaths.front(
          "egress-authorizer",
          routePackageHolds(
            createPackageHoldHandler({
              record: (report) => recordPackageHold(db, report),
              logger,
              token: egressAuthorizer.token,
            }),
            routeEgressDenials(
              createEgressDenialHandler({
                record: (report) => recordEgressDenial(db, report),
                logger,
                token: egressAuthorizer.token,
              }),
              routeComponentAddresses(
                createComponentAddressHandler({
                  // Always a proxy's row: the bearer is the proxy's alone.
                  record: (report) =>
                    reportComponentAddresses(addressDb, {
                      component: "egress-proxy",
                      ...report,
                    }),
                  logger,
                  token: egressAuthorizer.token,
                }),
                createEgressAuthorizer({
                  gateway: workers,
                  logger,
                  // Asked by a proxy whose connection to a private upstream
                  // stands, before it writes the request.
                  privateDeny: () => installationHosts(),
                  exchanges: createProviderExchangeLedger(db, {
                    admits: async () =>
                      admitsReservations(
                        await installationConfig.sessionBudget(),
                      ),
                  }),
                  budgetOf: (call) => budgetChoiceOfCall(db, call),
                  recordAccountRefusal: (refusal) =>
                    recordBudgetAccountRefusal(db, refusal),
                  recordSessionRefusal: (refusal) =>
                    recordSessionLimitRefusal(db, refusal),
                  ...(githubMcpGrantKey === null
                    ? {}
                    : {
                        githubMcp: {
                          handle: githubMcp,
                          grantKey: githubMcpGrantKey,
                        },
                      }),
                  ...(werftMcpGrantKey === null
                    ? {}
                    : {
                        werftMcp: {
                          handle: werftMcp,
                          grantKey: werftMcpGrantKey,
                        },
                      }),
                  ...(checkpointStorage === "disabled"
                    ? {}
                    : {
                        objectStore:
                          checkpointObjectRouteSigner(checkpointStorage),
                      }),
                  token: egressAuthorizer.token,
                }),
              ),
            ),
          ),
        ),
      });
if (authorizerListener === undefined) {
  logger.warn(
    "Egress authorizer is off (EGRESS_AUTHORIZER_PORT unset); workers cannot reach their provider, repository or object store",
    {},
  );
} else {
  logger.info("Egress authorizer listening", {
    port: authorizerListener.port,
  });
}

const identity = new DatabaseIdentityStore(db);
// Every replica counts in the same table under the same derived key.
const passwords = new PasswordChecks({
  store: createPostgresAuthAttemptStore(db),
  keys: new AuthAttemptKeys(derivedSecretKey(secretKey, "auth-attempt-keys")),
  rules: settings.signIn.rules,
  logger,
  ...(settings.signIn.clientIpHeader === undefined
    ? {}
    : { clientIpHeader: settings.signIn.clientIpHeader }),
});
if (settings.signIn.clientIpHeader === undefined) {
  logger.warn(
    "CLIENT_IP_HEADER is not set: per-network sign-in limits count the socket peer and skip loopback and private peers",
  );
}
// Providers are settings rows; nothing about them is read from the
// environment. The redirect URIs are built on CONSOLE_ORIGIN itself.
const loginProviderAdminStore = createPostgresLoginProviderAdminStore(
  db,
  secretKey,
);
const providerLogin = createProviderLogin({
  providers: createPostgresLoginProviderStore(db, secretKey),
  admin: loginProviderAdminStore,
  consoleOrigin,
  flowKey: derivedSecretKey(secretKey, "login-flow-cookie"),
});
const providerAdmin = createProviderAdmin({
  authorization,
  store: loginProviderAdminStore,
  login: providerLogin,
  consoleOrigin,
});
const loginSettingsStore = createPostgresLoginSettingsStore(db);
const loginSettingsAdmin = createLoginSettingsAdmin({
  authorization,
  store: loginSettingsStore,
});
const auth = {
  identity,
  authorization,
  providers: providerLogin,
  loginMethods: createPostgresLoginMethodStore(db),
  loginSettings: loginSettingsStore,
  passwords,
  logger,
};
const slackInteractions = wireSlackInteractions({
  secrets: slackSecretStore,
  signingSecrets: slackSigningSecrets,
  botApi: slackBotApi,
  authorization,
  agents: slackIdentityStore,
  links: createPostgresLinkedAccountStore(db),
  bindings: surfaceBindingStore,
  pending: pendingRequests,
  sessions,
  tasks: createTaskClose({ authorization, closes: taskCloses }),
  outbox: createPostgresSlackOutboxStore(db),
  consoleOrigin,
  logger,
});
const probePool = createProbePool(databaseUrl, logger);
const slackEventResponses = createSlackEventResponses();
const app = createApiApp({
  ...(authMode === undefined ? {} : { authMode }),
  logger,
  tracer,
  keyStore: new DatabaseApiKeyStore(db),
  identity,
  authorization,
  skillUploads: skills !== undefined,
  slackEventResponses,
  registerPublicRoutes: (router) => {
    registerPublicAuthRoutes(router, auth);
    registerSlackEventRoutes(router, {
      events: slackEvents,
      limiter: createSlackEventsLimiter(),
      logger,
    });
    registerSlackInteractionRoutes(router, {
      interactions: slackInteractions,
      limiter: createSlackEventsLimiter(),
      logger,
    });
    // Signature checked, then 202; a push wakes the checks of the skill
    // repositories it names.
    if (skillRepositories !== undefined) {
      registerGitHubWebhookRoutes(router, {
        deliveries: createGitHubWebhookDeliveries({
          webhookSecrets: (appId) => githubAppStore.webhookSecrets(appId),
          pushed: async ({ deliveryId, connectionIds, ...push }) => {
            const woken = await skillRepositories.pushed({
              ...push,
              connectionIds,
            });
            logger.info("A GitHub push woke skill repository checks", {
              delivery_id: deliveryId,
              installation_id: push.installationId,
              repository_id: push.repositoryId,
              ref: push.ref,
              woken,
            });
          },
        }),
        limiter: createSlackEventsLimiter(),
        logger,
      });
    }
    registerPublicInviteRoutes(router, {
      invites: inviteStore,
      identity,
      loginSettings: loginSettingsStore,
      passwords,
      logger,
    });
  },
  registerRoutes: (router) => {
    refuseDeletedAgents(router, (workspaceId, agentId) =>
      agentDeleted(db, workspaceId, agentId),
    );
    registerAuthRoutes(router, auth);
    registerInviteRoutes(router, invites, consoleOrigin);
    registerWorkspaceRoutes(router, {
      authorization,
      retention: createPostgresAuditRetention(db),
      slackGuests,
      webFetchPreflight: createPostgresWebFetchPreflightSetting(db),
    });
    registerAuditLogRoutes(
      router,
      createAuditLogService({
        authorization,
        reader: createPostgresAuditLogReader(db),
      }),
    );
    registerSlackSecretRoutes(router, slackSecrets);
    registerGitHubAppRoutes(router, githubApps, logger);
    registerGitHubRepositoryRoutes(router, githubRepositories);
    registerGitHubSettingsRoutes(router, githubSettings);
    registerGitHubPackagesRoutes(router, githubPackages);
    registerAgentGitHubRoutes(router, agentGitHub);
    registerAgentWorkspaceMcpRoutes(router, agentWorkspaceMcp);
    registerAgentPullRequestRoutes(router, agentPullRequest);
    registerSessionRoutes(router, sessions);
    registerSessionOutputRoutes(router, sessionOutputs);
    registerSessionShareRoutes(router, shares, sessions);
    registerPauseRoutes(router, sessions);
    registerCloseRoutes(router, sessions);
    registerReceiptRoutes(router, sessions);
    registerUsageRoutes(router, usage);
    registerInstallationSettingsRoutes(router, settingsDocument);
    registerSettingsConsoleRoutes(router, settingsConsole);
    registerLoginProviderRoutes(router, providerAdmin);
    registerLoginSettingsRoutes(router, loginSettingsAdmin);
    registerSlackSettingsRoutes(router, slackSettingsAdmin);
    registerGitHubWebhookSettingsRoutes(router, githubWebhookSettingsAdmin);
    registerInstallationConfigRoutes(router, installationConfigAdmin);
    registerLostCheckpointNoticeRoutes(router, lostCheckpointNoticesAdmin);
    registerInstallationStatusRoutes(router, installationStatusReader);
    registerAchievementRoutes(router, achievementRules);
    registerSessionAchievementRoutes(
      router,
      createSessionAchievementService({
        authorization,
        store: achievementJudgments,
        judgeConnections,
      }),
    );
    registerPendingRoutes(router, pendingRequests);
    registerPushRequestRoutes(router, pushRequests);
    registerPullRequestRoutes(router, pullRequests);
    registerGitHubWorkRoutes(router, githubWork);
    registerSessionAttributionRoutes(
      router,
      createSessionAttributionService({
        authorization,
        store: sessionAttribution,
      }),
    );
    registerSessionOutcomeRoutes(
      router,
      createSessionOutcomeService({ authorization, store: sessionOutcomes }),
    );
    registerInterruptRoutes(router, interrupts);
    registerLinkedAccountRoutes(router, {
      service: linkedAccounts,
      linkCookies: createAccountLinkCookies(
        derivedSecretKey(secretKey, "account-link-cookie"),
      ),
      github: { oauth: githubOAuth, redirectUri: githubCallback },
      slack:
        consoleOrigin === null
          ? null
          : {
              issuer: slackIssuer,
              clients: slackLinkApps,
              oidc: createSlackOidcTransport(slackIssuer),
            },
      logger,
    });
    registerMemberRoutes(router, members, invites);
    registerAgentRoutes(router, agents);
    registerAgentIdentityRoutes(router, {
      service: agentIdentities,
      logger,
    });
    registerSlackBindingRoutes(router, {
      service: forgettingChannelsOnBindingPut(slackBindings, slackChannels),
      logger,
    });
    registerSlackJudgmentRoutes(router, slackJudgments);
    registerConversationTurnRoutes(router, conversationTurnList);
    registerMemoryRefusalRoutes(router, memoryRefusalList);
    registerSlackInstructionsHeadRoutes(router, slackInstructionsHead);
    registerSlackChannelRoutes(router, { service: slackChannels, logger });
    registerSlackAppRoutes(router, {
      apps: slackApps,
      secrets: slackSecrets,
      logger,
    });
    registerSlackInstallRoutes(router, { service: slackInstall, logger });
    registerSlackNoticeRoutes(router, slackNotices);
    registerApiKeyRoutes(router, apiKeys);
    registerTeamRoutes(router, teams, agentAdmins);
    registerAgentUsageRoutes(router, agentUsage);
    registerAgentCallerLimitsRoutes(router, agentCallerLimits);
    registerCredentialBindingRoutes(router, credentialBindingService);
    registerEnvVariableRoutes(router, envVariableService);
    registerWorkspaceMcpServerRoutes(router, workspaceMcp);
    if (skills !== undefined) registerSkillRoutes(router, skills);
    if (skillRepositories !== undefined) {
      registerSkillRepositoryRoutes(router, skillRepositories);
    }
    registerEventRoutes(router, sessions, {
      wakeup: notifier,
      logger,
      stopWaiting: shutdown.stopWaiting,
      ...settings.sse,
    });
  },
  ...(settings.webDistDir === undefined
    ? {}
    : { webDistDir: settings.webDistDir }),
  readiness: shutdown.readiness(
    createReadinessProbe({
      db: probePool,
      requiredEnv: API_READINESS_REQUIRED_ENV,
      noDiskQuota,
      // A blocked key stays out: the owner fixes it in the console, which
      // a not-ready API would keep them from reaching.
      configProblems: (environment) => [
        ...apiReadinessConfigProblems(environment),
        ...(installationConfig.loaded()
          ? []
          : ["installation config not read yet"]),
      ],
    }),
  ),
});

// Bun resets a connection that has been idle for 10 seconds (default), and a
// reset carries no status, no request id and no retry hint. A /v1 request runs
// several database stages in sequence (key lookup, pool wait, BEGIN,
// statements, ROLLBACK), each bounded by its own pool timeout but together
// longer than 10 seconds. The app drives the clock through setIdleTimeout:
// above REQUEST_DEADLINE_MS around database work (deadline.ts answers 503
// first), on while it ingests a body (under BODY_DEADLINE_MS), and back to
// the default once the response is decided.
const server = serveApiApp(app, {
  listener: "api",
  port: Number(process.env.PORT ?? 3000),
  guard: ambiguousPaths,
});
// With PORT=0 the OS picks the port; this line is the only place it shows.
logger.info("API listening", { port: server.port });

// Workers and the conversation runtime call /internal here, through the
// egress proxy; the public listener above has no /internal route at all.
const internalApp = createInternalApiApp({
  logger,
  tracer,
  registerInternalRoutes: (router) =>
    registerInternalApiRoutes(router, {
      workers,
      tracing: new RequestTracing(tracer),
      stop: shutdown.stopWaiting,
      ...(conversationRuntime === null
        ? {}
        : {
            conversationRuntime: {
              turns: conversationTurns,
              readTools: conversationReadTools,
              isRuntimeBearer: conversationRuntimeBearer(
                conversationRuntime.tokens,
              ),
            },
          }),
    }),
});
const internalServer = serveApiApp(internalApp, {
  listener: "internal",
  port: internalApiPortFromEnv(process.env),
  guard: ambiguousPaths,
});
logger.info("Internal API listening", { port: internalServer.port });

// Off unless METRICS_PORT is set; never on the public or /internal port.
const metricsServer = serveApiMetrics(process.env, slackEventResponses, logger);
if (metricsServer !== undefined) {
  logger.info("API metrics listening", { port: metricsServer.port });
}

const operatorTurns =
  conversationRuntime === null
    ? undefined
    : await serveOperatorConversationTurns({
        socketPath: conversationRuntime.socketPath,
        operator: createOperatorConversationTurns({
          turns: conversationTurns,
          calls: createConversationCalls({
            store: conversationCallStore,
            catalog,
          }),
          agents: agentStore,
          catalog,
          runtimeKinds: installedRuntimeKinds,
        }),
        logger,
        guard: ambiguousPaths,
      });

// Workers send spans here and never to the collector. Off with tracing, so a
// default installation opens no extra port.
const ingestListener =
  tracingSettings === undefined || otelTracer === undefined
    ? undefined
    : await startTelemetryIngest(tracingSettings, db, logger, ambiguousPaths);
if (ingestListener !== undefined) {
  logger.info("Telemetry ingest listening", { port: ingestListener.port });
}

// Pools close last: requests still draining hold their clients until then.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    // Said before the drain, not after it: a replica killed while it drains
    // would leave a row that stands for whatever takes its address.
    void addressReports.stop();
    void shutdown.run(
      signal,
      // The authorizer drains with the API: a proxy exchange mid-regrant
      // gets its answer, and one refused after the stop rides its grace.
      [
        server,
        internalServer,
        ...(authorizerListener === undefined ? [] : [authorizerListener]),
        ...(ingestListener === undefined ? [] : [ingestListener]),
        ...(metricsServer === undefined ? [] : [metricsServer]),
      ],
      [
        { name: "push-executor", close: () => pushExecutor.stop() },
        { name: "push-intent-runner", close: () => pushIntentRunner.stop() },
        { name: "model-move-runner", close: () => modelMoveRunner.stop() },
        { name: "pull-request-drain", close: () => pullRequestDrain.stop() },
        { name: "outcome-refresher", close: () => outcomeRefresher.stop() },
        { name: "achievement-judge", close: () => achievementJudge.stop() },
        ...(m1Judgments === undefined
          ? []
          : [{ name: "m1-judgments", close: () => m1Judgments.stop() }]),
        { name: "event-listener", close: () => notifier.close() },
        ...(conversationTurnNotifier === undefined
          ? []
          : [
              {
                name: "conversation-turn-listener",
                close: () => conversationTurnNotifier.close(),
              },
            ]),
        ...(operatorTurns === undefined
          ? []
          : [
              {
                name: "operator-conversation-turns",
                close: () => operatorTurns.stop(),
              },
            ]),
        // Spans already accepted get a bounded time to reach the collector.
        ...(ingestListener === undefined
          ? []
          : [
              { name: "telemetry-ingest", close: () => ingestListener.close() },
            ]),
        // Flushes the spans of the requests that just drained.
        ...(otelTracer === undefined
          ? []
          : [{ name: "tracer", close: () => otelTracer.shutdown() }]),
        { name: "pool", close: () => pool.end() },
        {
          name: "address-pool",
          close: async () => {
            await addressReports.stop();
            await addressPool.end();
          },
        },
        { name: "probe-pool", close: () => probePool.end() },
      ],
    );
  });
}
