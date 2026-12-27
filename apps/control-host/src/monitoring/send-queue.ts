import type { Delivery } from "./delivery.ts";

/** Tries of one batch, the first included. */
const TRIES = 3;
const FIRST_WAIT_MS = 5_000;

export type SendQueueOptions<T> = {
  /** A rough size in bytes: what the bounds below count. */
  sizeOf: (item: T) => number;
  send: (batch: readonly T[]) => Promise<Delivery>;
  /** The most held in memory: past it the oldest are dropped. */
  maxBytes?: number;
  batchBytes?: number;
  batchItems?: number;
  /** How long an item waits for others to go out with. */
  everyMs?: number;
  /** Ends early when `stop` fires. */
  wait?: (ms: number, stop: AbortSignal) => Promise<void>;
};

export type SendQueue<T> = {
  /** Never waits and never throws. */
  push(item: T): void;
  /** Forgets what is held, as it has nowhere to go. */
  clear(): void;
  /** Items dropped since the last ask. */
  takeDropped(): number;
  /** Sends what is held once, for `withinMs` at most, and takes no more. */
  close(withinMs: number): Promise<void>;
};

const waitUnless = (ms: number, stop: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (stop.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      stop.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref();
    stop.addEventListener("abort", done);
  });

/**
 * What one signal's data waits in to be sent: memory of a fixed size, one
 * request at a time. The work the data is about never waits for it: a
 * receiver that is slow or gone fills the memory, and then the oldest go.
 */
export function createSendQueue<T>(options: SendQueueOptions<T>): SendQueue<T> {
  const {
    sizeOf,
    send,
    maxBytes = 8 * 1024 * 1024,
    batchBytes = 1024 * 1024,
    batchItems = 1000,
    everyMs = 5_000,
    wait = waitUnless,
  } = options;
  let held: { item: T; bytes: number }[] = [];
  let heldBytes = 0;
  let dropped = 0;
  let closed = false;
  let running: Promise<void> | undefined;
  /** Fired by a `clear`: a batch taken before one is not tried again. */
  let clearing = new AbortController();
  const stop = new AbortController();
  let full = new AbortController();

  const isFull = () => heldBytes >= batchBytes || held.length >= batchItems;

  const takeBatch = (): T[] => {
    const batch: T[] = [];
    let bytes = 0;
    while (batch.length < batchItems) {
      const next = held[batch.length];
      if (!next || (batch.length > 0 && bytes + next.bytes > batchBytes)) break;
      batch.push(next.item);
      bytes += next.bytes;
    }
    held = held.slice(batch.length);
    heldBytes -= bytes;
    return batch;
  };

  const deliver = async (batch: readonly T[]): Promise<void> => {
    const { signal: cleared } = clearing;
    for (let tried = 1; ; tried += 1) {
      const delivery = await send(batch).catch(
        (): Delivery => ({
          ok: false,
          failure: { reason: "unreachable", status: null },
          again: true,
          untaken: false,
          retryAfterMs: null,
        }),
      );
      if (cleared.aborted || delivery.ok) return;
      if (!delivery.again || tried === TRIES || stop.signal.aborted) {
        dropped += batch.length;
        return;
      }
      await wait(
        delivery.retryAfterMs ?? FIRST_WAIT_MS * 2 ** (tried - 1),
        AbortSignal.any([cleared, stop.signal]),
      );
      if (cleared.aborted) return;
    }
  };

  const run = async () => {
    while (held.length > 0) {
      if (!isFull() && !stop.signal.aborted) {
        full = new AbortController();
        await wait(everyMs, AbortSignal.any([full.signal, stop.signal]));
      }
      const batch = takeBatch();
      if (batch.length > 0) await deliver(batch);
    }
  };

  const start = () => {
    running ??= run().finally(() => {
      running = undefined;
      if (held.length > 0) start();
    });
  };

  return {
    push(item) {
      if (closed) return;
      const bytes = sizeOf(item);
      if (bytes > batchBytes) {
        dropped += 1;
        return;
      }
      held.push({ item, bytes });
      heldBytes += bytes;
      while (heldBytes > maxBytes) {
        heldBytes -= held.shift()?.bytes ?? 0;
        dropped += 1;
      }
      if (isFull()) full.abort();
      start();
    },
    clear() {
      clearing.abort();
      clearing = new AbortController();
      held = [];
      heldBytes = 0;
    },
    takeDropped() {
      const count = dropped;
      dropped = 0;
      return count;
    },
    async close(withinMs) {
      closed = true;
      stop.abort();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        running,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, withinMs);
        }),
      ]);
      clearTimeout(timer);
      // Still waiting on the receiver: what is left has nowhere to go.
      held = [];
      heldBytes = 0;
    },
  };
}
