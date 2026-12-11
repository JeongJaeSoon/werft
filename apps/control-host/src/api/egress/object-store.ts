import { WorkerGatewayError } from "@werft-ai/platform";
import type { ObjectRouteSigner } from "@werft-ai/storage";
import type { EgressAuthorizerDeps } from "./deps.ts";

// The fence first, then the request: a token whose attempt lost its
// session learns nothing about which of its requests would have passed.
export async function authorizeObjectStore(
  deps: Pick<EgressAuthorizerDeps, "gateway" | "objectStore">,
  token: string,
  request: { request: Parameters<ObjectRouteSigner["sign"]>[0] },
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
    },
  };
}
