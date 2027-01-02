import { AsyncLocalStorage } from "node:async_hooks";

// A deadline that the pool enforces on everything done inside it, whoever
// does it: the auth key lookup, a drizzle transaction, a service several
// calls deep. Carried by async context so nothing between the HTTP layer and
// pg has to thread a signal through.
export class RequestDeadline {
  private live = true;
  private expired = false;
  private readonly held = new Set<() => void>();
  private readonly passed = new AbortController();

  // Aborted once the deadline passes, for what the handler has sent outside.
  readonly signal = this.passed.signal;

  // `at` is a performance.now() instant.
  constructor(readonly at: number) {}

  get active(): boolean {
    return this.live;
  }

  remainingMs(): number {
    const remaining = this.at - performance.now();
    // The expiry timer runs on the event loop's clock, not performance.now(),
    // and can fire a millisecond before `at`; once it has, nothing is left.
    return this.expired ? Math.min(0, remaining) : remaining;
  }

  // Registers a checked-out client's eviction; the returned function
  // unregisters it when the client goes back to the pool.
  hold(evict: () => void): () => void {
    this.held.add(evict);
    return () => this.held.delete(evict);
  }

  // The request answered without its handler: every client the handler still
  // holds is evicted now, even one idle between two statements of an open
  // transaction whose next statement may never come. The deadline stays in
  // force, so the abandoned handler's next statement fails at once.
  expire(): void {
    this.expired = true;
    for (const evict of [...this.held]) {
      evict();
    }
    this.held.clear();
    this.passed.abort();
  }

  // The request answered in time: work that outlives the handler on purpose
  // (an SSE stream's reads) is no longer bounded by it.
  finish(): void {
    this.live = false;
  }
}

const current = new AsyncLocalStorage<RequestDeadline>();

export class RequestDeadlineExceededError extends Error {
  constructor() {
    super("Request deadline exceeded");
    this.name = "RequestDeadlineExceededError";
  }
}

export function runWithDeadline<T>(deadline: RequestDeadline, fn: () => T): T {
  return current.run(deadline, fn);
}

export function currentDeadline(): RequestDeadline | undefined {
  const deadline = current.getStore();
  return deadline?.active ? deadline : undefined;
}

// The order a full pool lets its line in: work that ends what is already
// running and gives its place back, then what a person is waiting on, then
// the rest. Within one rank, in order of arrival.
export const LINE_RANKS = ["finishing", "person", "other"] as const;
export type LineRank = (typeof LINE_RANKS)[number];

const lineRank = new AsyncLocalStorage<LineRank>();

export function runWithLineRank<T>(rank: LineRank, fn: () => T): T {
  return lineRank.run(rank, fn);
}

export function currentLineRank(): LineRank {
  return lineRank.getStore() ?? "other";
}

// Aborted when the client of the request hangs up before its answer: a
// worker past its own request timeout, a /v1 caller gone. Carried apart from
// the deadline because the worker's routes have none.
const hangUps = new AsyncLocalStorage<AbortSignal | undefined>();

export function runWithRequestSignal<T>(
  signal: AbortSignal | undefined,
  fn: () => T,
): T {
  return hangUps.run(signal, fn);
}

export function currentRequestSignal(): AbortSignal | undefined {
  return hangUps.getStore();
}
