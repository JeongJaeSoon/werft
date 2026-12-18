import { describe, expect, spyOn, test } from "bun:test";
import { createAdmission, createWaitRoom } from "./admission.ts";
import { TUNNEL_BYTES } from "./open-files.ts";

describe("admission", () => {
  const never = () => new AbortController().signal;
  /** What `pending` has settled to after a turn of the loop, or "waiting". */
  const stateOf = async (pending: Promise<unknown>): Promise<unknown> => {
    const waiting = Symbol("waiting");
    const seen = await Promise.race([
      pending,
      Bun.sleep(20).then(() => waiting),
    ]);
    return seen === waiting ? "waiting" : seen;
  };

  test("work past the count arms no timer and stands until a slot frees", async () => {
    const line = createAdmission({ total: 1, perClient: 1 });
    const release = await line.admit("a", never());
    const timers = spyOn(globalThis, "setTimeout");
    let armed: number;
    let waiter: Promise<(() => void) | null>;
    try {
      waiter = line.admit("a", never());
      armed = timers.mock.calls.length;
    } finally {
      timers.mockRestore();
    }
    expect(armed).toBe(0);
    expect(await stateOf(waiter)).toBe("waiting");
    expect(line.waiting()).toBe(1);
    release?.();
    expect(typeof (await waiter)).toBe("function");
    expect(line.waiting()).toBe(0);
  });

  test("one client's waiting past its own count is not refused, and is served in arrival order", async () => {
    const line = createAdmission({
      total: Number.POSITIVE_INFINITY,
      perClient: 1,
      waitRoom: Number.POSITIVE_INFINITY,
    });
    const first = await line.admit("a", never());
    const served: number[] = [];
    const waiters = [1, 2, 3].map((n) =>
      line.admit("a", never()).then((release) => {
        served.push(n);
        return release;
      }),
    );
    expect(line.waiting()).toBe(3);
    expect(await stateOf(Promise.race(waiters))).toBe("waiting");
    first?.();
    (await waiters[0])?.();
    (await waiters[1])?.();
    expect(typeof (await waiters[2])).toBe("function");
    expect(served).toEqual([1, 2, 3]);
  });

  test("a client holding its count with 64 waiting does not hold back another client", async () => {
    const line = createAdmission({ total: 40, perClient: 32, waitRoom: 100 });
    const held = await Promise.all(
      Array.from({ length: 32 }, () => line.admit("a", never())),
    );
    const backlog = Array.from({ length: 64 }, () => line.admit("a", never()));
    // Past the old refusal: as many again as may be open, and more.
    expect(line.waiting()).toBe(64);
    expect(typeof (await line.admit("b", never()))).toBe("function");
    // Every slot taken: the next of b waits behind a's 64 in arrival, yet
    // takes the second slot to free, the clients taking turns.
    for (let n = 0; n < 7; n++) await line.admit("b", never());
    expect(line.taken()).toBe(true);
    const b = line.admit("b", never());
    held[0]?.();
    expect(typeof (await backlog[0])).toBe("function");
    expect(await stateOf(b)).toBe("waiting");
    held[1]?.();
    expect(typeof (await b)).toBe("function");
    expect(await stateOf(Promise.race(backlog.slice(1)))).toBe("waiting");
  });

  test("the waiting in all stops at the wait room, whichever client comes", async () => {
    const line = createAdmission({ total: 1, perClient: 1, waitRoom: 2 });
    const release = await line.admit("a", never());
    const waiters = [line.admit("a", never()), line.admit("b", never())];
    expect(line.waiting()).toBe(2);
    expect(await line.admit("a", never())).toBeNull();
    expect(await line.admit("c", never())).toBeNull();
    expect(line.waiting()).toBe(2);
    release?.();
    expect(typeof (await waiters[0])).toBe("function");
    // One left the room: one more may wait.
    expect(await stateOf(line.admit("c", never()))).toBe("waiting");
  });

  test("the wait room is as many as may be open when unset", async () => {
    const line = createAdmission({ total: 2, perClient: 2 });
    await line.admit("a", never());
    await line.admit("a", never());
    line.admit("a", never());
    line.admit("b", never());
    expect(line.waiting()).toBe(2);
    expect(await line.admit("b", never())).toBeNull();
  });

  test("with bytes counted, work waits once the next one's bytes do not fit, though the count has room, and goes in when one gives its bytes back", async () => {
    const line = createAdmission({
      total: 100,
      perClient: 100,
      bytes: { room: 2 * TUNNEL_BYTES, each: TUNNEL_BYTES },
    });
    const first = await line.admit("a", never());
    await line.admit("b", never());
    expect(line.taken()).toBe(true);
    const third = line.admit("c", never());
    expect(await stateOf(third)).toBe("waiting");
    first?.();
    // A release given twice gives its bytes back once.
    first?.();
    expect(typeof (await third)).toBe("function");
    expect(await stateOf(line.admit("d", never()))).toBe("waiting");
  });

  test("with bytes counted and two waiting, one slot given back lets in one, and the other waits for the next", async () => {
    const line = createAdmission({
      total: 100,
      perClient: 100,
      bytes: { room: 2 * TUNNEL_BYTES, each: TUNNEL_BYTES },
    });
    const a = await line.admit("a", never());
    const b = await line.admit("b", never());
    const c = line.admit("c", never());
    const d = line.admit("d", never());
    expect(line.waiting()).toBe(2);
    a?.();
    expect(typeof (await c)).toBe("function");
    expect(await stateOf(d)).toBe("waiting");
    expect(line.waiting()).toBe(1);
    b?.();
    expect(typeof (await d)).toBe("function");
    expect(line.waiting()).toBe(0);
  });

  test("a slot held takes more bytes when they fit, and waits for them, ahead of new slots, when they do not", async () => {
    const line = createAdmission({
      total: 100,
      perClient: 100,
      bytes: { room: 2 * TUNNEL_BYTES, each: TUNNEL_BYTES },
    });
    const half = TUNNEL_BYTES / 2;
    const a = await line.admit("a", never());
    const more = await line.more(half, never());
    expect(typeof more).toBe("function");
    // 1.5 tunnels held: a second slot's bytes no longer fit.
    const b = line.admit("b", never());
    expect(await stateOf(b)).toBe("waiting");
    more?.();
    expect(typeof (await b)).toBe("function");
    // Two tunnels held: more waits, and a new slot stands behind it.
    const wanted = line.more(half, never());
    expect(await stateOf(wanted)).toBe("waiting");
    expect(line.waiting()).toBe(0);
    a?.();
    expect(typeof (await wanted)).toBe("function");
    expect(await stateOf(line.admit("c", never()))).toBe("waiting");
  });

  test("more bytes are not waited for once the wait room is full or the asker is gone, and are given at once where none are counted", async () => {
    const room = createWaitRoom(1);
    const line = createAdmission({
      total: 100,
      perClient: 100,
      waitRoom: room,
      bytes: { room: TUNNEL_BYTES, each: TUNNEL_BYTES },
    });
    await line.admit("a", never());
    const gone = new AbortController();
    const first = line.more(1, gone.signal);
    expect(room.waiting).toBe(1);
    expect(await line.more(1, never())).toBeNull();
    gone.abort();
    expect(await first).toBeNull();
    expect(room.waiting).toBe(0);
    const uncounted = createAdmission({ total: 1, perClient: 1 });
    expect(typeof (await uncounted.more(1 << 30, never()))).toBe("function");
  });

  test("a waiter that goes gives its place back at once, and the next may wait in it", async () => {
    const line = createAdmission({ total: 1, perClient: 1, waitRoom: 1 });
    const release = await line.admit("a", never());
    const gone = new AbortController();
    const quitter = line.admit("a", gone.signal);
    expect(line.waiting()).toBe(1);
    gone.abort();
    expect(await quitter).toBeNull();
    expect(line.waiting()).toBe(0);
    const next = line.admit("a", never());
    expect(await stateOf(next)).toBe("waiting");
    release?.();
    expect(typeof (await next)).toBe("function");
  });

  test("lines given one room wait in it together: once it is full neither lets one more wait, and a place one frees is the other's", async () => {
    const room = createWaitRoom(2);
    const work = createAdmission({ total: 1, perClient: 1, waitRoom: room });
    const control = createAdmission({ total: 1, perClient: 1, waitRoom: room });
    const working = await work.admit("a", never());
    await control.admit("a", never());
    const waitingWork = work.admit("a", never());
    control.admit("a", never());
    expect(room.waiting).toBe(2);
    expect(await work.admit("b", never())).toBeNull();
    expect(await control.admit("b", never())).toBeNull();
    working?.();
    expect(typeof (await waitingWork)).toBe("function");
    expect(room.waiting).toBe(1);
    expect(await stateOf(control.admit("b", never()))).toBe("waiting");
  });
});
