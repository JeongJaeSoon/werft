import { describe, expect, test } from "bun:test";
import { createProxyLogger } from "./logger.ts";
import {
  BodyCrowdedError,
  BodyStalledError,
  BodyTooLargeError,
  bodyRoomOf,
  bodyRoomsAtStart,
  bodyRoomsFor,
  containerMemoryMib,
  createHeldBodies,
  type HeldBody,
  queueRoomMibFor,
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

describe("queueRoomMibFor", () => {
  const roomsAt = (memoryMib: number) => bodyRoomsFor(memoryMib, {}).rooms;

  test("memory not known keeps 2048 MiB", () => {
    expect(queueRoomMibFor(null, null)).toBe(2048);
    expect(
      queueRoomMibFor(null, { stored: 512, called: 512, other: 128 }),
    ).toBe(2048);
  });

  test("at 5120 MiB and over the rooms leave the whole 2048 MiB", () => {
    // 5120 - (512 + 492 + 123) x 2.02 - 64 - 256 = 2523.46, over 2048
    expect(queueRoomMibFor(5120, roomsAt(5120))).toBe(2048);
    expect(queueRoomMibFor(8192, roomsAt(8192))).toBe(2048);
  });

  test("less memory leaves less: 1568 MiB at 3072, 564 MiB at 2048", () => {
    // 3072 - (512 + 42 + 32) x 2.02 - 320 = 1568.28
    expect(queueRoomMibFor(3072, roomsAt(3072))).toBe(1568);
    // 2048 - (512 + 32 + 32) x 2.02 - 320 = 564.48
    expect(queueRoomMibFor(2048, roomsAt(2048))).toBe(564);
  });

  test("never under one connection's two queues, 8 MiB", () => {
    expect(queueRoomMibFor(1024, roomsAt(1024))).toBe(8);
  });

  test("without credential routes there are no rooms to leave memory for", () => {
    expect(queueRoomMibFor(5120, null)).toBe(2048);
    // 1024 - 64 - 256
    expect(queueRoomMibFor(1024, null)).toBe(704);
  });
});

describe("bodyRoomsFor", () => {
  const v2 = "/sys/fs/cgroup/memory.max";
  const v1 = "/sys/fs/cgroup/memory/memory.limit_in_bytes";
  const files =
    (written: Record<string, string>) =>
    (path: string): string | null =>
      written[path] ?? null;
  const roomsFrom = (
    written: Record<string, string>,
    given: Parameters<typeof bodyRoomsFor>[1] = {},
  ) => bodyRoomsFor(containerMemoryMib(files(written)), given);

  test("memory.max 5120 MiB gives 492 and 123 MiB after the headroom, and the object store keeps room for its largest body", () => {
    expect(roomsFrom({ [v2]: "5368709120\n" })).toEqual({
      rooms: { stored: 512, called: 492, other: 123 },
      fits: true,
    });
  });

  test("memory.max 3072 MiB gives 42 MiB to model calls, and the other rooms keep room for their largest bodies", () => {
    expect(roomsFrom({ [v2]: "3221225472\n" })).toEqual({
      rooms: { stored: 512, called: 42, other: 32 },
      fits: false,
    });
  });

  test('memory.max "max" keeps 512, 512 and 128 MiB', () => {
    expect(roomsFrom({ [v2]: "max\n", [v1]: "3221225472\n" })).toEqual({
      rooms: { stored: 512, called: 512, other: 128 },
      fits: true,
    });
  });

  test("no memory file keeps 512, 512 and 128 MiB", () => {
    expect(roomsFrom({})).toEqual({
      rooms: { stored: 512, called: 512, other: 128 },
      fits: true,
    });
  });

  test("cgroup v1 is read when v2 is absent, and its unset value is no memory", () => {
    expect(roomsFrom({ [v1]: "5368709120\n" }).rooms).toEqual({
      stored: 512,
      called: 492,
      other: 123,
    });
    expect(roomsFrom({ [v1]: "9223372036854771712\n" }).rooms).toEqual({
      stored: 512,
      called: 512,
      other: 128,
    });
  });

  test("under 2880 MiB every room is its largest single body", () => {
    expect(roomsFrom({ [v2]: "2147483648" })).toEqual({
      rooms: { stored: 512, called: 32, other: 32 },
      fits: false,
    });
  });

  test("a room the env sets wins over memory; the others are still solved", () => {
    expect(roomsFrom({ [v2]: "5368709120" }, { called: 100 })).toEqual({
      rooms: { stored: 512, called: 100, other: 123 },
      fits: true,
    });
    expect(roomsFrom({}, { stored: 7, called: 8, other: 9 }).rooms).toEqual({
      stored: 7,
      called: 8,
      other: 9,
    });
  });
});

describe("bodyRoomsAtStart", () => {
  const start = (
    memoryMib: number | null,
    given: Parameters<typeof bodyRoomsAtStart>[1] = {},
  ) => {
    const lines: Array<{ level: string; message: string; fields?: unknown }> =
      [];
    const rooms = bodyRoomsAtStart(
      memoryMib,
      given,
      createProxyLogger("info", (line) => lines.push(JSON.parse(line))),
    );
    return { rooms, warnings: lines.filter((line) => line.level === "warn") };
  };

  test("the default 5120 MiB starts with no warning and leaves at least 400 MiB past the rooms' sum", () => {
    const { rooms, warnings } = start(5120);
    expect(warnings).toEqual([]);
    const taken =
      (rooms.stored + rooms.called + rooms.other) * 2.02 + 64 + 2048 + 256;
    expect(5120 - taken).toBeGreaterThanOrEqual(400);
  });

  test("a room the env sets under its largest single body starts, with one warning naming it", () => {
    const { rooms, warnings } = start(null, { called: 16, other: 64 });
    expect(rooms).toEqual({ stored: 512, called: 16, other: 64 });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("refused at once");
    expect(warnings[0]?.fields).toEqual({ underFloor: "modelMib 16 under 32" });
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
