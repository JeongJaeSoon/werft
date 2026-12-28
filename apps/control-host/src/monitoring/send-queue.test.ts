import { expect, test } from "bun:test";
import type { Delivery } from "./delivery.ts";
import { createSendQueue, type SendQueueOptions } from "./send-queue.ts";

const ok: Delivery = { ok: true };
const failure = (again: boolean, retryAfterMs: number | null = null) =>
  ({
    ok: false,
    failure: { reason: "receiver_error", status: 503 },
    again,
    untaken: true,
    retryAfterMs,
  }) satisfies Delivery;

function queueOf(options: Partial<SendQueueOptions<string>> = {}) {
  const sent: string[][] = [];
  const waits: number[] = [];
  const { send = async () => ok, ...rest } = options;
  const queue = createSendQueue<string>({
    sizeOf: (item) => item.length,
    send: (batch) => {
      sent.push([...batch]);
      return send(batch);
    },
    wait: async (ms) => {
      waits.push(ms);
      await Bun.sleep(0);
    },
    ...rest,
  });
  /** Until this many batches were handed to the receiver. */
  const sends = async (count: number) => {
    while (sent.length < count) await Bun.sleep(0);
  };
  /** Until something was dropped: how many. */
  const dropped = async () => {
    for (;;) {
      const count = queue.takeDropped();
      if (count > 0) return count;
      await Bun.sleep(0);
    }
  };
  return { queue, sent, waits, sends, dropped };
}

test("what comes together goes out together", async () => {
  const { queue, sent, sends } = queueOf();
  queue.push("a");
  queue.push("b");
  await sends(1);
  queue.push("c");
  await sends(2);
  expect(sent).toEqual([["a", "b"], ["c"]]);
});

test("a batch stops at its size and its count", async () => {
  const { queue, sent, sends } = queueOf({ batchBytes: 4, batchItems: 3 });
  for (const item of ["aaa", "bb", "c", "d", "e"]) queue.push(item);
  await sends(3);
  expect(sent).toEqual([["aaa"], ["bb", "c", "d"], ["e"]]);
});

test("a receiver that never answers holds up no push, and the oldest are dropped once the memory is full", async () => {
  const { queue, sends } = queueOf({
    maxBytes: 10,
    batchBytes: 2,
    send: () => new Promise(() => {}),
  });
  queue.push("in");
  await sends(1);
  for (let at = 0; at < 1000; at += 1) queue.push("xx");
  expect(queue.takeDropped()).toBe(995);
  expect(queue.takeDropped()).toBe(0);
  // It ends, though the receiver never does.
  await queue.close(20);
});

test("only what may be sent again is, three times at most and as late as the receiver asks", async () => {
  const again = queueOf({ send: async () => failure(true, 1234) });
  again.queue.push("a");
  expect(await again.dropped()).toBe(1);
  expect(again.sent).toEqual([["a"], ["a"], ["a"]]);
  expect(again.waits.slice(1)).toEqual([1234, 1234]);

  const once = queueOf({ send: async () => failure(false) });
  once.queue.push("a");
  expect(await once.dropped()).toBe(1);
  expect(once.sent).toHaveLength(1);
});

test("what was held for a connection that ended is not tried again", async () => {
  let release = (_: Delivery) => {};
  const { queue, sent, sends } = queueOf({
    send: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  queue.push("a");
  await sends(1);
  queue.push("b");
  queue.clear();
  release(failure(true));
  queue.push("c");
  await sends(2);
  expect(sent).toEqual([["a"], ["c"]]);
});

test("closing sends what is held, once, and takes no more", async () => {
  const { queue, sent } = queueOf();
  queue.push("a");
  await queue.close(1000);
  queue.push("b");
  expect(sent).toEqual([["a"]]);
});
