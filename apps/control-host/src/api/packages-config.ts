import { egressCredentialUrlOf } from "@werft-ai/contracts/execution";
import { parseEgressProxyUrl } from "@werft-ai/platform";
import type { InstallationConfigSource } from "../wiring/installation-config.ts";

/**
 * The release age the gateway asks at each packages grant: the console's
 * setting, whatever the API's environment still holds.
 */
export const packagesMinReleaseAgeDaysOf =
  (config: Pick<InstallationConfigSource, "get">) => () =>
    config.get("packages_min_release_age_days");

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
