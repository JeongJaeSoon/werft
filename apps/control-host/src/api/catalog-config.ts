import {
  type CatalogRepositoryStore,
  configuredImageRuntimesFromEnv,
  createCatalogRegistry,
  type InstallationSettingsStore,
  type InstalledRuntimes,
  imagesOfEngine,
  installedIsolation,
  launchableImagesFor,
  RuntimeFeatureGate,
  type RuntimeVersions,
  registryCatalog,
  restorableRuntimesFor,
  runtimeVersionsOf,
  type SessionCatalog,
  settingsView,
  withConsoleRepositories,
} from "@werft-ai/platform";
import {
  equivalentToolCatalogVersions,
  installedDescriptors,
  installedRestorableRuntimes,
  installedToolCatalogs,
} from "@werft-ai/runtime-codecs";

/** The runtimes the worker image ships, as the control plane sees them. */
export const installedRuntimes = new RuntimeFeatureGate(installedDescriptors);

/** The runtime kinds the worker image ships. */
export const installedRuntimeKinds: readonly string[] =
  installedDescriptors.map(({ kind }) => kind);

/** The checkpoint engine of each installed runtime kind. */
export const installedEngines = installedDescriptors.map(
  ({ checkpointEngine, kind }) => ({ engine: checkpointEngine, runtime: kind }),
);

/** What the worker gateway reads of the installed runtimes. */
export const installedGatewayRuntimes = {
  engines: installedEngines,
  skillCalling: installedRuntimes.skillCalling.bind(installedRuntimes),
};

/** The version a new release of each installed runtime runs. */
export const installedRuntimeVersions: InstalledRuntimes = Object.fromEntries(
  installedDescriptors.map((descriptor) => [
    descriptor.kind,
    descriptor.runtimeVersion,
  ]),
);

/** What the agent service reads of the installation: runtimes and prepared isolation levels. */
export const installedAgentDeps = (
  env: Readonly<Record<string, string | undefined>>,
) => {
  // Read once, so a bad lowest level stops the api at start.
  const installed = installedIsolation(env);
  return {
    runtimes: installedRuntimeVersions,
    installedIsolation: () => installed,
  };
};

/**
 * The configured worker images' runtimes; undefined without them. Each kind
 * also names its older builds whose tool catalog is an image's own: a
 * release made on one of them still runs.
 */
export function runtimeVersionsFromEnv(
  env: Record<string, string | undefined>,
): RuntimeVersions | undefined {
  const runtimes = configuredImageRuntimesFromEnv(env);
  if (runtimes === null) return undefined;
  const listed = runtimeVersionsOf(runtimes, installedDescriptors).accepted;
  const accepted = new Map(
    listed.flatMap(({ kind, version, engine }) =>
      [
        version,
        ...equivalentToolCatalogVersions(installedToolCatalogs, kind, version),
      ].map(
        (each) =>
          [`${kind}\n${each}`, { kind, version: each, engine }] as const,
      ),
    ),
  );
  return { accepted: [...accepted.values()] };
}

/**
 * The earlier builds the configured images of a worker's build name as
 * ones they resume (`restorableRuntimesFor`), read once. With no image
 * runtime configured, the ones this build's own engine pin resumes: a
 * configured runtime that names none resumes none.
 */
export function restorableRuntimesFromEnv(
  env: Record<string, string | undefined>,
) {
  const runtimes =
    configuredImageRuntimesFromEnv(env) ?? installedRestorableRuntimes;
  return (build: Parameters<typeof restorableRuntimesFor>[1]) =>
    restorableRuntimesFor(runtimes, build);
}

/**
 * Whether a session of a runtime kind has an unretracted listed image of
 * its engine to launch on, by the scheduler's engine rule (the descriptor's
 * `checkpointEngine`). Always with the single-image settings, which retract
 * nothing. A kind with no listed image at all is not in the catalog either:
 * that session reads CATALOG_MISMATCH first.
 */
export function launchableKindsFromEnv(
  env: Record<string, string | undefined>,
): (kind: string) => boolean {
  const images = launchableImagesFor(env);
  return (kind) =>
    images === null ||
    imagesOfEngine(
      images,
      installedDescriptors.find((descriptor) => descriptor.kind === kind)
        ?.checkpointEngine ?? null,
    ).length > 0;
}

/** The catalog a one-off job reads: the installation's settings, read once. */
export async function databaseCatalog(options: {
  repositories: Pick<CatalogRepositoryStore, "readCatalog">;
  settings: Pick<InstallationSettingsStore, "read">;
  credential: () => string;
  env: Record<string, string | undefined>;
}): Promise<SessionCatalog> {
  const runtimeVersions = runtimeVersionsFromEnv(options.env);
  const { settings, credential } = options;
  const registry = createCatalogRegistry({
    repositories: options.repositories,
    settings: {
      read: async () => settingsView(await settings.read(), credential),
    },
  });
  await registry.refresh();
  return registryCatalog(
    {
      repositories: {},
      ...(runtimeVersions === undefined
        ? {}
        : { runtime_versions: runtimeVersions }),
    },
    registry,
    (rows, read) => withConsoleRepositories(rows, read?.repositories),
  );
}
