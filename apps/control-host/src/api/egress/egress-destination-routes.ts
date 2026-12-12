import {
  createPostgresEgressAllowRequestStore,
  createPostgresEgressDestinationStore,
} from "@werft-ai/db";
import {
  parseTracingSettings,
  type TracingSettings,
} from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createEgressAllowRequestService,
  createEgressDestinationService,
  type EgressDestinationNetworkCheck,
  egressHostOf,
} from "@werft-ai/platform";
import type { ApiRouter } from "../app.ts";
import { freshLookup } from "../installation/installation-hosts.ts";
import type { WorkspaceMcpHosts } from "../routes/extensions/mcp/workspace-mcp.ts";
import { registerEgressAllowRequestRoutes } from "../routes/workers/egress-allow-requests.ts";
import { registerEgressDestinationRoutes } from "../routes/workers/egress-destinations.ts";
import { egressCredentialRoutesOf } from "./egress-credential-route.ts";

/**
 * The console's network access routes: a workspace's allowed addresses,
 * judged as a model connection's endpoint is and never one a credential is
 * carried to, and the requests to allow one an agent was refused, judged
 * the same way when allowed.
 */
export function egressDestinationRoutes(deps: {
  db: Parameters<typeof createPostgresEgressDestinationStore>[0];
  authorization: AuthorizationPolicy;
  network: EgressDestinationNetworkCheck;
  listed: WorkspaceMcpHosts | null;
  /**
   * Its collector's host is never an allowed address; none with tracing off.
   * Left out, this process's own `OTEL_*` settings, which server startup has
   * already parsed.
   */
  tracing?: TracingSettings | undefined;
}): (router: ApiRouter) => void {
  const tracing = deps.tracing ?? parseTracingSettings(process.env);
  const credential = egressCredentialRoutesOf(deps.db, deps.listed);
  const service = createEgressDestinationService({
    authorization: deps.authorization,
    store: createPostgresEgressDestinationStore(deps.db),
    network: deps.network,
    credentialRoute: credential.route,
    credentialHosts: credential.hosts,
    resolve: async (host) =>
      (await freshLookup(host)).map((answer) => answer.address),
    collectorHost:
      tracing === undefined
        ? null
        : egressHostOf(new URL(tracing.endpoint).hostname),
  });
  const requests = createEgressAllowRequestService({
    authorization: deps.authorization,
    store: createPostgresEgressAllowRequestStore(deps.db),
    judge: service.judge,
  });
  return (router) => {
    registerEgressDestinationRoutes(router, service);
    registerEgressAllowRequestRoutes(router, requests);
  };
}
