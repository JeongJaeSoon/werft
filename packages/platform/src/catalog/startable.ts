import {
  type AgentGitHubSettingsRow,
  type AgentRelease,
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
import { repositoryInCeiling } from "./repository-ceiling.ts";

/** The models a connection offers, in its order. */
export function connectionModels(connection: {
  models: readonly string[];
}): string[] {
  return [...new Set(connection.models)];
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

/**
 * Whether a session of the release that names no repository, as Slack's do,
 * can start: its connection runs its model here, and the repository its
 * policy starts on passes the agent's list and the workspace's ceiling as
 * `createSession` applies them.
 */
export function releaseStartable(
  catalog: SessionCatalogView,
  release: Pick<
    AgentRelease,
    "connection_id" | "repository_id" | "policy_pins"
  > & {
    model: string | undefined;
  },
  agentRow: AgentGitHubSettingsRow | null,
  repositoryCeiling: RepositoryCeiling | null,
): boolean {
  if (
    release.model === undefined ||
    connectionRefusal(catalog, release.connection_id, release.model) !== null
  ) {
    return false;
  }
  const policy = newSessionGitHubPolicy(agentRow, release.policy_pins.github);
  const repositoryId = startRepositoryOf(null, policy, release.repository_id);
  if (policy.source === "agent" && policy.settings === "invalid") return false;
  if (repositoryId === null) return true;
  if (!Object.hasOwn(catalog.repositories, repositoryId)) return false;
  if (
    policy.source === "agent" &&
    policy.settings !== "invalid" &&
    !policy.settings?.repositories.includes(repositoryId)
  ) {
    return false;
  }
  return repositoryInCeiling(catalog, repositoryCeiling, repositoryId);
}
