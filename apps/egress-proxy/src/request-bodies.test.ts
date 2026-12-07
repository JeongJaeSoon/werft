import { describe, expect, test } from "bun:test";
import {
  BodyCrowdedError,
  BodyStalledError,
  BodyTooLargeError,
  bodyRoomOf,
  createHeldBodies,
  type HeldBody,
  readWhole,
  throwIfStalled,
} from "./request-bodies.ts";

const KiB = 1024;
const LARGEST = 32 * KiB * KiB;
const chunksOf = (...sizes: number[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const size of sizes) {
        controller.enqueue(new Uint8Array(size).fill(7));
      }
      controller.close();
    },
  });
const read = (body: ReadableStream<Uint8Array>, max: number, held: HeldBody) =>
  readWhole(body, new AbortController().signal, max, 1_000, held);
/** Nothing held yet, in a room of `other` bytes for the routes that are no model call. */
function emptyIn(other: number) {
  const reserve = createHeldBodies({ stored: 0, called: 0, other });
  const held = reserve(0, "mcp");
  if (held === null) throw new Error("no room");
  return { reserve, held };
}

describe("bodyRoomOf", () => {
  test("the object store and model calls have a room each; every other route shares the third", () => {
    expect(bodyRoomOf("object_store")).toBe("stored");
    expect(bodyRoomOf("provider")).toBe("called");
    for (const purpose of [
      "mcp",
      "repository",
      "packages",
      "judgment",
    ] as const) {
      expect(bodyRoomOf(purpose)).toBe("other");
    }
  });
});

describe("createHeldBodies", () => {
  test("each room is counted apart, and a release frees its bytes once", () => {
    const reserve = createHeldBodies({ stored: 10, called: 10, other: 10 });
    const tool = reserve(10, "mcp");
    expect(tool).not.toBeNull();
    expect(reserve(1, "judgment")).toBeNull();
    expect(reserve(10, "provider")).not.toBeNull();
    expect(reserve(10, "object_store")).not.toBeNull();
    tool?.release();
    tool?.release();
    expect(reserve(10, "repository")).not.toBeNull();
    expect(reserve(1, "packages")).toBeNull();
  });

  test("a growth that does not fit holds nothing more, and giving back makes room", () => {
    const reserve = createHeldBodies({ stored: 0, called: 0, other: 10 });
    const held = reserve(4, "mcp");
    expect(held?.grow(7)).toBe(false);
    expect(held?.grow(6)).toBe(true);
    expect(reserve(1, "mcp")).toBeNull();
    expect(held?.grow(-5)).toBe(true);
    expect(reserve(5, "mcp")).not.toBeNull();
  });
});

describe("readWhole", () => {
  test("a chunked body holds what came, block by block, and only the body once gathered", async () => {
    const { reserve, held } = emptyIn(1024 * KiB);

    const body = await read(chunksOf(100, 70 * KiB), LARGEST, held);

    expect(body?.byteLength).toBe(100 + 70 * KiB);
    expect(body?.every((byte) => byte === 7)).toBe(true);
    // 70 KiB + 100 bytes held, and the rest of the room free.
    expect(reserve(1024 * KiB - (70 * KiB + 100), "mcp")).not.toBeNull();
    expect(reserve(1, "mcp")).toBeNull();
  });

  test("a chunked body is crowded out once the bytes that came no longer fit", async () => {
    const { reserve, held } = emptyIn(128 * KiB);

    const reading = read(chunksOf(64 * KiB, 64 * KiB, 1), LARGEST, held);

    await expect(reading).rejects.toBeInstanceOf(BodyCrowdedError);
    held.release();
    expect(reserve(128 * KiB, "judgment")).not.toBeNull();
  });

  test("a chunked body past the route's largest is too large, whatever its room", async () => {
    const { held } = emptyIn(1024 * KiB);

    await expect(read(chunksOf(10, 10), 15, held)).rejects.toBeInstanceOf(
      BodyTooLargeError,
    );
  });
});

describe("throwIfStalled", () => {
  // Far longer than a test runs: no timer of these reads has its turn, and
  // every instant asked about is handed in.
  const IDLE = 60_000;

  /** A body fed by hand, being read with IDLE as its idle time until `stop`. */
  function fed() {
    let feed!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        feed = controller;
      },
    });
    const reading = new AbortController();
    const whole = readWhole(body, reading.signal, 16, IDLE);
    whole.catch(() => {});
    return { body, feed, stop: () => reading.abort(new Error("test over")) };
  }

  test("a body that has sent nothing is stalled from the instant its idle time is out by the clock, and not before", () => {
    const before = performance.now();
    const { body, stop } = fed();
    const after = performance.now();
    const stall = new AbortController();

    expect(() => throwIfStalled(stall, body, before + IDLE - 1)).not.toThrow();
    expect(stall.signal.aborted).toBe(false);
    // Its timer has had no turn: the clock alone says so.
    expect(() => throwIfStalled(stall, body, after + IDLE)).toThrow(
      BodyStalledError,
    );
    expect(stall.signal.reason).toBeInstanceOf(BodyStalledError);
    stop();
  });

  test("bytes that came put the stall off by the idle time", async () => {
    const { body, feed, stop } = fed();
    const first = performance.now();
    await Bun.sleep(2);
    const second = performance.now();
    feed.enqueue(new Uint8Array(1));
    // The read takes the byte and waits for the next.
    await Bun.sleep(1);
    const stall = new AbortController();

    // Past the idle time of the wait for the first byte, short of that of
    // the wait for the second.
    expect(() =>
      throwIfStalled(stall, body, (first + second) / 2 + IDLE),
    ).not.toThrow();
    expect(() => throwIfStalled(stall, body, performance.now() + IDLE)).toThrow(
      BodyStalledError,
    );
    stop();
  });

  test("a body read to its end, one never read and no body are never stalled; a stall raised before is thrown as it is", async () => {
    const stall = new AbortController();
    const far = performance.now() + 10 * IDLE;
    const body = chunksOf(3, 4);
    await readWhole(body, new AbortController().signal, 16, IDLE);

    expect(() => throwIfStalled(stall, body, far)).not.toThrow();
    expect(() => throwIfStalled(stall, chunksOf(1), far)).not.toThrow();
    expect(() => throwIfStalled(stall, null, far)).not.toThrow();
    const raised = new BodyStalledError("raised before");
    stall.abort(raised);
    expect(() => throwIfStalled(stall, null)).toThrow(raised);
  });
});
