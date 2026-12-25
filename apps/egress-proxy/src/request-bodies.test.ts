import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createExchangeLine } from "./exchange-line.ts";
import { createProxyLogger } from "./logger.ts";
import {
  connectionRoomBytesFor,
  connectionsWithin,
  RSS_PER_TUNNEL_KIB,
} from "./open-files.ts";
import { LINE_HOLD_MS, type LineGrade } from "./provider-line-hold.ts";
import {
  BodyStalledError,
  BodyTooLargeError,
  bodyRoomOf,
  bodyRoomsAtStart,
  bodyRoomsFor,
  connectionMibFor,
  containerMemoryMib,
  createHeldBodies,
  queueRoomMibFor,
  queueRssMibOf,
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
const read = (body: ReadableStream<Uint8Array>, max: number) =>
  readWhole(body, new AbortController().signal, max, 1_000);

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

/** The queue room the memory leaves once the rooms and connections have theirs. */
const queueAt = (memoryMib: number) => {
  const { rooms, connectionMib } = bodyRoomsFor(memoryMib, {});
  return queueRoomMibFor(memoryMib, rooms, connectionMib);
};

describe("queueRoomMibFor", () => {
  test("memory not known keeps 2048 MiB", () => {
    expect(queueRoomMibFor(null, null, null)).toBe(2048);
    expect(
      queueRoomMibFor(null, { stored: 512, called: 512, other: 128 }, null),
    ).toBe(2048);
  });

  test("at 5120 MiB the three rooms at their defaults, the connections' eighth and the headroom leave 932 MiB, counted at 1.84 RSS per queue byte", () => {
    // 5120 - (512 + 512 + 128) x 2.02 - 320 - 512 = 1960.96; an eighth,
    // 245, to the connections; (1960.96 - 245) / 1.84 = 932.6
    expect(queueAt(5120)).toBe(932);
  });

  test("the queue room rises with the memory: 445 MiB at 4096, 932 at 5120, 1419 at 6144", () => {
    // 4096 - 2327.04 - 832 = 936.96, 117 to the connections: 819.96 / 1.84 = 445.6
    expect(queueAt(4096)).toBe(445);
    // 6144 - 2327.04 - 832 = 2984.96, 373 to the connections: 2611.96 / 1.84 = 1419.5
    expect(queueAt(6144)).toBe(1419);
  });

  test("it reaches 2048 MiB at 7466 MiB and stays there while the rooms grow", () => {
    // 7465 - 2327.04 - 832 = 4305.96, 538 to the connections: 3767.96 / 1.84 = 2047.8
    expect(queueAt(7465)).toBe(2047);
    expect(queueAt(7466)).toBe(2048);
    expect(queueAt(8192)).toBe(2048);
    expect(queueAt(16384)).toBe(2048);
  });

  test("when the memory is short the rooms come first and the queue room is the 8 MiB floor", () => {
    // 3072: rooms 512 + 492 + 123 = 1127 x 2.02 = 2276.5, 3072 - 2276.5 - 832 is below zero
    expect(queueAt(3072)).toBe(8);
    expect(queueAt(1024)).toBe(8);
  });

  test("without credential routes there are no rooms to leave memory for", () => {
    const without = (memoryMib: number) =>
      queueRoomMibFor(memoryMib, null, connectionMibFor(memoryMib, null));
    // 5120 - 320 - 512 = 4288, 536 to the connections: 3752 / 1.84 = 2039.1
    expect(without(5120)).toBe(2039);
    // 1024 - 320 - 512 = 192, 24 to the connections: 168 / 1.84 = 91.3
    expect(without(1024)).toBe(91);
  });

  test("the queue room's RSS estimate is its size times 1.84", () => {
    expect(queueRssMibOf(932)).toBe(1715);
    expect(queueRssMibOf(2048)).toBe(3768);
  });
});

describe("connections from the memory", () => {
  const roomAt = (memoryMib: number | null) =>
    connectionRoomBytesFor(bodyRoomsFor(memoryMib, {}).connectionMib);
  const connectionsAt = (memoryMib: number | null, openFiles: number) =>
    connectionsWithin(openFiles, roomAt(memoryMib));
  /** How many tunnels `mib` holds. */
  const tunnelsIn = (mib: number) =>
    Math.floor((mib * KiB) / RSS_PER_TUNNEL_KIB);

  test("at 5120 MiB an eighth of what the rooms leave, 245 MiB, holds 12,544 tunnels at 20 KiB, fewer than 1,048,576 descriptors give, and the queue room is 932 MiB", () => {
    expect(RSS_PER_TUNNEL_KIB).toBe(20);
    expect(bodyRoomsFor(5120, {}).connectionMib).toBe(245);
    // 245 x 1024 / 20 = 12,544
    expect(connectionsAt(5120, 1_048_576)).toEqual({
      count: 12_544,
      from: "memory",
      roomBytes: 245 * KiB * KiB,
    });
    expect(queueAt(5120)).toBe(932);
  });

  test("32,768 descriptors give 8,192, fewer than the memory's tunnels: the descriptors set the count, and the bytes still go to the proxy", () => {
    expect(tunnelsIn(245)).toBeGreaterThan(8_192);
    expect(connectionsAt(5120, 32_768)).toEqual({
      count: 8_192,
      from: "open_files",
      roomBytes: 245 * KiB * KiB,
    });
  });

  test("memory not known: a quarter of the descriptors, as before, and no bytes counted", () => {
    expect(bodyRoomsFor(null, {}).connectionMib).toBeNull();
    expect(connectionRoomBytesFor(null)).toBeNull();
    expect(connectionsAt(null, 1_048_576)).toEqual({
      count: 262_144,
      from: "open_files",
      roomBytes: null,
    });
  });

  test("more memory holds more: an eighth of what the rooms of step 1 leave, 373 MiB at 6144 and 629 at 8192, in tunnels", () => {
    // 2984.96 / 8 = 373; 5032.96 / 8 = 629
    expect(connectionsAt(6144, 1_048_576).count).toBe(tunnelsIn(373));
    expect(connectionsAt(8192, 1_048_576).count).toBe(tunnelsIn(629));
    expect(connectionsAt(8192, 1_048_576).from).toBe("memory");
  });

  test("where the rooms leave nothing, as at 3072 MiB, the bytes are 256 tunnels', the count an unread limit gives, not none", () => {
    expect(bodyRoomsFor(3072, {}).connectionMib).toBe(0);
    expect(connectionRoomBytesFor(0)).toBe(256 * RSS_PER_TUNNEL_KIB * KiB);
    expect(connectionsAt(3072, 1_048_576)).toEqual({
      count: 256,
      from: "memory",
      roomBytes: 256 * RSS_PER_TUNNEL_KIB * KiB,
    });
    // Descriptors fewer still win.
    expect(connectionsWithin(512, connectionRoomBytesFor(0)).count).toBe(128);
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
  const GiB = 1024 * 1024 * 1024;
  const at = (memoryMib: number) => bodyRoomsFor(memoryMib, {});
  const sum = (rooms: Record<"stored" | "called" | "other", number>) =>
    rooms.stored + rooms.called + rooms.other;

  test("memory.max 5120 MiB gives the three rooms their defaults, 512, 512 and 128 MiB", () => {
    expect(roomsFrom({ [v2]: "5368709120\n" })).toEqual({
      rooms: { stored: 512, called: 512, other: 128 },
      fits: true,
      connectionMib: 245,
    });
  });

  test("4096 MiB still gives the defaults, and 3072 MiB shares 4:4:1 with the object store at its floor", () => {
    expect(at(4096).rooms).toEqual({ stored: 512, called: 512, other: 128 });
    // (3072 - 320 - 512) / 2.02 = 1108.9 body MiB: 492.8, 492.8, 123.2
    expect(at(3072)).toEqual({
      rooms: { stored: 512, called: 492, other: 123 },
      fits: true,
      connectionMib: 0,
    });
  });

  test("the rooms are served before the queue room: both are filled at 4096 and 3072 before the queue room grows", () => {
    for (const memory of [4096, 3072]) {
      const { rooms } = at(memory);
      expect(rooms.called).toBeGreaterThanOrEqual(492);
      expect(queueAt(memory)).toBeLessThan(512);
    }
  });

  test("more memory never takes from the queue room: it rises 5120 < 6144 < 8192 up to 2048", () => {
    expect(queueAt(5120)).toBe(932);
    expect(queueAt(6144)).toBe(1419);
    expect(queueAt(8192)).toBe(2048);
    for (let memory = 3072; memory < 9216; memory += 64) {
      expect(queueAt(memory + 64)).toBeGreaterThanOrEqual(queueAt(memory));
    }
  });

  test("the rooms stay at their defaults until the queue room is full, then grow 4:4:1", () => {
    expect(at(7466).rooms).toEqual({ stored: 512, called: 512, other: 128 });
    // (8192 - 320 - 512 - 2327.04 - 629 - 2048 x 1.84) / 2.02 = 314.7 body
    // MiB past the connections and the queue room: 139, 139, 34 on top of
    // the defaults
    expect(at(8192)).toEqual({
      rooms: { stored: 651, called: 651, other: 162 },
      fits: true,
      connectionMib: 629,
    });
    expect(sum(at(16384).rooms)).toBeGreaterThan(sum(at(8192).rooms));
  });

  test("with every room full and the queue room full, 512 MiB of the memory is left", () => {
    for (const memory of [4096, 5120, 6144, 8192, 16384]) {
      const { rooms, connectionMib } = at(memory);
      const queueMib = queueRoomMibFor(memory, rooms, connectionMib);
      const rss =
        sum(rooms) * 2.02 + 64 + 256 + queueMib * 1.84 + (connectionMib ?? 0);
      expect(rss).toBeLessThanOrEqual(memory - 512);
    }
  });

  test("memory.max 1024 MiB gives 42 MiB to model calls, and the other rooms keep room for their largest bodies", () => {
    expect(roomsFrom({ [v2]: String(1024 * 1024 * 1024) })).toEqual({
      rooms: { stored: 512, called: 42, other: 32 },
      fits: false,
      connectionMib: 0,
    });
  });

  test('memory.max "max" keeps 512, 512 and 128 MiB', () => {
    expect(roomsFrom({ [v2]: "max\n", [v1]: "3221225472\n" })).toEqual({
      rooms: { stored: 512, called: 512, other: 128 },
      fits: true,
      connectionMib: null,
    });
  });

  test("no memory file keeps 512, 512 and 128 MiB", () => {
    expect(roomsFrom({})).toEqual({
      rooms: { stored: 512, called: 512, other: 128 },
      fits: true,
      connectionMib: null,
    });
  });

  test("cgroup v1 is read when v2 is absent, and its unset value is no memory", () => {
    expect(roomsFrom({ [v1]: String(8 * GiB) }).rooms).toEqual({
      stored: 651,
      called: 651,
      other: 162,
    });
    expect(roomsFrom({ [v1]: "9223372036854771712\n" }).rooms).toEqual({
      stored: 512,
      called: 512,
      other: 128,
    });
  });

  test("under 980 MiB every room is its largest single body", () => {
    expect(roomsFrom({ [v2]: String(512 * 1024 * 1024) })).toEqual({
      rooms: { stored: 512, called: 32, other: 32 },
      fits: false,
      connectionMib: 0,
    });
  });

  test("a room the env sets wins over memory; the others are still solved", () => {
    // It stands in for step 1: 5120 - (512 + 100 + 128) x 2.02 - 832 =
    // 2793.2, an eighth to the connections.
    expect(roomsFrom({ [v2]: "5368709120" }, { called: 100 })).toEqual({
      rooms: { stored: 512, called: 100, other: 128 },
      fits: true,
      connectionMib: 349,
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
    const { rooms } = bodyRoomsAtStart(
      memoryMib,
      given,
      createProxyLogger("info", (line) => lines.push(JSON.parse(line))),
    );
    return {
      rooms,
      lines,
      warnings: lines.filter((line) => line.level === "warn"),
    };
  };

  test("the start line and the does-not-fit warning both carry the queue room and its RSS estimate", () => {
    const { lines, warnings } = start(5120);
    expect(warnings).toEqual([]);
    expect(lines[0]?.fields).toMatchObject({
      connectionMib: 245,
      queueRoomMib: 932,
      queueRssMib: 1715,
    });
    // 1024 MiB: the rooms at their largest single bodies take more than it leaves.
    const small = start(1024);
    expect(small.warnings).toHaveLength(1);
    expect(small.warnings[0]?.message).toContain("take more than");
    expect(small.warnings[0]?.fields).toMatchObject({
      queueRoomMib: 8,
      queueRssMib: 15,
    });
  });

  test("at 3072 MiB the rooms' floors leave 461 MiB, and the start log warns with 461 and the 512 headroom in it; 4096 and 5120 leave the headroom and do not", () => {
    // 3072 - (512 + 492 + 123) x 2.02 - 320 - 8 x 1.84 = 460.7
    const { warnings } = start(3072);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("461 MiB");
    expect(warnings[0]?.message).toContain("under the 512 MiB headroom");
    // The connections' share is 0 here, so they run at the 256 floor, and
    // the warning says so.
    expect(connectionsWithin(1_048_576, connectionRoomBytesFor(0)).count).toBe(
      256,
    );
    expect(warnings[0]?.message).toContain(
      "no memory share and run at their floor of 256",
    );
    expect(warnings[0]?.fields).toMatchObject({
      memoryMib: 3072,
      leftMib: 461,
    });
    expect(start(4096).warnings).toEqual([]);
    expect(start(5120).warnings).toEqual([]);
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
  const line = createExchangeLine({ slots: 1, holdMs: LINE_HOLD_MS });
  const tokenOf = () => randomBytes(12).toString("hex");
  /** A token the authorizer has said is of `grade`. */
  const graded = (grade: LineGrade) => {
    const token = tokenOf();
    line.learned(line.place(token), grade);
    return token;
  };
  const far = () => performance.now() + 60_000;
  const never = new AbortController().signal;
  type Reserve = ReturnType<typeof createHeldBodies>;
  /** Reserves `bytes` of an exchange arriving now; `served` gets `name` once held. */
  const reserving = (
    reserve: Reserve,
    bytes: number,
    name: string,
    served: string[],
    options: { token?: string; endsAt?: number; gone?: AbortSignal } = {},
  ) =>
    reserve(bytes, "provider", {
      place: line.place(options.token ?? tokenOf()),
      endsAt: options.endsAt ?? far(),
      gone: options.gone ?? never,
    }).then((held) => {
      if (held !== null) served.push(name);
      return held;
    });
  /** What `pending` has settled to after a turn of the loop, or "waiting". */
  const stateOf = async (pending: Promise<unknown>): Promise<unknown> => {
    const waiting = Symbol("waiting");
    const seen = await Promise.race([
      pending,
      Bun.sleep(20).then(() => waiting),
    ]);
    return seen === waiting ? "waiting" : seen;
  };

  test("each room is counted apart, and a release frees its bytes once", async () => {
    const reserve = createHeldBodies({ stored: 10, called: 10, other: 10 });
    const wait = () => ({
      place: line.place(tokenOf()),
      endsAt: far(),
      gone: never,
    });
    const tool = await reserve(10, "mcp", wait());
    expect(tool).not.toBeNull();
    const judgment = reserve(1, "judgment", wait());
    expect(await stateOf(judgment)).toBe("waiting");
    expect(await reserve(10, "provider", wait())).not.toBeNull();
    expect(await reserve(10, "object_store", wait())).not.toBeNull();
    tool?.release();
    tool?.release();
    // The one release let the waiting 1 in, and 9 are left.
    expect(await judgment).not.toBeNull();
    expect(await reserve(9, "repository", wait())).not.toBeNull();
    expect(await stateOf(reserve(1, "packages", wait()))).toBe("waiting");
  });

  test("a full room makes a body wait, not refuses it, and lets it in once the room frees; a body that fits exactly goes in at once", async () => {
    const reserve = createHeldBodies({ stored: 0, called: 1_000, other: 0 });
    const served: string[] = [];
    const first = await reserving(reserve, 600, "first", served);
    const second = reserving(reserve, 600, "second", served);
    expect(await stateOf(second)).toBe("waiting");
    first?.release();
    (await second)?.release();
    expect(served).toEqual(["first", "second"]);
    expect(await reserving(reserve, 1_000, "exact", served)).not.toBeNull();
  });

  test("only the first in line takes room: a small body behind a large one waits though it would fit", async () => {
    const reserve = createHeldBodies({ stored: 0, called: 1_000, other: 0 });
    const served: string[] = [];
    const held = await reserving(reserve, 600, "held", served);
    const large = reserving(reserve, 1_000, "large", served);
    const small = reserving(reserve, 400, "small", served);
    expect(await stateOf(small)).toBe("waiting");
    held?.release();
    (await large)?.release();
    await small;
    expect(served).toEqual(["held", "large", "small"]);
  });

  test("the room's line keeps the exchange line's order: a first-grade body that came later goes ahead of a second-grade one", async () => {
    const reserve = createHeldBodies({ stored: 0, called: 1_000, other: 0 });
    const served: string[] = [];
    const held = await reserving(reserve, 1_000, "held", served);
    const second = reserving(reserve, 1_000, "second", served, {
      token: graded("second"),
    });
    await Bun.sleep(5);
    const first = reserving(reserve, 1_000, "first", served, {
      token: graded("first"),
    });
    held?.release();
    (await first)?.release();
    await second;
    expect(served).toEqual(["held", "first", "second"]);
  });

  test("a wait ends with null at its end, or once its caller is gone, and the next in line may then go in", async () => {
    const reserve = createHeldBodies({ stored: 0, called: 1_000, other: 0 });
    const served: string[] = [];
    await reserving(reserve, 600, "held", served);
    const startedAt = performance.now();
    const ended = reserving(reserve, 1_000, "ended", served, {
      endsAt: startedAt + 50,
    });
    const behindIt = reserving(reserve, 400, "behind", served);
    expect(await ended).toBeNull();
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(45);
    // The large one gone, the small one behind it fits.
    expect(await behindIt).not.toBeNull();

    const hangUp = new AbortController();
    const quitter = reserving(reserve, 1, "quitter", served, {
      gone: hangUp.signal,
    });
    hangUp.abort();
    expect(await quitter).toBeNull();
    expect(served).toEqual(["held", "behind"]);
  });

  test("a body larger than its whole room is refused at once; one with no bytes never waits", async () => {
    const reserve = createHeldBodies({ stored: 0, called: 1_000, other: 0 });
    const served: string[] = [];
    expect(await reserving(reserve, 1_001, "larger", served)).toBeNull();
    await reserving(reserve, 1_000, "full", served);
    const waiting = reserving(reserve, 1, "waiting", served);
    expect(await reserving(reserve, 0, "empty", served)).not.toBeNull();
    expect(await stateOf(waiting)).toBe("waiting");
  });
});

describe("readWhole", () => {
  test("a chunked body is gathered whole", async () => {
    const body = await read(chunksOf(100, 70 * KiB), LARGEST);

    expect(body?.byteLength).toBe(100 + 70 * KiB);
    expect(body?.every((byte) => byte === 7)).toBe(true);
  });

  test("a body past the route's largest is too large", async () => {
    await expect(read(chunksOf(10, 10), 15)).rejects.toBeInstanceOf(
      BodyTooLargeError,
    );
  });

  test("one read to its end is refused only once all of it came", async () => {
    let left = 5;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (left === 0) controller.close();
        else controller.enqueue(new Uint8Array(10));
        left -= 1;
      },
    });

    await expect(
      readWhole(body, new AbortController().signal, 15, 1_000, true),
    ).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(left).toBe(-1);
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
