import {
  createPostgresEgressDestinationStore,
  createPostgresWorkspaceMcpStore,
} from "@werft-ai/db";
import {
  GITHUB_PACKAGES_UPSTREAMS,
  PUBLIC_PACKAGE_HOSTS,
} from "@werft-ai/platform";
import { hostPortOf } from "../oidc/provider-http.ts";

const keyOf = (url: string): string | null => {
  const parsed = URL.parse(url);
  return parsed === null ? null : hostPortOf(parsed);
};

export type CredentialSources = {
  /** Where the object store route sends; null with checkpoints off. */
  objectStoreUrl: string | null;
  connectionEndpoints: () => Promise<string[]>;
  repositoryUrls: () => Promise<string[]>;
  mcpServerUrls: (workspaceId: string) => Promise<string[]>;
};

/**
 * The host:ports every workspace's credential routes serve whatever it
 * registers: the public package registries, over plain HTTP as well, GitHub
 * Packages and the object store.
 */
function fixedCredentialKeys(objectStoreUrl: string | null): Set<string> {
  const fixed = new Set(
    PUBLIC_PACKAGE_HOSTS.flatMap((host) => [`${host}:443`, `${host}:80`]),
  );
  for (const url of [
    ...Object.values(GITHUB_PACKAGES_UPSTREAMS),
    ...(objectStoreUrl === null ? [] : [objectStoreUrl]),
  ]) {
    const key = keyOf(url);
    if (key !== null) fixed.add(key);
  }
  return fixed;
}

/**
 * Whether host:port is a model connection's endpoint and no other credential
 * route's: the one kind an allowed address opens for a session's own calls.
 */
export function egressModelEndpoint(
  deps: CredentialSources,
): (workspaceId: string, host: string, port: number) => Promise<boolean> {
  const hostsOf = egressModelEndpoints(deps);
  return async (workspaceId, host, port) =>
    (await hostsOf(workspaceId))(host, port);
}

/** `egressModelEndpoint` for one workspace's list, read once. */
export function egressModelEndpoints(
  deps: CredentialSources,
): (workspaceId: string) => Promise<(host: string, port: number) => boolean> {
  const others = credentialKeys({
    ...deps,
    connectionEndpoints: async () => [],
  });
  return async (workspaceId) => {
    const [endpoints, held] = await Promise.all([
      deps.connectionEndpoints(),
      others(workspaceId),
    ]);
    const models = new Set(endpoints.map(keyOf));
    return (host, port) => {
      const key = `${host}:${port}`;
      return models.has(key) && !held.has(key);
    };
  };
}

/**
 * Whether host:port is one a credential is carried to, for one workspace's
 * list: an allowed address for it is saved and marked as such.
 */
export function egressRoutedHosts(
  deps: CredentialSources,
): (workspaceId: string) => Promise<(host: string, port: number) => boolean> {
  const keysOf = credentialKeys(deps);
  return async (workspaceId) => {
    const keys = await keysOf(workspaceId);
    return (host, port) => keys.has(`${host}:${port}`);
  };
}

/** Every host:port a credential is carried to for the workspace. */
function credentialKeys(
  deps: CredentialSources,
): (workspaceId: string) => Promise<Set<string>> {
  const fixed = fixedCredentialKeys(deps.objectStoreUrl);
  return async (workspaceId) => {
    const [endpoints, repositories, servers] = await Promise.all([
      deps.connectionEndpoints(),
      deps.repositoryUrls(),
      deps.mcpServerUrls(workspaceId),
    ]);
    const keys = new Set(fixed);
    for (const url of [...endpoints, ...repositories, ...servers]) {
      const key = keyOf(url);
      if (key !== null) keys.add(key);
    }
    return keys;
  };
}

/**
 * Whether a host:port is one the credential route carries a credential to,
 * for that workspace: a model connection's endpoint (any workspace's: the
 * connections are the installation's), a repository's git host, one of the
 * workspace's MCP servers, a package registry, or the object store. Asked
 * of each question the egress proxy puts, so a direct path never skips that
 * route's checks.
 */
export function egressCredentialRoute(
  deps: CredentialSources,
): (workspaceId: string, host: string, port: number) => Promise<boolean> {
  const keysOf = credentialKeys(deps);
  return async (workspaceId, host, port) =>
    (await keysOf(workspaceId)).has(`${host}:${port}`);
}

/** The hosts a credential is carried to at `port`, for that workspace. */
export function egressCredentialHosts(
  deps: CredentialSources,
): (workspaceId: string, port: number) => Promise<string[]> {
  const keysOf = credentialKeys(deps);
  return async (workspaceId, port) => {
    const hosts: string[] = [];
    for (const key of await keysOf(workspaceId)) {
      const colon = key.lastIndexOf(":");
      if (key.slice(colon + 1) === String(port)) {
        hosts.push(key.slice(0, colon));
      }
    }
    return hosts;
  };
}

/** Both questions, over the database's connections, repositories and MCP servers. */
export function egressCredentialRoutesOf(
  db: Parameters<typeof createPostgresEgressDestinationStore>[0],
  objectStoreUrl: string | null,
) {
  const store = createPostgresEgressDestinationStore(db);
  // Server URLs are read only, so the store needs no secret key.
  const mcpServers = createPostgresWorkspaceMcpStore(db, null);
  const sources: CredentialSources = {
    objectStoreUrl,
    connectionEndpoints: () => store.connectionEndpoints(),
    repositoryUrls: () => store.repositoryUrls(),
    mcpServerUrls: async (workspaceId) =>
      (await mcpServers.list(workspaceId))
        .filter((server) => server.network !== "unchecked")
        .map((server) => server.url),
  };
  return {
    route: egressCredentialRoute(sources),
    hosts: egressCredentialHosts(sources),
    routed: egressRoutedHosts(sources),
    modelEndpoint: egressModelEndpoint(sources),
    modelEndpoints: egressModelEndpoints(sources),
  };
}
