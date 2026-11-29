import { randomUUID } from "node:crypto";
import { networkInterfaces } from "node:os";
import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";

/** Every address this host answers on: the listeners bind them all. */
export function interfaceAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap((entries) =>
    (entries ?? []).map((entry) => entry.address),
  );
}

/** How often the interfaces are read: a network joined is told about this soon. */
const WATCH_MS = 1_000;
/** A report is sent again this often, changed or not, so the API keeps reading it. */
const REPEAT_MS = 30_000;
/** The wait after a report that failed. */
const RETRY_MS = 5_000;
const TIMEOUT_MS = 5_000;

/**
 * Tells the authorizer every interface address of this proxy: at once,
 * again whenever they change (the scheduler attaches it to a network per
 * worker, an operator to one of their own), and every 30 seconds. The API
 * holds them all off an upstream registered as on the internal network,
 * where this proxy's name answers with one of them alone. A report that
 * fails is told once and tried again: an API from before reports answers
 * 404, and one that reads them opens nothing private until one lands.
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
  now?: () => number;
}): { stop: () => void } {
  const url = new URL("/component-addresses", options.authorizerUrl);
  const instance = randomUUID();
  const interfaces = options.interfaces ?? interfaceAddresses;
  const now = options.now ?? (() => performance.now());
  // What the last report that landed said, and when the next is due.
  let sent: string | null = null;
  let due = Number.NEGATIVE_INFINITY;
  let sending = false;
  let failing = false;

  async function look(): Promise<void> {
    if (sending) return;
    const addresses = [...new Set(interfaces())].sort();
    const spelled = addresses.join(",");
    // After a failure nothing is sent until the pause is over, changed or
    // not; otherwise a change is sent at once.
    if (now() < due && (failing || spelled === sent)) return;
    sending = true;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${options.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ instance, addresses }),
        redirect: "error",
        signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error(`status ${response.status}`);
      if (failing) options.logger.info("Own addresses reported", {});
      sent = spelled;
      failing = false;
      due = now() + (options.repeatMs ?? REPEAT_MS);
    } catch (error) {
      if (!failing) {
        options.logger.warn(
          "Own addresses not reported; the API registers and grants nothing private while it cannot tell them",
          { error: messageOf(error) },
        );
      }
      failing = true;
      due = now() + (options.retryMs ?? RETRY_MS);
    } finally {
      sending = false;
    }
  }

  void look();
  const timer = setInterval(() => void look(), options.watchMs ?? WATCH_MS);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
