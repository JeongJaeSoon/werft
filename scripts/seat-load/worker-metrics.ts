/**
 * The parts of fake-workers.ts that decide or count, apart so they can be
 * tested without a database: how a gateway answer is read (as the real
 * worker reads it), resending until it settles, and the summaries the
 * result JSON carries. A summary with no samples says 값 없음 rather than a
 * number.
 */

import { WORKER_LEASE_SAFETY_MARGIN_MS } from "@werft-ai/contracts";
import {
  isOwnershipLost,
  isRetryable,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import { retryingFetch } from "../../apps/web/src/api/retry.ts";
import {
  leaseTimeLeft,
  nextHeartbeatDelay,
  renewedLeaseDeadline,
} from "../../apps/worker/src/heartbeat.ts";

/** What a summary with no samples says in place of a number. */
export const NO_DATA = "값 없음";

export type Reply = { status: number; body: string };
export type NoData = { status: "no_data"; note: typeof NO_DATA };
export const noData: NoData = { status: "no_data", note: NO_DATA };

export const q = (values: number[], p: number) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const v =
    sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
  return v === undefined ? null : Number(v.toFixed(1));
};
export const dist = (values: number[]) => ({
  n: values.length,
  p50: q(values, 0.5),
  p95: q(values, 0.95),
  p99: q(values, 0.99),
  // Not Math.max(...values): a s2000 run's beats overflow the call stack.
  max: values.length
    ? Number(values.reduce((a, b) => Math.max(a, b)).toFixed(1))
    : null,
});

/**
 * An answer as apps/worker/src/gateway-client.ts `failure` turns it into an
 * error: the gateway's error envelope says its code and whether to retry; a
 * body that is not one (a proxy's plain-text refusal) is retried on 5xx and
 * 429. No answer at all (`null`) is retryable, as a socket that never
 * answered is there.
 */
export function replyKind(
  reply: Reply | null,
): "ok" | "lost" | "retry" | "refused" {
  if (reply === null) return "retry";
  if (reply.status >= 200 && reply.status < 300) return "ok";
  const envelope = envelopeOf(reply);
  const error =
    typeof envelope?.code === "string"
      ? new WorkerGatewayRequestError(
          reply.status,
          envelope.code as never,
          "",
          envelope.retryable === true,
        )
      : new WorkerGatewayRequestError(
          reply.status,
          null,
          "",
          reply.status >= 500 || reply.status === 429,
        );
  if (isOwnershipLost(error)) return "lost";
  return isRetryable(error) ? "retry" : "refused";
}

function envelopeOf(
  reply: Reply,
): { code?: unknown; retryable?: unknown } | undefined {
  try {
    return JSON.parse(reply.body)?.error;
  } catch {
    return undefined;
  }
}

/** A 503 the proxy gave in plain text, not the gateway's error envelope. */
export function isProxyRefusal(reply: Reply) {
  return reply.status === 503 && typeof envelopeOf(reply)?.code !== "string";
}

/**
 * Proxy 503s by the worker route they refused: the beat, the poll and the
 * finalize apart, the rest together and by route.
 */
export function proxy503ByPath(byRoute: Map<string, number>) {
  const named: Record<string, "heartbeat" | "pending_control" | "finalize"> = {
    "/heartbeat": "heartbeat",
    "/pending-control": "pending_control",
    "/finalize": "finalize",
  };
  const result = {
    heartbeat: 0,
    pending_control: 0,
    finalize: 0,
    other: { total: 0, by_route: {} as Record<string, number> },
  };
  for (const [route, n] of byRoute) {
    const key = named[route];
    if (key) result[key] += n;
    else {
      result.other.total += n;
      result.other.by_route[route] = n;
    }
  }
  return result;
}

/**
 * The key one API 503 is counted under: the route (method and path with the
 * session id folded) and the code in its error envelope, or `plain_text`
 * when the answer has none. Space-separated so child processes can carry it
 * in their status counters.
 */
