import {
  createPostgresAgentGitHubStore,
  createPostgresGitHubAppManifestStore,
  createPostgresGitHubAppStore,
  createPostgresGitHubInstallationStore,
  createPostgresGitHubOAuthStore,
  createPostgresGitHubPackagesStore,
  createPostgresGitHubPinStore,
  createPostgresGitHubSettingsStore,
  createPostgresGitHubWebhookDeliveryStore,
  createPostgresGitHubWebhookSettingsStore,
  listGitHubWebhookApps,
  workspaceRepositoryCeiling,
} from "@werft-ai/db";
import {
  CATALOG_REFRESH_MS,
  createAgentGitHubService,
  createGitHubAppService,
  createGitHubPackagesService,
  createGitHubPackagesTokenVerifier,
  createGitHubRepositoryService,
  createGitHubSettingsService,
} from "@werft-ai/platform";
import { githubAgentContextOn } from "../../wiring/github-agent-context.ts";
import {
  wireGitHubAppDirectory,
  wireGitHubAppHookConfig,
  wireGitHubGate,
  wireGitHubManifestConverter,
  wireGitHubRegistry,
} from "../../wiring/github-api.ts";
import type { ApiRouter } from "../app.ts";
import { githubAppApiBaseFrom } from "../github-api-config.ts";
import { githubCallbackUrl } from "../github-link.ts";
import {
  githubPackagesConfigFromEnv,
  githubPackagesOutbound,
} from "../github-packages-config.ts";
import {
  carryOverGitHubWebhookSettings,
  createGitHubWebhookSettingsAdmin,
  githubWebhookUrlFrom,
} from "../github-webhook-settings.ts";
import { registerAgentGitHubRoutes } from "../routes/github/agent-github.ts";
import { registerGitHubAppRoutes } from "../routes/github/github-app.ts";
import { registerGitHubPackagesRoutes } from "../routes/github/github-packages.ts";
import { registerGitHubRepositoryRoutes } from "../routes/github/github-repositories.ts";
import { registerGitHubSettingsRoutes } from "../routes/github/github-settings.ts";
import { registerGitHubWebhookSettingsRoutes } from "../routes/github/github-webhook-settings.ts";
import type { Access } from "./access.ts";
import type { Catalog } from "./catalog.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";

export type GitHubApp = ReturnType<typeof wireGitHubApp>;

/** The GitHub App, its repositories and the settings of both. */
export function wireGitHubApp(
  parts: Environment & Databases & Catalog & Access,
) {
  const {
    db,
    secretKey,
    logger,
    outbound,
    authorization,
    catalogRepositoryStore,
    agentStore,
    catalogRegistry,
    CATALOG_READ_RETRY_MS,
    catalog,
    consoleOrigin,
  } = parts;
  const githubSettingsStore = createPostgresGitHubSettingsStore(db);
  const githubAppStore = createPostgresGitHubAppStore(db, secretKey);
  const registeredGitHub = wireGitHubRegistry({
    appStore: githubAppStore,
    logger,
    ...outbound.github,
  });
  const reloadRegisteredGitHub = (): Promise<void> =>
    registeredGitHub.refresh();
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
    repositoryCeiling: (id) => workspaceRepositoryCeiling(db, id),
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
  const githubWebhookDeliveries = createPostgresGitHubWebhookDeliveryStore(db);
  const githubWebhookSettingsAdmin = createGitHubWebhookSettingsAdmin({
    authorization,
    store: githubWebhookSettingsStore,
    deliveries: githubWebhookDeliveries,
    apps: () => listGitHubWebhookApps(db, secretKey),
    setHook: wireGitHubAppHookConfig({ logger }),
    warn: (message, fields) => logger.warn(message, fields ?? {}),
  });
  const githubApps = createGitHubAppService({
    authorization,
    store: githubAppStore,
    directory: githubAppDirectory,
    apiBase: githubAppApiBaseFrom(process.env),
    webhookUrl: githubWebhookUrlFrom(githubWebhookSettingsStore),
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
        logger.info("GitHub App manifest state refused", { check }),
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
        logger.info("GitHub installation state refused", { check }),
    },
  });
  const { github, githubGateStore, githubConnections, githubResolver } =
    wireGitHubGate({
      db,
      catalog,
      registry: registeredGitHub,
      logger,
      pins: githubPins,
      agents: githubAgentContextOn(db, agentStore, githubSettingsStore),
      ...outbound.github,
    });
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
  return {
    githubSettingsStore,
    githubAppStore,
    registeredGitHub,
    githubAppDirectory,
    githubRepositories,
    githubWebhookDeliveries,
    githubWebhookSettingsAdmin,
    githubApps,
    github,
    githubGateStore,
    githubConnections,
    githubResolver,
    githubOAuth,
    githubCallback,
    githubSettings,
    githubPackagesConfig,
    githubPackagesStore,
    githubPackages,
    agentGitHub,
  };
}

export function githubAppRoutes(
  router: ApiRouter,
  parts: Environment & GitHubApp,
) {
  const {
    githubApps,
    logger,
    githubRepositories,
    githubSettings,
    githubPackages,
    agentGitHub,
    githubWebhookSettingsAdmin,
  } = parts;
  registerGitHubAppRoutes(router, githubApps, logger);
  registerGitHubRepositoryRoutes(router, githubRepositories);
  registerGitHubSettingsRoutes(router, githubSettings);
  registerGitHubPackagesRoutes(router, githubPackages);
  registerAgentGitHubRoutes(router, agentGitHub);
  registerGitHubWebhookSettingsRoutes(router, githubWebhookSettingsAdmin);
}
