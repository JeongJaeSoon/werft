import type { ProxyLogger } from "../logger.ts";
import { later } from "../unawaited.ts";
import type { EarlyWay } from "./judge.ts";

export type PackageInstall = {
  token: string;
  attemptId: string | null;
  registry: string;
  package: string;
  version: string;
  /** Why it was given before it had waited. */
  early?: EarlyWay | undefined;
};

export const PACKAGE_INSTALLS_PATH = "/package-installs";

const TIMEOUT_MS = 5_000;
const GATHERED_MS = 1_000;
const RETRY_MS = 5_000;
/** How long `settled` waits; who asks asks again. */
const SETTLE_MS = 15_000;
/** The server takes no more in one report. */
export const PACKAGE_INSTALLS_PER_REPORT = 500;
const MAX_WAITING = 20_000;
const MAX_REMEMBERED = 100_000;

/**
 * Tells the server what each session got, gathered so that an install of a
 * thousand packages is a few reports. It is a record and nothing waits on it:
 * past `MAX_WAITING`, or refused by the server, it is dropped. `settled` says
 * whether none was in the last `forMs`, once all now waiting were sent.
 */
export function createPackageInstallReporter(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  gatheredMs?: number;
  retryMs?: number;
  settleMs?: number;
}): ((install: PackageInstall) => void) & {
  settled(forMs: number): Promise<boolean>;
} {
  const url = new URL(PACKAGE_INSTALLS_PATH, options.authorizerUrl);
  const { retryMs = RETRY_MS } = options;
  const told = new Set<string>();
  let waiting: PackageInstall[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let droppedAt = Number.NEGATIVE_INFINITY;

  /** Whether the server has answered for good. */
  async function send(token: string, some: PackageInstall[]): Promise<boolean> {
    try {
      const answer = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          token,
          packages: some.map((one) => ({
            registry: one.registry,
            package: one.package,
            version: one.version,
            ...(one.early === undefined ? {} : { early: one.early }),
          })),
        }),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      await answer.body?.cancel();
      if (answer.ok) return true;
      options.logger.warn("Package installs not recorded", {
        status: answer.status,
        packages: some.length,
      });
      if (answer.status >= 500) return false;
      droppedAt = performance.now();
      return true;
    } catch (error) {
      options.logger.warn("Package installs not recorded", {
        error,
        packages: some.length,
      });
      return false;
    }
  }

  async function flush(): Promise<void> {
    const first = waiting[0];
    if (first === undefined) {
      timer = null;
      return;
    }
    const some = waiting
      .filter((one) => one.token === first.token)
      .slice(0, PACKAGE_INSTALLS_PER_REPORT);
    const answered = await send(first.token, some);
    if (answered) {
      const sent = new Set(some);
      waiting = waiting.filter((one) => !sent.has(one));
    }
    flushIn(answered ? 0 : retryMs);
  }

  function flushIn(ms: number): void {
    timer = later(
      options.logger,
      "package installs",
      ms,
      () => flushIn(retryMs),
      flush,
    );
    timer.unref?.();
  }

  async function settled(forMs: number): Promise<boolean> {
    const since = performance.now() - forMs;
    const until = performance.now() + (options.settleMs ?? SETTLE_MS);
    const before = waiting;
    for (let left = new Set(waiting); before.some((one) => left.has(one)); ) {
      if (performance.now() >= until) return false;
      await Bun.sleep(50);
      left = new Set(waiting);
    }
    return droppedAt < since;
  }

  const report = (install: PackageInstall) => {
    const key = [
      install.attemptId ?? install.token,
      install.registry,
      install.package,
      install.version,
    ].join("\t");
    if (told.has(key)) return;
    if (waiting.length >= MAX_WAITING) {
      options.logger.warn("Package install not recorded", {
        registry: install.registry,
        package: install.package,
        version: install.version,
        reason: "too many waiting",
      });
      droppedAt = performance.now();
      return;
    }
    if (told.size >= MAX_REMEMBERED) told.clear();
    told.add(key);
    waiting.push(install);
    if (timer === null) flushIn(options.gatheredMs ?? GATHERED_MS);
  };
  return Object.assign(report, { settled });
}