export function api503Key(method: string, path: string, body: string) {
  const route = path.replace(/^(\/v1\/sessions\/)[^/]+/, "$1:id");
  const code = envelopeOf({ status: 503, body })?.code;
  return `${method} ${route} ${typeof code === "string" ? code : "plain_text"}`;
}

/** 503 counts per route, and within each route per response code. */
export function api503ByRoute(byKey: Map<string, number>) {
  const result: Record<
    string,
    { total: number; by_code: Record<string, number> }
  > = {};
  for (const [key, n] of byKey) {
    const at = key.lastIndexOf(" ");
    const route = key.slice(0, at);
    const entry = result[route] ?? { total: 0, by_code: {} };
    result[route] = entry;
    entry.total += n;
    entry.by_code[key.slice(at + 1)] = n;
  }
  return result;
}

/** The `api503 ` status counters the worker processes carry, by route. */
export function api503Totals(statuses: Map<string, number>) {
  return api503ByRoute(
    new Map(
      [...statuses.entries()]
        .filter(([key]) => key.startsWith("api503 "))
        .map(([key, n]) => [key.slice("api503 ".length), n]),
    ),
  );
}

export type Settled =
  | { kind: "ok"; reply: Reply }
  | { kind: "lost" | "refused"; reply: Reply }
  | { kind: "gave_up" };

/**
 * Sends until the answer is not a retryable failure, `intervalMs` apart, as
 * worker-host.ts `withRetry` and `claim` do; `giveUp` is checked before and
 * after each wait, so what gave up meanwhile sends nothing more.
 */
export async function sendUntilSettled(
  send: () => Promise<Reply>,
  options: {
    intervalMs: number;
    giveUp: () => boolean;
    onRetry?: () => void;
    sleep?: (ms: number) => Promise<unknown>;
  },
): Promise<Settled> {
  const sleep = options.sleep ?? Bun.sleep;
  for (;;) {
    const reply = await send().catch(() => null);
    const kind = replyKind(reply);
    if (reply !== null && kind !== "retry") return { kind, reply } as Settled;
    if (options.giveUp()) return { kind: "gave_up" };
    options.onRetry?.();
    await sleep(options.intervalMs);
    if (options.giveUp()) return { kind: "gave_up" };
  }
}

/**
 * A wait in whole milliseconds, never shorter than `ms`: a timer set for a
 * fraction can fire before the instant it was set for.
 */
export const wholeMs = (ms: number) => Math.ceil(Math.max(0, ms));

/**
 * A fake worker's beats, one at a time: the next goes out an interval after
 * the last, or half of what the lease has left when that is sooner
 * (apps/worker/src/heartbeat.ts `nextHeartbeatDelay`), and is waited for
 * until the lease would end. "gave_up" when the lease ends with no beat
 * accepted in time. The wait for the lease's end is a whole number of
 * milliseconds and its end is not asked about again: a loop that asked what
 * was left after a timer fired a fraction of a millisecond early sent beat
 * after beat without waiting, and a stopped worker's link went on sending
 * them for minutes.
 */
export async function beatWhileLeased(options: {
  intervalMs: number;
  /** What is left of the lease, less its safety margin. */
  leaseLeft: () => number;
  stopped: () => boolean;
  /** Sends one beat; settles with its answer, which may renew the lease. */
  beat: () => Promise<unknown>;
  sleep?: (ms: number) => Promise<unknown>;
}): Promise<"stopped" | "gave_up"> {
  const sleep = options.sleep ?? Bun.sleep;
  const unanswered = Symbol("unanswered");
  while (!options.stopped()) {
    const left = options.leaseLeft();
    // Under 2 ms half of what is left is no wait at all, and beats refused
    // at once would go out one after another.
    if (left < 2) return "gave_up";
    await sleep(nextHeartbeatDelay(options.intervalMs, left));
    if (options.stopped()) break;
    const answered = options.beat().then(
      () => undefined,
      () => undefined,
    );
    const first = await Promise.race([
      answered,
      sleep(wholeMs(options.leaseLeft())).then(() => unanswered),
    ]);
    if (first === unanswered && !options.stopped()) return "gave_up";
  }
  return "stopped";
}

