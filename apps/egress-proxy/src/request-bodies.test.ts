import { describe, expect, test } from "bun:test";
import {
  BodyCrowdedError,
  BodyTooLargeError,
  bodyRoomOf,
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
