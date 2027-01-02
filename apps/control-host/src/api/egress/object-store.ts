import { unanswerable, WorkerGatewayError } from "@werft-ai/platform";
import type { ObjectRouteSigner } from "@werft-ai/storage";
import { hostPortOf } from "../oidc/provider-http.ts";
import type { EgressAuthorizerDeps } from "./deps.ts";

// The fence first, then the request: a token whose attempt lost its
// session learns nothing about which of its requests would have passed.
export async function authorizeObjectStore(
  deps: Pick<EgressAuthorizerDeps, "gateway" | "objectStore" | "objectStoreAt">,
  token: string,
  { request }: { request: Parameters<ObjectRouteSigner["sign"]>[0] },
  /** The proxy said it keeps to a mark on every route. */
  routes: boolean,
) {
  const access = await deps.gateway.authorizeObjectAccess({ token, request });
  if (deps.objectStore === undefined) {
    throw new WorkerGatewayError(
      503,
      "BACKEND_UNAVAILABLE",
      "This API has no object store to sign for",
      undefined,
      undefined,
      undefined,
      undefined,
      "object_store_unset",
    );
  }
  const signed = await deps.objectStore.sign(request, access.scope);
  if (signed.kind === "refused") {
    throw new WorkerGatewayError(403, "FORBIDDEN", signed.reason);
  }
  return {
    session_id: access.session_id,
    attempt_id: access.attempt_id,
    upstream: {
      url: signed.url,
      target: signed.target,
      headers: signed.headers,
      ...(routes ? await objectStoreMark(deps, signed.url) : {}),
    },
  };
}

/** Said while the object store's host has no judgment; the proxy words it. */
export const OBJECT_STORE_UNJUDGED = "object_store_unjudged";

/**
 * The object store's host as last judged, with the installation's own hosts
 * but itself to deny: the proxy holds it to that one host:port by the rules
 * of its network and judges its addresses again as it connects, so a stale
 * judgment refuses, never opens. Nothing for a URL signed for anywhere but
 * that host:port, for a host judged as never reached (the installation's
 * own, some addresses private and some public), and for public plain http:
 * the proxy, which keeps no list, then refuses the grant.
 * With no judgment yet, or one that could not tell, there is no grant to
 * refuse: the proxy is told to ask again, as the judgment comes on a beat.
 */
async function objectStoreMark(
  deps: Pick<EgressAuthorizerDeps, "objectStoreAt">,
  url: string,
): Promise<{ allow: "public_https" | "private"; deny: string[] } | object> {
  if (deps.objectStoreAt === undefined) return {};
  // The judgment and the deny list are of one host:port: a container whose
  // address the store's name answers with is opened at that port alone.
  const signedFor = URL.parse(url);
  if (
    signedFor === null ||
    hostPortOf(signedFor) !== deps.objectStoreAt.hostPort
  ) {
    return {};
  }
  const network = deps.objectStoreAt.network();
  if (network === null) {
    throw unanswerable(
      "The object store's address is not judged yet, so the object store is not reached; try again",
      OBJECT_STORE_UNJUDGED,
    );
  }
  if (
    network === "refused" ||
    (network === "public" && URL.parse(url)?.protocol !== "https:")
  ) {
    return {};
  }
  const deny = await deps.objectStoreAt.deny();
  if (deny === null || deny.length === 0) {
    const reason =
      network === "private"
        ? "private_deny_unavailable"
        : "installation_hosts_pending";
    throw unanswerable(
      "The installation's own addresses could not be told, so the object store is not reached; try again",
      reason,
    );
  }
  return {
    allow: network === "private" ? "private" : "public_https",
    deny: [...deny],
  };
}
