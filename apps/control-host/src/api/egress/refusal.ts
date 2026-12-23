import type { EgressAuthorizerDeps, EndedProviderCall } from "./deps.ts";
import {
  EGRESS_PROVIDER_ERROR_TYPE_HEADER,
  EGRESS_PROVIDER_STATUS_HEADER,
} from "./headers.ts";

/**
 * Hands on that the provider refused a call's key (401) or the model to it
 * (403), from the headers the proxy sets on a provider's own answer alone. A
 * 403 only when its body named an error type: something in front of the
 * provider may refuse one request for what it says. Never rejects.
 */
export async function noteRefusal(
  deps: Pick<EgressAuthorizerDeps, "logger" | "recordRefusal">,
  headers: Headers,
  call: EndedProviderCall,
): Promise<void> {
  const status = headers.get(EGRESS_PROVIDER_STATUS_HEADER);
  const refused =
    status === "401"
      ? 401
      : status === "403" && headers.has(EGRESS_PROVIDER_ERROR_TYPE_HEADER)
        ? 403
        : null;
  if (refused === null) return;
  try {
    await deps.recordRefusal?.({ call, status: refused });
  } catch (error) {
    deps.logger.warn("Provider refusal not kept", {
      status: refused,
      error: error instanceof Error ? error.name : "error",
    });
  }
}
