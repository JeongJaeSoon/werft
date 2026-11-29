import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import type { ProxyLogger } from "./logger.ts";

/** Every address this host answers on: the listeners bind them all. */
export function interfaceAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap((entries) =>
    (entries ?? []).map((entry) => entry.address),
  );
}

/**
 * How often the interfaces are read: an address taken on a network joined
 * while running is unknown to the API for this long and the report's way.
 */
const WATCH_MS = 250;
/**
 * A report is sent again this often, changed or not: the API takes a proxy
 * for running while its last report is under 45 seconds old.
 */
const REPEAT_MS = 10_000;
/** The wait after a report that failed, once one has landed. */
export const RETRY_MS = 5_000;
/**
 * The waits after the first, second and later reports in a row that did
 * not land, while none has yet. Until one lands the API holds everything
 * private closed for this proxy, and the API is often still starting (this
 * proxy may be up first): it is tried again soon, a second apart at most.
 */
export const FIRST_RETRY_MS = [250, 500, 1_000] as const;

/**
 * How long to wait after the `failures`-th report in a row that did not
 * land: the pause once one has, and a short one before. Never longer than
 * `retryMs`.
 */
export function retryWait(
  failures: number,
  landed: boolean,
  retryMs: number = RETRY_MS,
): number {
  if (landed) return retryMs;
  const index = Math.min(Math.max(failures, 1), FIRST_RETRY_MS.length) - 1;
  return Math.min(FIRST_RETRY_MS[index] ?? retryMs, retryMs);
}
const TIMEOUT_MS = 5_000;
/**
 * How long the last report, the one that says stopped, may take: with a
 * report still on its way before it, both fit in the 10 seconds a stopped
 * container is given.
 */
const STOP_TIMEOUT_MS = 2_000;

/**
 * Tells the authorizer every interface address of this proxy: at once,
 * again whenever they change (the scheduler attaches it to a network per
 * worker, an operator to one of their own), and every 10 seconds. The API
 * holds them all off an upstream registered as on the internal network,
 * where this proxy's name answers with one of them alone. A report that
 * fails is told once and tried again, at once when the addresses change:
 * soon while none has landed (the API may still be starting), after a
 * pause once one has. An API from before reports answers 404. The id it
 * reports under is made here, at random, and goes nowhere but into its
 * reports.
 *
 * `stop` ends them with one last report that says this proxy stopped: the
 * API then holds its addresses off as before and no longer takes its row
 * for whatever answers at them next. An API from before that word answers
 * 400, and the row counts as running for 45 seconds, as when nothing was
 * said.
 */
export function startAddressReports(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  interfaces?: () => readonly string[];
  watchMs?: number;
  repeatMs?: number;
  retryMs?: number;
  timeoutMs?: number;
  stopTimeoutMs?: number;
  now?: () => number;
}): { stop: () => Promise<void> } {
  const url = new URL("/component-addresses", options.authorizerUrl);
  const instance = randomUUID();
  const interfaces = options.interfaces ?? interfaceAddresses;
  const now = options.now ?? (() => performance.now());
  // What the last report tried said, landed or not, and when the next is
  // due: the same addresses wait for it, changed ones do not.
  let tried: string | null = null;
  let told: readonly string[] | null = null;
  let due = Number.NEGATIVE_INFINITY;
  let sending = false;
  // The report on its way; it never rejects.
  let under: Promise<unknown> = Promise.resolve();
  let failing = false;
  // Reports in a row that did not land.
  let failures = 0;
  // Whether the API took any report: until it has, there is no row.
  let landed = false;
  let stopped = false;
  let stopping: Promise<void> | null = null;

  const failed = (error: string): void => {
    if (!failing) {
      options.logger.warn(
        "Own addresses not reported; the API registers and grants nothing private while it cannot tell them",
        { error },
      );
    }
    failing = true;
  };
  // The name alone: an error's message may spell out what was sent, the
  // instance id among it.
  const nameOf = (error: unknown): string =>
    error instanceof Error ? error.name : "error";

  /** Why the report did not land, or null when it did. */
  async function send(
    addresses: readonly string[],
    last = false,
  ): Promise<string | null> {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          instance,
          addresses,
          ...(last ? { stopped: true } : {}),
        }),
        redirect: "error",
        signal: AbortSignal.timeout(
          last
            ? (options.stopTimeoutMs ?? STOP_TIMEOUT_MS)
            : (options.timeoutMs ?? TIMEOUT_MS),
        ),
      });
      await response.body?.cancel();
      return response.ok ? null : `status ${response.status}`;
    } catch (error) {
      return nameOf(error);
    }
  }

  async function look(): Promise<void> {
    if (sending || stopped) return;
    let addresses: string[];
    try {
      addresses = [...new Set(interfaces())].sort();
    } catch (error) {
      // Read again at the next tick; whatever they are then is sent.
      failed(nameOf(error));
      tried = null;
      return;
    }
    const spelled = addresses.join(",");
    if (spelled === tried && now() < due) return;
    sending = true;
    tried = spelled;
    told = addresses;
    const sent = send(addresses);
    under = sent;
    const why = await sent;
    if (why === null) {
      landed = true;
      if (failing) options.logger.info("Own addresses reported", {});
      failing = false;
      failures = 0;
      due = now() + (options.repeatMs ?? REPEAT_MS);
    } else {
      failed(why);
      failures += 1;
      due = now() + retryWait(failures, landed, options.retryMs);
    }
    sending = false;
    // Addresses that changed while this one was on its way go out now.
    void look();
  }

  void look();
  const timer = setInterval(() => void look(), options.watchMs ?? WATCH_MS);
  timer.unref();
  return {
    stop: () => {
      stopping ??= (async () => {
        stopped = true;
        clearInterval(timer);
        // A report on its way is let land first; one written after this
        // word leaves it standing all the same.
        await under;
        // No report landed: there is no row to mark, and the word writes
        // none. A row keeps what it holds, whatever goes with the word.
        if (!landed || told === null) return;
        const why = await send(told, true);
        if (why !== null) {
          // Unsaid or refused (an API from before the word answers 400),
          // the row counts as running for 45 seconds more.
          options.logger.warn(
            "Stop not reported; for up to 45 seconds this proxy's last report stands for whatever answers at its addresses",
            { error: why },
          );
        }
      })();
      return stopping;
    },
  };
}
