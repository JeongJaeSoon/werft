import { WorkerGatewayError } from "@werft-ai/platform";
import type { ObjectRouteSigner } from "@werft-ai/storage";
import type { EgressAuthorizerDeps } from "./deps.ts";

// The fence first, then the request: a token whose attempt lost its
// session learns nothing about which of its requests would have passed.
export async function authorizeObjectStore(
  deps: Pick<EgressAuthorizerDeps, "gateway" | "objectStore" | "objectStoreAt">,
  token: string,
  request: { request: Parameters<ObjectRouteSigner["sign"]>[0] },
  /** The proxy said it keeps to a mark on every route. */
  routes: boolean,
) {
  const access = await deps.gateway.authorizeObjectAccess({ token });
  if (deps.objectStore === undefined) {
    throw new WorkerGatewayError(
      503,
      "BACKEND_UNAVAILABLE",
      "This API has no object store to sign for",
    );
  }
  const signed = await deps.objectStore.sign(request.request, access.scope);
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

/**
 * The object store's host as last judged, with the installation's own hosts
 * but itself to deny: the proxy holds it to that one host:port by the rules
 * of its network and judges its addresses again as it connects, so a stale
 * judgment refuses, never opens. Nothing while there is no judgment, or one
 * that is neither (some addresses private, some public), and for public plain
 * http: the proxy's own lists then decide, as before the marks.
 */
async function objectStoreMark(
  deps: Pick<EgressAuthorizerDeps, "objectStoreAt">,
  url: string,
): Promise<{ allow: "public_https" | "private"; deny: string[] } | object> {
  const network = deps.objectStoreAt?.network() ?? null;
  if (
    deps.objectStoreAt === undefined ||
    network === null ||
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
    throw new WorkerGatewayError(
      503,
      "BACKEND_UNAVAILABLE",
      "The installation's own addresses could not be told, so the object store is not reached; try again",
      true,
      undefined,
      reason,
    );
  }
  return {
    allow: network === "private" ? "private" : "public_https",
    deny: [...deny],
  };
}
