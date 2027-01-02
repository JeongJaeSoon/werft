import {
  createPostgresCatalogRepositoryStore,
  createPostgresInstallationSettingsStore,
  readSettingsGeneration,
} from "@werft-ai/db";
import {
  CATALOG_REFRESH_MS,
  createCatalogRegistry,
  registryCatalog,
  withConsoleRepositories,
} from "@werft-ai/platform";
import { executionSeatsOf } from "../../wiring/execution-seats.ts";
import { createInstallationConfigSource } from "../../wiring/installation-config.ts";
import {
  installedAgentDeps,
  launchableKindsFromEnv,
  runtimeVersionsFromEnv,
} from "../catalog-config.ts";
import { sessionTitleDefaults } from "../egress/egress-authorizer.ts";
import { leftOutReporter, settingsSource } from "../installation/index.ts";
import { installationConfigStoreOf } from "../installation-config.ts";
import { installedToolCatalogView } from "../tool-catalogs.ts";
import type { Databases } from "./databases.ts";
import type { Environment } from "./environment.ts";

export type Catalog = ReturnType<typeof readInstallation>;

export function readInstallation(parts: Environment & Databases) {
  const { db, logger, secretKey } = parts;
  const installationConfigStore = installationConfigStoreOf(db);
  const installationConfig = createInstallationConfigSource({
    store: installationConfigStore,
    warn: (message, fields) => logger.warn(message, fields ?? {}),
    defaults: sessionTitleDefaults(process.env),
  });
  const executionSeats = executionSeatsOf(db, logger);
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
  const installed = installedAgentDeps(process.env).installedIsolation();
  return {
    installationConfigStore,
    installationConfig,
    executionSeats,
    catalogRepositoryStore,
    catalogRegistry,
    launchableKind,
    catalog,
    CATALOG_READ_RETRY_MS,
    installed,
  };
}