/**
 * The worker's own lease clock (apps/worker/src/heartbeat.ts): a grant runs
 * from when its request went out, a later grant never shortens an earlier
 * one, and the lease is given up the safety margin before it ends.
 */
export class LeaseClock {
  private deadline: number;
  constructor(sentAt: number, remainingMs: number) {
    this.deadline = sentAt + remainingMs;
  }
  renew(sentAt: number, remainingMs: number) {
    this.deadline = renewedLeaseDeadline(this.deadline, {
      sentAt,
      remainingMs,
    });
  }
  left(now: number) {
    return leaseTimeLeft(this.deadline, WORKER_LEASE_SAFETY_MARGIN_MS, now);
  }
}

/**
 * Algorithm R: keeps a uniform sample of at most `size` values of however
 * many are offered, and how many were.
 */
export class Reservoir {
  seen = 0;
  readonly kept: number[] = [];
  constructor(
    private readonly size = 50_000,
    private readonly random = Math.random,
  ) {}
  add(value: number) {
    this.seen += 1;
    if (this.kept.length < this.size) this.kept.push(value);
    else {
      const i = Math.floor(this.random() * this.seen);
      if (i < this.size) this.kept[i] = value;
    }
  }
}

/** How long checkouts waited for a pool connection, in ms. */
export function waitSummary(reservoir: Reservoir) {
  if (reservoir.seen === 0) return noData;
  return {
    n: reservoir.seen,
    sampled: reservoir.kept.length,
    p50_ms: q(reservoir.kept, 0.5),
    p95_ms: q(reservoir.kept, 0.95),
    max_ms: Number(Math.max(...reservoir.kept).toFixed(1)),
  };
}

/** One 50 ms sample's lock waits: the waiting statement and its blocker. */
export type LockWait = { statement: string; blocker: string | null };

/** Waiting statements by samples, each with its three commonest blockers. */
export function lockWaitTable(
  counts: Map<string, Map<string, number>>,
  top = 8,
) {
  if (counts.size === 0) return noData;
  return [...counts.entries()]
    .map(([statement, blockers]) => ({
      statement,
      samples: [...blockers.values()].reduce((a, b) => a + b, 0),
      blocked_by: [...blockers.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([blocker, samples]) => ({ statement: blocker, samples })),
    }))
    .sort((a, b) => b.samples - a.samples)
    .slice(0, top);
}

export function countLockWaits(
  counts: Map<string, Map<string, number>>,
  waits: LockWait[],
) {
  for (const { statement, blocker } of waits) {
    const blockers = counts.get(statement) ?? new Map<string, number>();
    const key = blocker ?? NO_DATA;
    blockers.set(key, (blockers.get(key) ?? 0) + 1);
    counts.set(statement, blockers);
  }
}

/**
 * Instants within one pass, read off the store calls it makes: the
 * reconcile ends where it marks overdue terminations, the fill runs from
 * its first read of the line (a limit above 0) to the closing count (limit
 * 0). A pass stopped before a mark leaves that phase out.
 */
export type PassMarks = {
  start: number;
  scanEnd?: number;
  fillStart?: number;
  fillEnd?: number;
};
export function passPhases(marks: PassMarks) {
  return {
    scan_ms: marks.scanEnd === undefined ? null : marks.scanEnd - marks.start,
    fill_ms:
      marks.fillStart === undefined || marks.fillEnd === undefined
        ? null
        : marks.fillEnd - marks.fillStart,
  };
}
export function phaseSummary(phases: ReturnType<typeof passPhases>[]) {
  const of = (values: (number | null)[]) => {
    const kept = values.filter((v): v is number => v !== null);
    return kept.length === 0 ? noData : dist(kept);
  };
  return {
    scan_ms: of(phases.map((p) => p.scan_ms)),
    fill_ms: of(phases.map((p) => p.fill_ms)),
  };
}

