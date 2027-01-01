import {
  createPostgresCatalogRepositoryStore,
  createPostgresInstallationSettingsStore,
  type Database,
  readSettingsGeneration,
} from "@werft-ai/db";
import {
  createCatalogRegistry,
  registryCatalog,
  settingsView,
} from "@werft-ai/platform";
import { runtimeVersionsFromEnv } from "../api/catalog-config.ts";
import { slackRepositoryViews } from "./repository-views.ts";

type Environment = Readonly<Record<string, string | undefined>>;

export const slackCatalogRegistry = (db: Database) =>
  createCatalogRegistry({
    repositories: createPostgresCatalogRepositoryStore(db),
    generation: { read: () => readSettingsGeneration(db) },
    settings: {
      read: async () =>
        settingsView(
          await createPostgresInstallationSettingsStore(db, null).read(),
          () => SLACK_ROLE_CREDENTIAL,
        ),
    },
  });

export function slackCatalog(
  db: Database,
  environment: Environment,
  registry = slackCatalogRegistry(db),
) {
  const runtimeVersions = runtimeVersionsFromEnv(environment);
  return registryCatalog(
    {
      repositories: {},
      ...(runtimeVersions === undefined
        ? {}
        : { runtime_versions: runtimeVersions }),
    },
    registry,
    // The api's catalog, so a release the console's repositories allow runs
    // here too.
    (rows, settings) => slackRepositoryViews(rows, settings?.repositories),
  );
}

// Stands in for every credential in the slack role's settings: never sent.
const SLACK_ROLE_CREDENTIAL = "slack-role-holds-no-credential";
