import {
  createPostgresApiConnectionStore,
  createPostgresEgressAllowRequestStore,
  createPostgresEgressDestinationStore,
  savedRedirectHosts,
} from "@werft-ai/db";
import {
  parseTracingSettings,
  type TracingSettings,
} from "@werft-ai/observability";
import {
  type AuthorizationPolicy,
  createApiConnectionService,
  createEgressAllowRequestService,
  createEgressCaService,
  createEgressDestinationService,
  type EgressDestinationNetworkCheck,
  egressHostOf,
  type SecretKey,
} from "@werft-ai/platform";
import type { ApiRouter } from "../app.ts";
import { loadSecretKey } from "../catalog-config.ts";
import { freshLookup } from "../installation/installation-hosts.ts";
import { registerApiConnectionRoutes } from "../routes/extensions/api-connections/routes.ts";
import { registerEgressAllowRequestRoutes } from "../routes/workers/egress-allow-requests.ts";
import { registerEgressCaRoutes } from "../routes/workers/egress-ca.ts";
import { registerEgressDestinationRoutes } from "../routes/workers/egress-destinations.ts";
import { egressCaStoreOf } from "./egress-ca.ts";
import { egressCredentialRoutesOf } from "./egress-credential-route.ts";

/** The process's master key, which server startup already loaded; null when unreadable. */
function keyOrNull(): SecretKey | null {
  try {
    return loadSecretKey(process.env);
  } catch {
    return null;
  }
}

type EgressDestinationDeps = {
  db: Parameters<typeof createPostgresEgressDestinationStore>[0];
  authorization: AuthorizationPolicy;
  network: EgressDestinationNetworkCheck;
  /** Where the object store route sends; null with checkpoints off. */
  objectStoreUrl: string | null;
  /**
   * The installation's package download hosts, never an allowed address.
   * Left out, the saved list, which the store reads again under its lock.
   */
  redirectHosts?: (() => Promise<readonly string[]>) | undefined;
  /**
   * Its collector's host is never an allowed address; none with tracing off.
   * Left out, this process's own `OTEL_*` settings, which server startup has
   * already parsed.
   */
  tracing?: TracingSettings | undefined;
};

/** A workspace's allowed addresses, as the console and an import judge one. */
export function egressDestinationServiceOf(deps: EgressDestinationDeps) {
  const tracing = deps.tracing ?? parseTracingSettings(process.env);
  const credential = egressCredentialRoutesOf(deps.db, deps.objectStoreUrl);
  return createEgressDestinationService({
    authorization: deps.authorization,
    store: createPostgresEgressDestinationStore(deps.db),
    network: deps.network,
    routedHosts: credential.routed,
    directHosts: credential.modelEndpoints,
    redirectHosts: deps.redirectHosts ?? (() => savedRedirectHosts(deps.db)),
    resolve: async (host) =>
      (await freshLookup(host)).map((answer) => answer.address),
    collectorHost:
      tracing === undefined
        ? null
        : egressHostOf(new URL(tracing.endpoint).hostname),
  });
}

/**
 * The console's network access routes: a workspace's allowed addresses,
 * judged as a model connection's endpoint is and never one a credential is
 * carried to, the requests to allow one an agent was refused, judged the
 * same way when allowed, and the certificate authority of inspected HTTPS.
 */
export function egressDestinationRoutes(
  deps: EgressDestinationDeps & {
    /** Left out, this process's master key (`egressCaStoreOf`). */
    secretKey?: SecretKey | undefined;
  },
): (router: ApiRouter) => void {
  const service = egressDestinationServiceOf(deps);
  const credential = egressCredentialRoutesOf(deps.db, deps.objectStoreUrl);
  const requests = createEgressAllowRequestService({
    authorization: deps.authorization,
    store: createPostgresEgressAllowRequestStore(deps.db),
    judge: service.judge,
  });
  const ca = createEgressCaService({
    authorization: deps.authorization,
    store: egressCaStoreOf(deps.db, deps.secretKey),
  });
  return (router) => {
    registerApiConnectionRoutes(
      router,
      createApiConnectionService({
        authorization: deps.authorization,
        store: createPostgresApiConnectionStore(
          deps.db,
          deps.secretKey ?? keyOrNull(),
          async (workspaceId) => {
            const [routed, modelEndpoint] = await Promise.all([
              credential.routed(workspaceId),
              credential.modelEndpoints(workspaceId),
            ]);
            return { routed, modelEndpoint };
          },
        ),
      }),
    );
    registerEgressDestinationRoutes(router, service);
    registerEgressAllowRequestRoutes(router, requests);
    registerEgressCaRoutes(router, ca);
  };
}
