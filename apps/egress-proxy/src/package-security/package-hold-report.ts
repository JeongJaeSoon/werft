import type { ProxyLogger } from "../logger.ts";
import { createReportLine } from "../report-line.ts";

/** What the packages route refused to give a session, and why. */
export type PackageHold = {
  /** The packages token the refused request carried. */
  token: string;
  attemptId: string | null;
  registry: string;
  package: string;
  /** `*` when the package itself was refused, every version of it. */
  version: string;
} & (
  | {
      /** Null when the registry does not say. */
      publishedAt: string | null;
      minReleaseAgeDays: number;
    }
  | { advisoryId: string }
);

export const PACKAGE_HOLDS_PATH = "/package-holds";

const DEFAULT_TIMEOUT_MS = 5_000;
/**
 * The most holds one attempt reports. The token is the session's to use, so
 * a tool that walks a package's versions stops adding receipts here.
 */
export const PACKAGE_HOLDS_PER_ATTEMPT = 50;
const MAX_ATTEMPTS_COUNTED = 10_000;

/**
 * Sends each hold to the authorizer, which keeps it as the session's
 * receipt, through a report line, so a burst or an absent authorizer delays
 * a receipt rather than losing it, unless the attempt's packages token has
 * ended by the time it goes: the authorizer then takes it and keeps nothing.
 * The refusal is answered before and whatever happens here.
 */
export function createPackageHoldReporter(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  timeoutMs?: number;
  sentAtOnce?: number;
}): ((hold: PackageHold) => void) & { stop(): void } {
  const url = new URL(PACKAGE_HOLDS_PATH, options.authorizerUrl);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const perAttempt = new Map<string, number>();
  const line = createReportLine<PackageHold>({
    kind: "package hold",
    logger: options.logger,
    sentAtOnce: options.sentAtOnce,
    fieldsOf: (hold) => ({
      registry: hold.registry,
      package: hold.package,
      version: hold.version,
    }),
    send: (hold) =>
      fetch(url, {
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
          ...("advisoryId" in hold
            ? { reason: "known_malware", advisory_id: hold.advisoryId }
            : {
                published_at: hold.publishedAt,
                min_release_age_days: hold.minReleaseAgeDays,
              }),
        }),
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      }),
  });
  const report = (hold: PackageHold): void => {
    const key = hold.attemptId ?? "";
    const reported = perAttempt.get(key) ?? 0;
    if (reported >= PACKAGE_HOLDS_PER_ATTEMPT) {
      options.logger.warn("Package hold report dropped", {
        registry: hold.registry,
        package: hold.package,
        version: hold.version,
        reason: "attempt over limit",
      });
      return;
    }
    if (perAttempt.size >= MAX_ATTEMPTS_COUNTED) perAttempt.clear();
    perAttempt.set(key, reported + 1);
    line(hold);
  };
  return Object.assign(report, { stop: line.stop });
}
