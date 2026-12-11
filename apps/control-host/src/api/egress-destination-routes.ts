import {
  createPostgresEgressDestinationStore,
  createPostgresWorkspaceMcpStore,
} from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  createEgressDestinationService,
  type EgressDestinationNetworkCheck,
} from "@werft-ai/platform";
import type { ApiRouter } from "./app.ts";
import { egressCredentialRoute } from "./egress-credential-route.ts";
import type { WorkspaceMcpHosts } from "./routes/extensions/mcp/workspace-mcp.ts";
import { registerEgressDestinationRoutes } from "./routes/workers/egress-destinations.ts";

/**
 * The console's network access routes: a workspace's allowed addresses,
 * judged as a model connection's endpoint is and never one a credential is
 * carried to.
 */
export function egressDestinationRoutes(deps: {
  db: Parameters<typeof createPostgresEgressDestinationStore>[0];
  authorization: AuthorizationPolicy;
  network: EgressDestinationNetworkCheck;
  listed: WorkspaceMcpHosts | null;
}): (router: ApiRouter) => void {
  const store = createPostgresEgressDestinationStore(deps.db);
  // Server URLs are read only, so the store needs no secret key.
  const mcpServers = createPostgresWorkspaceMcpStore(deps.db, null);
  const service = createEgressDestinationService({
    authorization: deps.authorization,
    store,
    network: deps.network,
    credentialRoute: egressCredentialRoute({
      listed: deps.listed,
      connectionEndpoints: () => store.connectionEndpoints(),
      mcpServerUrls: async (workspaceId) =>
        (await mcpServers.list(workspaceId)).map((server) => server.url),
    }),
  });
  return (router) => registerEgressDestinationRoutes(router, service);
}
