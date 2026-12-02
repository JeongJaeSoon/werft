import { egressCredentialUrlOf } from "@werft-ai/contracts/execution";
import { parseEgressProxyUrl } from "@werft-ai/platform";

/** The wait a public registry's new release gets unless the operator sets one. */
export const DEFAULT_PACKAGES_MIN_RELEASE_AGE_DAYS = 7;

/**
 * How many days old a public registry's release must be before a session
 * can install it; 0 turns the wait off.
 */
export function packagesMinReleaseAgeDaysFromEnv(
  env: Record<string, string | undefined>,
): number {
  const value = env.PACKAGES_MIN_RELEASE_AGE_DAYS?.trim();
  if (value === undefined || value === "") {
    return DEFAULT_PACKAGES_MIN_RELEASE_AGE_DAYS;
  }
  if (!/^\d{1,4}$/.test(value) || Number(value) > 3650) {
    throw new Error(
      "PACKAGES_MIN_RELEASE_AGE_DAYS must be a whole number of days from 0 (no wait) to 3650",
    );
  }
  return Number(value);
}

/**
 * Where workers reach the egress proxy's credential routes, from the same
 * variables the scheduler hands them on with, so a push that adds one of
 * those addresses is refused. Null when the API was not given them.
 */
export function internalRouteOriginFromEnv(
  env: Record<string, string | undefined>,
): string | null {
  const raw = env.EXECUTION_EGRESS_PROXY_URL?.trim();
  if (raw === undefined || raw === "") return null;
  const proxy = parseEgressProxyUrl(raw, "the proxy's host name");
  const port = env.EXECUTION_EGRESS_CREDENTIAL_PORT?.trim() || "3129";
  if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    throw new Error("EXECUTION_EGRESS_CREDENTIAL_PORT must be a port number");
  }
  return egressCredentialUrlOf({
    egressProxyUrl: proxy.toString(),
    egressCredentialPort: Number(port),
  });
}
