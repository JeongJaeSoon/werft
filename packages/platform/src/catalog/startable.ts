import {
  type AgentGitHubSettingsRow,
  type AgentRelease,
  calledModel,
  newSessionGitHubPolicy,
  type ProviderKind,
  type RepositoryCeiling,
  RUNTIME_KIND_OF_PROVIDER,
  type RuntimeKind,
  startRepositoryOf,
} from "@werft-ai/contracts";
import type {
  CatalogConnectionView,
  RuntimeAtVersion,
  RuntimeVersions,
  SessionCatalogView,
} from "./catalog.ts";
import { repositoryInCeiling, usesGitHubApp } from "./repository-ceiling.ts";

/** The models a connection offers, in its order. */
export function connectionModels(connection: {
  models: readonly string[];
}): string[] {
  return [...new Set(connection.models)];
}

/** Whether a connection offers `model`, by its own name or a family's. */
export function connectionCalls(
  connection: { models: readonly string[] },
  model: string,
): boolean {
  return connection.models.some((name) => calledModel(name) === model);
}

/** Whether a release's runtime runs on the configured images. */
export function runtimeVersionAccepted(
  catalog: { runtime_versions?: RuntimeVersions | undefined },
  runtime: RuntimeAtVersion,
): boolean {
  const accepted = catalog.runtime_versions?.accepted;
  return accepted === undefined || runtimeListed(accepted, runtime);
}

export function runtimeListed(
  accepted: readonly RuntimeAtVersion[],
  runtime: RuntimeAtVersion,
): boolean {
  return accepted.some(
    (listed) =>
      listed.kind === runtime.kind && listed.version === runtime.version,
  );
}

/** The connection an id names, when it is enabled and its credential resolves. */
export function connectionOf<C extends CatalogConnectionView>(
  catalog: { connections: Readonly<Record<string, C>> },
  connectionId: string,
): C | undefined {
  return Object.hasOwn(catalog.connections, connectionId)
    ? catalog.connections[connectionId]
    : undefined;
}

/** The runtime a connection's kind runs on. */
export function runtimeKindOfProvider(kind: ProviderKind): RuntimeKind {
  return RUNTIME_KIND_OF_PROVIDER[kind];
}

/**
 * Why a session on `model` over `connectionId` cannot run here, or null when
 * it can: the connection is disabled or gone, or the model left its list.
 */
export function connectionRefusal(
  catalog: { connections: Readonly<Record<string, CatalogConnectionView>> },
  connectionId: string,
  model: string,
): "connection_missing" | "model_removed" | null {
  const connection = connectionOf(catalog, connectionId);
  if (connection === undefined) return "connection_missing";
  return connectionModels(connection).includes(model) ? null : "model_removed";
}

type StartableRelease = Pick<
  AgentRelease,
  "connection_id" | "repository_id" | "policy_pins"
> & {
  model: string | undefined;
};

/**
 * Whether a session of the release that names no repository, as Slack's do,
 * can start: its connection runs its model here, and the repository its
 * policy starts on passes the agent's list and the workspace's ceiling as
 * `createSession` applies them.
 */
export function releaseStartable(
  catalog: SessionCatalogView,
  release: StartableRelease,
  agentRow: AgentGitHubSettingsRow | null,
  repositoryCeiling: RepositoryCeiling | null,
): boolean {
  return (
    releaseStartRefusal(catalog, release, agentRow, repositoryCeiling, true) ===
    null
  );
}

/**
 * Who can mend a start `releaseStartable` refuses. `app_missing`: no GitHub
 * App reaches the repository and the workspace has no installation, which a
 * workspace owner adds. `repository_not_chosen`: the agent's GitHub settings
 * leave it out, which an agent manager picks. `over_ceiling`: the workspace's
 * ceiling. `unknown`: the connection, the model, settings that cannot be
 * read, or a repository gone from the catalog while an App is installed.
 */
export type ReleaseStartRefusal =
  | "app_missing"
  | "repository_not_chosen"
  | "over_ceiling"
  | "unknown";

/** Why `releaseStartable` refuses, or null when it does not. */
export function releaseStartRefusal(
  catalog: SessionCatalogView,
  release: StartableRelease,
  agentRow: AgentGitHubSettingsRow | null,
  repositoryCeiling: RepositoryCeiling | null,
  githubAppInstalled: boolean,
): ReleaseStartRefusal | null {
  if (
    release.model === undefined ||
    connectionRefusal(catalog, release.connection_id, release.model) !== null
  ) {
    return "unknown";
  }
  const policy = newSessionGitHubPolicy(agentRow, release.policy_pins.github);
  const repositoryId = startRepositoryOf(null, policy, release.repository_id);
  if (
    policy.settings === "invalid" &&
    (policy.source === "agent" || repositoryId !== null)
  ) {
    return "unknown";
  }
  if (repositoryId === null) return null;
  const repository = Object.hasOwn(catalog.repositories, repositoryId)
    ? catalog.repositories[repositoryId]
    : undefined;
  if (repository === undefined) {
    return githubAppInstalled ? "unknown" : "app_missing";
  }
  // As `startRepositoryRefusal` reads the list: the agent's, or the
  // release's own when it pins one.
  const settings = policy.settings === "invalid" ? null : policy.settings;
  if (
    (policy.source === "agent" || settings !== null) &&
    !settings?.repositories.includes(repositoryId)
  ) {
    return "repository_not_chosen";
  }
  if (repositoryInCeiling(catalog, repositoryCeiling, repositoryId)) {
    return null;
  }
  return githubAppInstalled || usesGitHubApp(repository)
    ? "over_ceiling"
    : "app_missing";
}
