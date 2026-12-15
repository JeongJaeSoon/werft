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
  max: values.length ? Number(Math.max(...values).toFixed(1)) : null,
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
