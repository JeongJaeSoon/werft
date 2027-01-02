import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import { classifyAddress } from "@werft-ai/system/ip-address";
import { addressKey } from "./host-key.ts";
import type { ProxyLogger } from "./logger.ts";
import { unawaited } from "./unawaited.ts";

/** Every address this host answers on: the listeners bind them all. */
export function interfaceAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap((entries) =>
    (entries ?? []).map((entry) => entry.address),
  );
}

/**
 * Whether `address` is this proxy's own right now. With a loopback
 * interface every loopback address is: all of 127.0.0.0/8 arrives at the
 * listeners, whichever of them the interface is given as.
 */
export const ownAddress =
  (selfAddresses: () => readonly string[]) =>
  (address: string): boolean => {
    const own = selfAddresses();
    const key = addressKey(address);
    if (own.some((mine) => addressKey(mine) === key)) return true;
    const loopback = (one: string) => classifyAddress(one) === "loopback";
    return (
      (loopback(address) || loopback(key ?? address)) && own.some(loopback)
    );
  };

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
 * not land, where the receiver may be starting: before any report has
 * landed, or after one has when the receiver is away. Until a report lands
 * again its row ages, and once it is too old the API holds everything
 * private closed for this proxy, and public endpoints wait too: it is
 * tried again soon, a second apart at most.
 */
export const FIRST_RETRY_MS = [250, 500, 1_000] as const;
/**
 * How long a run of failures is tried again soon; after it, every
 * `RETRY_MS`, so that many proxyes whose receiver stays away do not
 * keep asking it every second.
 */
export const FIRST_RETRY_FOR_MS = 60_000;
/**
 * Each soon wait is up to this share shorter or longer, at random, so that
 * proxyes started together do not ask together.
 */
export const FIRST_RETRY_JITTER = 0.25;

/**
 * How long to wait after the `failures`-th report in a row that did not
 * land, `failingMs` after the first of them: a short wait while `soon`
 * and the run is young, else the pause. Never longer than `retryMs`.
 * `random` is in [0, 1).
 */
export function retryWait(
  failures: number,
  failingMs: number,
  soon: boolean,
  retryMs: number = RETRY_MS,
  random: () => number = Math.random,
): number {
  if (!soon || failingMs >= FIRST_RETRY_FOR_MS) return retryMs;
  const index = Math.min(Math.max(failures, 1), FIRST_RETRY_MS.length) - 1;
  const base = FIRST_RETRY_MS[index] ?? retryMs;
  const spread = 1 - FIRST_RETRY_JITTER + 2 * FIRST_RETRY_JITTER * random();
  return Math.min(Math.round(base * spread), retryMs);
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
 * soon while none has landed (the API may still be starting) and, once
 * one has, while the API is away (no connection, 404, 5xx: it may be
 * restarting), else after a pause. An API from before reports answers 404. The id it
 * reports under is made here, at random, and goes nowhere but into its
 * reports and its answers to what the API asks back (`asked`).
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
  random?: () => number;
  /** Given what the API asks back, and the id it is answered under. */
  asked?: (body: unknown, instance: string) => void;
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
  // Reports in a row that did not land since the last that did, and when
  // the first of them settled.
  let failures = 0;
  let failingSince = 0;
  // Whether the API took any report: until it has, there is no row.
  let landed = false;
  let stopped = false;
  let stopping: Promise<void> | null = null;
  // Each retry is woken on time; the watch only ticks every quarter second.
  let retry: ReturnType<typeof setTimeout> | undefined;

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

  /**
   * Why the report did not land, or null when it did; `away` when the API
   * did not answer as itself (no connection, 404, 5xx).
   */
  async function send(
    addresses: readonly string[],
    last = false,
  ): Promise<{ why: string; away: boolean } | null> {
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
      if (response.status === 200) {
        options.asked?.(await response.json().catch(() => null), instance);
      } else await response.body?.cancel();
      if (response.ok) return null;
      return {
        why: `status ${response.status}`,
        away: response.status === 404 || response.status >= 500,
      };
    } catch (error) {
      return { why: nameOf(error), away: true };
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
    const missed = await sent;
    if (missed === null) {
      landed = true;
      if (failing) options.logger.info("Own addresses reported", {});
      failing = false;
      failures = 0;
      due = now() + (options.repeatMs ?? REPEAT_MS);
    } else {
      failed(missed.why);
      if (failures === 0) failingSince = now();
      failures += 1;
      due =
        now() +
        retryWait(
          failures,
          now() - failingSince,
          !landed || missed.away,
          options.retryMs,
          options.random,
        );
      clearTimeout(retry);
      // Rounded up: a timer may wake a fraction early, before it is due.
      retry = setTimeout(lookAlone, Math.ceil(due - now()) + 1);
      retry.unref();
    }
    sending = false;
    // Addresses that changed while this one was on its way go out now.
    lookAlone();
  }

  function lookAlone(): void {
    unawaited(options.logger, "own addresses", look, () => {
      // Looked at again at the next tick.
      sending = false;
      tried = null;
    });
  }

  lookAlone();
  const timer = setInterval(lookAlone, options.watchMs ?? WATCH_MS);
  timer.unref();
  return {
    stop: () => {
      stopping ??= (async () => {
        stopped = true;
        clearInterval(timer);
        clearTimeout(retry);
        // A report on its way is let land first; one written after this
        // word leaves it standing all the same.
        await under;
        // No report landed: there is no row to mark, and the word writes
        // none. A row keeps what it holds, whatever goes with the word.
        if (!landed || told === null) return;
        const why = (await send(told, true))?.why ?? null;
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
