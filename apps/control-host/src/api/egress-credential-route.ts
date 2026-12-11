import {
  GITHUB_PACKAGES_UPSTREAMS,
  PUBLIC_PACKAGE_REGISTRIES,
} from "@werft-ai/platform";
import { hostPortOf } from "./oidc/provider-http.ts";
import type { WorkspaceMcpHosts } from "./routes/extensions/mcp/workspace-mcp.ts";

const keyOf = (url: string): string | null => {
  const parsed = URL.parse(url);
  return parsed === null ? null : hostPortOf(parsed);
};

/**
 * Whether a host:port is one the credential route carries a credential to,
 * for that workspace: a model connection's endpoint (any workspace's: the
 * connections are the installation's), one of the workspace's MCP servers,
 * a package registry, or a host on the operator's credential allowlists
 * (git hosts and the object store among them). Asked when an allowed address
 * is added, so a direct path never skips that route's checks.
 */
export function egressCredentialRoute(deps: {
  listed: WorkspaceMcpHosts | null;
  connectionEndpoints: () => Promise<string[]>;
  mcpServerUrls: (workspaceId: string) => Promise<string[]>;
}): (workspaceId: string, host: string, port: number) => Promise<boolean> {
  const fixed = new Set<string>(deps.listed?.credential ?? []);
  for (const url of [
    ...Object.values(PUBLIC_PACKAGE_REGISTRIES),
    ...Object.values(GITHUB_PACKAGES_UPSTREAMS),
  ]) {
    const key = keyOf(url);
    if (key !== null) fixed.add(key);
  }
  return async (workspaceId, host, port) => {
    const wanted = `${host}:${port}`;
    if (fixed.has(wanted)) return true;
    const [endpoints, servers] = await Promise.all([
      deps.connectionEndpoints(),
      deps.mcpServerUrls(workspaceId),
    ]);
    return [...endpoints, ...servers].some((url) => keyOf(url) === wanted);
  };
}
