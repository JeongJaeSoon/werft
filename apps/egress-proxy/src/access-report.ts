import { createHash, randomUUID } from "node:crypto";
import type { ProxyLogger } from "./logger.ts";
import { messageOf } from "./message-of.ts";
import { unawaited } from "./unawaited.ts";

/** Where an exchange went, and whose attempt it was. */
export type AccessKey = {
  /** The request's egress trace ID; only its digest is kept. */
  token: string;
  route: "forward" | "repository" | "packages";
  /** The repository's catalog id or the registry's name; null for forward. */
  routeRef: string | null;
  host: string;
  port: number;
  network: "public" | "private";
};

/** Counts the bytes of one exchange; they are added to the next batch. */
export type AccessCounter = {
  sent(bytes: number): void;
  received(bytes: number): void;
};

export type AccessCounts = { open(key: AccessKey): AccessCounter };

/** Opens the count of one exchange of a credential route's grant. */
export type OpenCount = (
  at: Pick<AccessKey, "host" | "port" | "network">,
) => AccessCounter;

const INTERVAL_MS = 5_000;
const TIMEOUT_MS = 5_000;
/** The longest wait between two tries of a batch the API did not take. */
const LONGEST_WAIT_TICKS = 12;
// Under the API's 64 KiB body limit with room for the envelope. A tally is
// about 300 bytes, an ASCII string, so its length is its size.
const MAX_BODY_CHARS = 60_000;
// The API would answer these the same way however often it is asked.
const DROPPED = new Set([400, 404, 413]);

type Tally = {
  token_hash: string;
  route: AccessKey["route"];
  route_ref: string | null;
  host: string;
  port: number;
  network: "public" | "private";
  connections: number;
  bytes_sent: number;
  bytes_received: number;
};

/** A batch cut to fit one request, numbered and kept until the API takes it. */
type Request = {
  body: string;
  tallies: number;
  bytes: number;
  from: string;
  to: string;
};

/**
 * Counts the connections and bytes of every exchange to a destination the
 * workspace allows, a repository or a public registry, per attempt's token,
 * route and address, and sends them to the authorizer every few seconds, one request at a time. Counting touches
 * memory alone, so a slow or absent authorizer never holds an exchange.
 *
 * A request the API did not take (no connection, 5xx and the like) is sent
 * again as it was, under the same number, which the API adds once; what is
 * counted meanwhile waits for the next. One it answers 400, 404 or 413 would
 * be answered so again and is dropped. What this memory holds when the proxy
 * stops is sent once more; what the API does not take then is logged.
 */
export function startAccessReports(options: {
  authorizerUrl: string;
  token: string;
  logger: ProxyLogger;
  intervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
}): AccessCounts & { stop(): Promise<void> } {
  const url = new URL("/egress-accesses", options.authorizerUrl);
  const instance = randomUUID();
  const now = options.now ?? Date.now;
  let pending = new Map<string, Tally>();
  // When the first and the last count in `pending` were made.
  let from = "";
  let to = "";
  let sequence = 0;
  let frozen: Request[] = [];
  let sending: Promise<void> | null = null;
  let failures = 0;
  let skip = 0;
  let unknownTold = false;

  const open = (key: AccessKey): AccessCounter => {
    // The digest the API finds the attempt by; the token itself goes no further.
    const token_hash = createHash("sha256").update(key.token).digest("hex");
    const id = `${token_hash} ${key.route} ${key.routeRef} ${key.host} ${key.port} ${key.network}`;
    // Looked up at every count: a batch takes the tallies with it.
    const mine = (): Tally => {
      to = new Date(now()).toISOString();
      if (pending.size === 0) from = to;
      let one = pending.get(id);
      if (one === undefined) {
        one = {
          token_hash,
          route: key.route,
          route_ref: key.routeRef,
          host: key.host,
          port: key.port,
          network: key.network,
          connections: 0,
          bytes_sent: 0,
          bytes_received: 0,
        };
        pending.set(id, one);
      }
      return one;
    };
    mine().connections += 1;
    return {
      sent(bytes) {
        mine().bytes_sent += bytes;
      },
      received(bytes) {
        mine().bytes_received += bytes;
      },
    };
  };

  /** What was counted since the last, cut into numbered requests. */
  function freeze(): Request[] {
    const requests: Request[] = [];
    let lines: string[] = [];
    let chars = 0;
    let bytes = 0;
    const cut = () => {
      if (lines.length === 0) return;
      sequence += 1;
      requests.push({
        body: `{"instance_id":"${instance}","sequence":${sequence},"tallies":[${lines.join(",")}]}`,
        tallies: lines.length,
        bytes,
        from,
        to,
      });
      lines = [];
      chars = 0;
      bytes = 0;
    };
    for (const one of pending.values()) {
      const line = JSON.stringify(one);
      if (chars + line.length > MAX_BODY_CHARS) cut();
      lines.push(line);
      chars += line.length + 1;
      bytes += one.bytes_sent + one.bytes_received;
    }
    cut();
    pending = new Map();
    return requests;
  }

  async function drain(): Promise<void> {
    if (frozen.length === 0) frozen = freeze();
    for (const request of frozen.slice()) {
      let why: string;
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${options.token}`,
            "content-type": "application/json",
          },
          body: request.body,
          redirect: "error",
          signal: AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS),
        });
        await response.body?.cancel();
        if (response.ok || DROPPED.has(response.status)) {
          frozen.shift();
          failures = 0;
          if (!response.ok && (response.status !== 404 || !unknownTold)) {
            unknownTold ||= response.status === 404;
            options.logger.warn("Egress access counts dropped", {
              status: response.status,
              tallies: request.tallies,
              bytes: request.bytes,
              from: request.from,
              to: request.to,
            });
          }
          continue;
        }
        why = `status ${response.status}`;
      } catch (error) {
        why = messageOf(error);
      }
      if (failures === 0) {
        options.logger.warn("Egress access counts not taken; sent again", {
          error: why,
        });
      }
      failures += 1;
      skip = Math.min(2 ** failures, LONGEST_WAIT_TICKS) - 1;
      return;
    }
  }

  const timer = setInterval(() => {
    if (skip > 0) {
      skip -= 1;
      return;
    }
    unawaited(options.logger, "access counts", () => {
      sending ??= drain().finally(() => {
        sending = null;
      });
      return sending;
    });
  }, options.intervalMs ?? INTERVAL_MS);
  timer.unref();

  return {
    open,
    async stop() {
      clearInterval(timer);
      await sending;
      // What waited from before goes first; what was counted since, after it.
      await drain();
      if (frozen.length === 0) await drain();
      const left = [...frozen, ...freeze()];
      if (left.length > 0) {
        options.logger.warn("Egress access counts not sent at stop", {
          requests: left.length,
          tallies: left.reduce((sum, one) => sum + one.tallies, 0),
          bytes: left.reduce((sum, one) => sum + one.bytes, 0),
        });
      }
    },
  };
}
