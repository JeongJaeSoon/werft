import { messageOf } from "@werft-ai/runtime-core";

// Bundles cooling down at once. A full table forgets the oldest entry, which
// only lets that bundle be verified again early.
export const MAX_COOLING_BUNDLES = 1024;

/**
 * Bundles whose verification threw, and the error each one threw, until
 * `cooldownMs` has passed. Every entry lives the same time, so insertion
 * order is expiry order and the oldest is the first to drop.
 */
function createCooldown(cooldownMs: number, clock: () => number) {
  if (!Number.isFinite(cooldownMs) || cooldownMs < 0) {
    throw new Error(`Bundle retry cooldown must be at least 0: ${cooldownMs}`);
  }
  const entries = new Map<string, { error: Error; until: number }>();
  return {
    pending(id: string): Error | undefined {
      const entry = entries.get(id);
      if (entry === undefined) return undefined;
      if (clock() < entry.until) return entry.error;
      entries.delete(id);
      return undefined;
    },
    start(id: string, key: string, cause: unknown) {
      if (cooldownMs === 0) return;
      const until = clock() + cooldownMs;
      const reason = messageOf(cause);
      entries.delete(id);
      entries.set(id, {
        error: new Error(
          `workspace bundle ${key} is not verified again before ${new Date(until).toISOString()}; its last verification failed: ${reason}`,
          { cause },
        ),
        until,
      });
      for (const oldest of entries.keys()) {
        if (entries.size <= MAX_COOLING_BUNDLES) break;
        entries.delete(oldest);
      }
    },
  };
}

export type GateTurn = {
  /** Behind every waiter without it, however long they have waited. */
  readonly later?: boolean;
  /** Leaves the line when aborted, rejecting with its reason; a task that started runs on. */
  readonly signal?: AbortSignal;
};

/**
 * Runs at most `limit` tasks at once, handing a finishing task's slot
 * straight to the next in line so a burst cannot briefly exceed the limit.
 * Waiters run in arrival order, those marked `later` after all the others.
 */
function createGate(limit: number) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error(`Concurrency limit must be a positive integer: ${limit}`);
  }
  let active = 0;
  const first: Array<() => void> = [];
  const later: Array<() => void> = [];
  return async function run<T>(
    task: () => Promise<T>,
    turn: GateTurn = {},
  ): Promise<T> {
    if (active >= limit) {
      const { signal } = turn;
      signal?.throwIfAborted();
      const line = turn.later ? later : first;
      await new Promise<void>((resolve, reject) => {
        const leave = () => {
          line.splice(line.indexOf(wake), 1);
          reject(signal?.reason);
        };
        const wake = () => {
          signal?.removeEventListener("abort", leave);
          resolve();
        };
        line.push(wake);
        signal?.addEventListener("abort", leave, { once: true });
      });
    } else {
      active += 1;
    }
    try {
      return await task();
    } finally {
      const next = first.shift() ?? later.shift();
      // Hand the slot over rather than release it, so nobody slips between.
      if (next === undefined) active -= 1;
      else next();
    }
  };
}

export { createCooldown, createGate };
