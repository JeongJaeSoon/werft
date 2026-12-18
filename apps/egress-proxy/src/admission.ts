/**
 * Slots for work arriving from many clients: so many at once in all, and so
 * many from one client. Work past either waits rather than being refused,
 * each client's in arrival order and the clients in turn: a client served
 * goes to the back, and one held back by its own count is passed over, so
 * one worker's backlog never stands ahead of another's.
 *
 * However many of one client's wait, the line takes them. Only the waiting
 * in all is bounded, by `waitRoom`, which other lines may share: a waiting
 * connection holds a file descriptor, and that bound is what protects the
 * process's descriptors. It is the only work turned away, and it is turned
 * away whoever sent it.
 */
export type Admission = {
  /**
   * A slot's release, now or once one frees; null when `waitRoom` already
   * wait, or once `gone` aborts. The release may be called more than once.
   */
  admit(client: string, gone: AbortSignal): Promise<(() => void) | null>;
  /** Whether `client` holds all the slots one client may. */
  full(client: string): boolean;
  /** Whether every slot in all is taken. */
  taken(): boolean;
  /** How many stand waiting, in all. */
  waiting(): number;
  /**
   * More of the bytes for a slot already held, now or once they free, ahead
   * of connections waiting for a slot: its release, or null when `waitRoom`
   * already wait or once `gone` aborts. Where bytes are not counted it is
   * given at once.
   */
  more(bytes: number, gone: AbortSignal): Promise<(() => void) | null>;
};

/**
 * How many may wait, counted across every line given the same room: a
 * waiting connection holds one of the process's file descriptors, whichever
 * line it stands in.
 */
export type WaitRoom = { readonly size: number; waiting: number };

export function createWaitRoom(size: number): WaitRoom {
  return { size, waiting: 0 };
}

type Waiter = { client: string; settle: (release: () => void) => void };

export function createAdmission(options: {
  total: number;
  perClient: number;
  /**
   * How many may wait in all, or a room shared with other lines; as many as
   * may be open when unset.
   */
  waitRoom?: number | WaitRoom;
  /**
   * Memory the open slots may hold together, and what each takes when it is
   * given: a slot is free only while both the count and these bytes have
   * room. Bytes are not counted when unset or without a room.
   */
  bytes?: { room: number | undefined; each: number };
}): Admission {
  const { total, perClient: perClientMax } = options;
  const room =
    typeof options.waitRoom === "object"
      ? options.waitRoom
      : createWaitRoom(options.waitRoom ?? total);
  const byteRoom = options.bytes?.room ?? Number.POSITIVE_INFINITY;
  const each = options.bytes?.each ?? 0;
  let open = 0;
  let held = 0;
  const perClient = new Map<string, number>();
  const waiting = new Map<string, Waiter[]>();
  let waitingCount = 0;
  const full = (client: string) => (perClient.get(client) ?? 0) >= perClientMax;
  /** Slots held that wait for more bytes, in arrival order. */
  const wanting: { bytes: number; settle: (release: () => void) => void }[] =
    [];
  // A slot given while one already held waits for bytes would take them.
  const free = () =>
    wanting.length === 0 && open < total && held + each <= byteRoom;

  function take(client: string): () => void {
    open += 1;
    held += each;
    perClient.set(client, (perClient.get(client) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      open -= 1;
      held -= each;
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
    room.waiting -= 1;
    if (queue.length === 0) waiting.delete(waiter.client);
  }

  function takeMore(bytes: number): () => void {
    held += bytes;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      held -= bytes;
      serveWaiting();
    };
  }

  function serveWaiting(): void {
    for (let next = wanting[0]; next !== undefined; next = wanting[0]) {
      if (held + next.bytes > byteRoom) break;
      wanting.shift();
      room.waiting -= 1;
      next.settle(takeMore(next.bytes));
    }
    while (free()) {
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
    taken: () => !free(),
    waiting: () => waitingCount,
    more(bytes, gone) {
      if (wanting.length === 0 && held + bytes <= byteRoom) {
        return Promise.resolve(takeMore(bytes));
      }
      if (gone.aborted || room.waiting >= room.size) {
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        const hungUp = () => {
          const at = wanting.indexOf(want);
          if (at < 0) return;
          wanting.splice(at, 1);
          room.waiting -= 1;
          resolve(null);
          serveWaiting();
        };
        const want = {
          bytes,
          settle: (release: () => void) => {
            gone.removeEventListener("abort", hungUp);
            resolve(release);
          },
        };
        gone.addEventListener("abort", hungUp, { once: true });
        wanting.push(want);
        room.waiting += 1;
      });
    },
    admit(client, gone) {
      if (free() && !full(client)) return Promise.resolve(take(client));
      if (gone.aborted || room.waiting >= room.size) {
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        const stop = (release: (() => void) | null) => {
          gone.removeEventListener("abort", hungUp);
          leave(waiter);
          resolve(release);
        };
        const waiter: Waiter = { client, settle: stop };
        const hungUp = () => stop(null);
        gone.addEventListener("abort", hungUp, { once: true });
        const queue = waiting.get(client) ?? [];
        queue.push(waiter);
        waiting.set(client, queue);
        waitingCount += 1;
        room.waiting += 1;
      });
    },
  };
}