/** Proxy RSS against its open worker connections, in `width`-wide bands. */
export function rssByConnections(
  samples: { connections: number; rssBytes: number }[],
  width = 250,
) {
  if (samples.length === 0) return noData;
  const bands = new Map<number, number[]>();
  for (const { connections, rssBytes } of samples) {
    const band = Math.floor(connections / width);
    bands.set(band, [...(bands.get(band) ?? []), rssBytes / 2 ** 20]);
  }
  return [...bands.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([band, mib]) => ({
      connections_from: band * width,
      connections_to: band * width + width - 1,
      samples: mib.length,
      rss_mib_p50: q(mib, 0.5),
      rss_mib_max: Number(Math.max(...mib).toFixed(1)),
    }));
}

/**
 * Whose turn a pool checkout is, by the request it serves: what finishes
 * work already running, what a person waits on, and the rest. The product
 * has no such order yet; this is the table the order is to follow, so a run
 * shows each grade's waits before and after.
 */
export type Grade = "1_finalize" | "2_person" | "3_other";
export function requestGrade(path: string): Grade {
  if (path.startsWith("/v1/")) return "2_person";
  if (
    path === "/internal/worker/finalize" ||
    path === "/internal/worker/release"
  )
    return "1_finalize";
  return "3_other";
}

export type HumanKind = "read" | "send";
const humanCounts = () => ({
  requests: 0,
  // Every 503 an attempt got, the ones the web's rule sent again included.
  received_503: 0,
  // 503s still the answer once the web's rule was done: what a screen shows.
  left_503: 0,
  // No answer at all, after the rule's own retries.
  failed: 0,
});

/**
 * A logged-in person's requests, each sent through the web console's own
 * retrying fetch, so a 503 the console would send again and one it would
 * show are counted apart. The rule is imported, not copied: when the
 * console's rule changes, the next run measures the new one.
 */
export class HumanLine {
  readonly counts = { read: humanCounts(), send: humanCounts() };
  readonly ms: Record<HumanKind, number[]> = { read: [], send: [] };
  readonly statuses = new Map<string, number>();
  readonly received503 = new Map<string, number>();
  constructor(
    private readonly fetch: (request: Request) => Promise<Response>,
    private readonly delaysMs?: readonly number[],
    private readonly now: () => number = () => performance.now(),
  ) {}

  async send(kind: HumanKind, request: Request): Promise<Response | null> {
    const counts = this.counts[kind];
    counts.requests += 1;
    const counted = async (attempt: Request) => {
      const response = await this.fetch(attempt);
      if (response.status === 503) {
        counts.received_503 += 1;
        const key = api503Key(
          attempt.method,
          new URL(attempt.url).pathname,
          await response.clone().text(),
        );
        this.received503.set(key, (this.received503.get(key) ?? 0) + 1);
      }
      return response;
    };
    const started = this.now();
    try {
      const response = await retryingFetch(counted, this.delaysMs)(request);
      this.ms[kind].push(this.now() - started);
      const key = `${kind} ${response.status}`;
      this.statuses.set(key, (this.statuses.get(key) ?? 0) + 1);
      if (response.status === 503) counts.left_503 += 1;
      return response;
    } catch {
      counts.failed += 1;
      return null;
    }
  }

  summary() {
    const of = (kind: HumanKind) => ({
      ...this.counts[kind],
      ms: this.ms[kind].length === 0 ? noData : dist(this.ms[kind]),
    });
    return {
      read: of("read"),
      send: of("send"),
      statuses: Object.fromEntries(this.statuses),
      received_503_by_route: api503ByRoute(this.received503),
    };
  }
}
