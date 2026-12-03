import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";

/** A download the packages route refused for its release's age. */
export type PackageHold = {
  /** The packages token the refused request carried. */
  token: string;
  attemptId: string | null;
  registry: string;
  package: string;
  version: string;
  publishedAt: string;
  minReleaseAgeDays: number;
};

export const PACKAGE_HOLDS_PATH = "/package-holds";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_IN_FLIGHT = 16;
/**
 * The most holds one attempt reports. The token is the session's to use, so
 * a tool that walks a package's versions stops adding receipts here.
 */
export const PACKAGE_HOLDS_PER_ATTEMPT = 50;
const MAX_ATTEMPTS_COUNTED = 10_000;

/**
 * Sends each hold to the authorizer, which keeps it as the session's
 * receipt, and forgets it. The refusal is answered before and whatever
 * happens here.
 */
export function createPackageHoldReporter(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  timeoutMs?: number;
  maxInFlight?: number;
}): (hold: PackageHold) => void {
  const url = new URL(PACKAGE_HOLDS_PATH, options.authorizerUrl);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxInFlight = options.maxInFlight ?? DEFAULT_MAX_IN_FLIGHT;
  const perAttempt = new Map<string, number>();
  let inFlight = 0;
  return (hold) => {
    const what = {
      registry: hold.registry,
      package: hold.package,
      version: hold.version,
    };
    const key = hold.attemptId ?? "";
    const reported = perAttempt.get(key) ?? 0;
    if (reported >= PACKAGE_HOLDS_PER_ATTEMPT || inFlight >= maxInFlight) {
      options.logger.warn("Package hold report dropped", {
        ...what,
        reason:
          inFlight >= maxInFlight ? "too many in flight" : "attempt over limit",
      });
      return;
    }
    if (perAttempt.size >= MAX_ATTEMPTS_COUNTED) perAttempt.clear();
    perAttempt.set(key, reported + 1);
    inFlight += 1;
    void fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${options.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        token: hold.token,
        registry: hold.registry,
        package: hold.package,
        version: hold.version,
        published_at: hold.publishedAt,
        min_release_age_days: hold.minReleaseAgeDays,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then(async (response) => {
        await response.body?.cancel();
        if (!response.ok) {
          options.logger.warn("Package hold report refused", {
            ...what,
            status: response.status,
          });
        }
      })
      .catch((error: unknown) => {
        options.logger.warn("Package hold report failed", {
          ...what,
          error: messageOf(error),
        });
      })
      .finally(() => {
        inFlight -= 1;
      });
  };
}
