import {
  createPostgresEgressForwardMark,
  createPostgresWebReadStore,
  type Database,
  isAssistantSession,
  keepWebReadRefusal,
  recordEgressAccess,
} from "@werft-ai/db";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  createWebReadService,
  type SecretBox,
  type WebPageReader,
} from "@werft-ai/platform";
import { egressCredentialRoutesOf } from "../api/egress/egress-credential-route.ts";
import { askProxyToRead, type WebReadGrants } from "../api/egress/web-read.ts";

/**
 * The assistant's web reads: the tool's side, which judges an address, and
 * the authorizer's, which tells the proxy the one its token stands for.
 */
export function wireWebReads(deps: {
  db: Database;
  secretKey: SecretBox;
  logger: StructuredLogger;
  /** Where the object store route sends; null with checkpoints off. */
  objectStoreUrl: string | null;
  installationHosts: () => Promise<readonly string[] | null>;
  /** The proxies' credential listener; null when none is known. */
  proxy: { host: string; port: number } | null;
}): {
  reader: WebPageReader;
  notAsked: ReturnType<typeof createWebReadService>["notAsked"];
  grants: WebReadGrants;
} {
  const { db, logger, installationHosts, proxy } = deps;
  const store = createPostgresWebReadStore(db, deps.secretKey);
  const credential = egressCredentialRoutesOf(db, deps.objectStoreUrl);
  const service = createWebReadService({
    store,
    ask:
      proxy === null
        ? async () => null
        : askProxyToRead(`http://${proxy.host}:${proxy.port}`),
    refused: (refusal) => keepWebReadRefusal(db, refusal, logger),
    credentialRoute: credential.route,
    modelEndpoint: credential.modelEndpoint,
    installationHosts,
    mark: createPostgresEgressForwardMark(db),
    recordAccess: (access) =>
      recordEgressAccess(db, { ...access, route: "forward", routeRef: null }),
    recordFailed: (error) =>
      logger.warn("Egress denial not recorded", {
        // The name only: a driver's message can carry a statement's values.
        error: error instanceof Error ? error.name : "unknown",
      }),
  });
  return {
    reader: {
      readsFor: (sessionId) => isAssistantSession(db, sessionId),
      read: service.read,
    },
    notAsked: service.notAsked,
    grants: { spend: store.spend, hosts: installationHosts },
  };
}
