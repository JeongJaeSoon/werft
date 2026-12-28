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

const settled = () => Bun.sleep(5);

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
  return { queue, sent, waits };
}

test("what comes together goes out together", async () => {
  const { queue, sent } = queueOf();
  queue.push("a");
  queue.push("b");
  await settled();
  expect(sent).toEqual([["a", "b"]]);
});

test("a batch stops at its size and its count", async () => {
  const { queue, sent } = queueOf({ batchBytes: 4, batchItems: 3 });
  for (const item of ["aaa", "bb", "c", "d", "e"]) queue.push(item);
  await settled();
  expect(sent).toEqual([["aaa"], ["bb", "c", "d"], ["e"]]);
});

test("a receiver that never answers holds up no push, and the oldest are dropped once the memory is full", async () => {
  const { queue } = queueOf({
    maxBytes: 10,
    batchBytes: 2,
    send: () => new Promise(() => {}),
  });
  queue.push("first");
  for (let at = 0; at < 1000; at += 1) queue.push("xx");
  await settled();
  expect(queue.takeDropped()).toBeGreaterThan(900);
  expect(queue.takeDropped()).toBe(0);
  const began = performance.now();
  await queue.close(20);
  expect(performance.now() - began).toBeLessThan(1000);
});

test("only what may be sent again is, three times at most and as late as the receiver asks", async () => {
  const again = queueOf({ send: async () => failure(true, 1234) });
  again.queue.push("a");
  await settled();
  expect(again.sent).toEqual([["a"], ["a"], ["a"]]);
  expect(again.waits.slice(1)).toEqual([1234, 1234]);
  expect(again.queue.takeDropped()).toBe(1);

  const once = queueOf({ send: async () => failure(false) });
  once.queue.push("a");
  await settled();
  expect(once.sent).toHaveLength(1);
  expect(once.queue.takeDropped()).toBe(1);
});

test("what was held for a connection that ended is not tried again", async () => {
  let release = (_: Delivery) => {};
  const { queue, sent } = queueOf({
    send: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  queue.push("a");
  await settled();
  queue.push("b");
  queue.clear();
  release(failure(true));
  await settled();
  expect(sent).toEqual([["a"]]);
});

test("closing sends what is held, once, and takes no more", async () => {
  const { queue, sent } = queueOf();
  queue.push("a");
  await queue.close(1000);
  queue.push("b");
  expect(sent).toEqual([["a"]]);
});
