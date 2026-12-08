import { describe, expect, spyOn, test } from "bun:test";
import { createAdmission, DEFAULT_ADMISSION_WAIT_MS } from "./admission.ts";

test("an exchange past the credential routes' counts waits twenty seconds by default, the undecided hold's span", () => {
  expect(DEFAULT_ADMISSION_WAIT_MS).toBe(20_000);
});

describe("a line with no wait set", () => {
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

  test("a line with a wait set still refuses once the wait is over", async () => {
    const line = createAdmission({ total: 1, perClient: 1, waitMs: 30 });
    await line.admit("a", never());
    expect(await line.admit("a", never())).toBeNull();
  });

  test("as many wait as may be open, per client and in all, and one more is refused at once", async () => {
    const line = createAdmission({ total: 2, perClient: 1 });
    await line.admit("a", never());
    await line.admit("b", never());
    const waiters = [line.admit("a", never()), line.admit("b", never())];
    expect(line.waiting()).toBe(2);
    // Past its client's waiting, and past the waiting in all.
    expect(await line.admit("a", never())).toBeNull();
    expect(await line.admit("c", never())).toBeNull();
    expect(line.waiting()).toBe(2);
    expect(await stateOf(Promise.race(waiters))).toBe("waiting");
  });

  test("a waiter that goes gives its place back at once, and the next may wait in it", async () => {
    const line = createAdmission({ total: 1, perClient: 1 });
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
});
