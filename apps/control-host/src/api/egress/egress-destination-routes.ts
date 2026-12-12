import { createPostgresEgressDestinationStore } from "@werft-ai/db";
import {
  type AuthorizationPolicy,
  createEgressDestinationService,
  type EgressDestinationNetworkCheck,
} from "@werft-ai/platform";
import type { ApiRouter } from "../app.ts";
import { freshLookup } from "../installation/installation-hosts.ts";
import type { WorkspaceMcpHosts } from "../routes/extensions/mcp/workspace-mcp.ts";
import { registerEgressDestinationRoutes } from "../routes/workers/egress-destinations.ts";
import { egressCredentialRoutesOf } from "./egress-credential-route.ts";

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
  const credential = egressCredentialRoutesOf(deps.db, deps.listed);
  const service = createEgressDestinationService({
    authorization: deps.authorization,
    store: createPostgresEgressDestinationStore(deps.db),
    network: deps.network,
    credentialRoute: credential.route,
    credentialHosts: credential.hosts,
    resolve: async (host) =>
      (await freshLookup(host)).map((answer) => answer.address),
  });
  return (router) => registerEgressDestinationRoutes(router, service);
}
