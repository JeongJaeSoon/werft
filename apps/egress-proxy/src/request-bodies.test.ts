import { describe, expect, test } from "bun:test";
import {
  BodyCrowdedError,
  BodyTooLargeError,
  bodyRoomOf,
  bodyRoomsFor,
  containerMemoryMib,
  createHeldBodies,
  type HeldBody,
  readWhole,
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

  test("memory.max 5120 MiB gives 605, 605 and 151 MiB", () => {
    expect(roomsFrom({ [v2]: "5368709120\n" })).toEqual({
      rooms: { stored: 605, called: 605, other: 151 },
      fits: true,
    });
  });

  test("memory.max 3072 MiB gives 154 and 38 MiB, and the object store keeps room for its largest body", () => {
    expect(roomsFrom({ [v2]: "3221225472\n" })).toEqual({
      rooms: { stored: 512, called: 154, other: 38 },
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
      stored: 605,
      called: 605,
      other: 151,
    });
    expect(roomsFrom({ [v1]: "9223372036854771712\n" }).rooms).toEqual({
      stored: 512,
      called: 512,
      other: 128,
    });
  });

  test("under 2368 MiB every room is its largest single body", () => {
    expect(roomsFrom({ [v2]: "2147483648" })).toEqual({
      rooms: { stored: 512, called: 32, other: 32 },
      fits: false,
    });
  });

  test("a room the env sets wins over memory; the others are still solved", () => {
    expect(roomsFrom({ [v2]: "5368709120" }, { called: 100 })).toEqual({
      rooms: { stored: 605, called: 100, other: 151 },
      fits: true,
    });
    expect(roomsFrom({}, { stored: 7, called: 8, other: 9 }).rooms).toEqual({
      stored: 7,
      called: 8,
      other: 9,
    });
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
