/**
 * How long work past the counts waits for a slot before it is refused: the
 * undecided hold's span. A conversation runtime call has no retry of its
 * own, and an engine's two come within seconds; a burst is ridden out here.
 * A kept connection that goes quiet is closed at the head deadline, which
 * this outlasts: a client whose own pool holds all of its slots gets one
 * back within it.
 */
export const DEFAULT_ADMISSION_WAIT_MS = 20_000;

/**
 * Slots for work arriving from many clients: so many at once in all, and so
 * many from one client. Work past either waits rather than being refused,
 * each client's in arrival order and the clients in turn: a client served
 * goes to the back, and one held back by its own count is passed over, so
 * one worker's backlog never stands ahead of another's.
 *
 * As many may wait as may be open, in all and per client, so a client
 * opening connections in a loop is told no at once rather than holding
 * file descriptors without end.
 */
export type Admission = {
  /**
   * A slot's release, now or once one frees within the wait; null past the
   * wait, when as many already wait as the counts allow, or once `gone`
   * aborts. The release may be called more than once.
   */
  admit(client: string, gone: AbortSignal): Promise<(() => void) | null>;
  /** Whether `client` holds all the slots one client may. */
  full(client: string): boolean;
  /** Whether every slot in all is taken. */
  taken(): boolean;
};

type Waiter = { client: string; settle: (release: () => void) => void };

export function createAdmission(options: {
  total: number;
  perClient: number;
  waitMs: number;
}): Admission {
  const { total, perClient: perClientMax, waitMs } = options;
  let open = 0;
  const perClient = new Map<string, number>();
  const waiting = new Map<string, Waiter[]>();
  let waitingCount = 0;
  const full = (client: string) => (perClient.get(client) ?? 0) >= perClientMax;

  function take(client: string): () => void {
    open += 1;
    perClient.set(client, (perClient.get(client) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      open -= 1;
      const left = (perClient.get(client) ?? 1) - 1;
      if (left <= 0) perClient.delete(client);
      else perClient.set(client, left);
      serveWaiting();
    };
  }

  function leave(waiter: Waiter): void {
    const queue = waiting.get(waiter.client);
    const at = queue?.indexOf(waiter) ?? -1;
    if (queue === undefined || at < 0) return;
    queue.splice(at, 1);
    waitingCount -= 1;
    if (queue.length === 0) waiting.delete(waiter.client);
  }

  function serveWaiting(): void {
    while (open < total) {
      let next: Waiter | undefined;
      for (const [client, queue] of waiting) {
        if (full(client)) continue;
        next = queue[0];
        break;
      }
      if (next === undefined) return;
      leave(next);
      const rest = waiting.get(next.client);
      if (rest !== undefined) {
        waiting.delete(next.client);
        waiting.set(next.client, rest);
      }
      next.settle(take(next.client));
    }
  }

  return {
    full,
    taken: () => open >= total,
    admit(client, gone) {
      if (open < total && !full(client)) return Promise.resolve(take(client));
      const queue = waiting.get(client) ?? [];
      if (
        gone.aborted ||
        queue.length >= perClientMax ||
        waitingCount >= total
      ) {
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        const stop = (release: (() => void) | null) => {
          clearTimeout(timer);
          gone.removeEventListener("abort", hungUp);
          leave(waiter);
          resolve(release);
        };
        const waiter: Waiter = { client, settle: stop };
        const timer = setTimeout(() => stop(null), waitMs);
        const hungUp = () => stop(null);
        gone.addEventListener("abort", hungUp, { once: true });
        queue.push(waiter);
        waiting.set(client, queue);
        waitingCount += 1;
      });
    },
  };
}
