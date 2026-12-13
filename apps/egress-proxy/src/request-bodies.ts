/** Credential route request bodies: whose room they are held in, and how they are read. */
import { readFileSync } from "node:fs";
import { behind, type Place } from "./exchange-line.ts";
import type { ProxyLogger } from "./logger.ts";
import { connectionsFor } from "./open-files.ts";
import type { EgressPurpose } from "./purposes.ts";

/**
 * Request body bytes all routes that are neither the object store nor a
 * model call (MCP, repository, packages, judgment) together may hold. Their
 * own room: neither an object store upload nor a model call waits behind
 * their bytes.
 */
export const DEFAULT_OTHER_BODY_BYTES_IN_FLIGHT = 128 * 1024 * 1024;

export type BodyRoom = "stored" | "called" | "other";

/** The one place a route's request body is given its room. */
export function bodyRoomOf(purpose: EgressPurpose): BodyRoom {
  if (purpose === "object_store") return "stored";
  return purpose === "provider" ? "called" : "other";
}

/** The rooms when the container's memory is not known: 512, 512 and 128 MiB. */
export const DEFAULT_BODY_ROOM_MIB: Readonly<Record<BodyRoom, number>> = {
  stored: 512,
  called: 512,
  other: 128,
};

/**
 * The largest single body each room's routes take (credential.ts), so one
 * always fits however little memory the container has.
 */
export const BODY_ROOM_FLOOR_MIB: Readonly<Record<BodyRoom, number>> = {
  stored: 512,
  called: 32,
  other: 32,
};

/**
 * Measured on Linux (VmRSS): the most resident memory per body byte held
 * across four runs on oven/bun:1.3.14. Bun 1.4.5 measured 1.80; this stays at
 * the more cautious 2.02. The working is in infra/compose.core.yml.
 */
const RSS_PER_BODY_BYTE = 2.02;

/**
 * Resident memory per forward proxy queue byte: the peak of the second
 * measurement, at 256 tunnels (main 3d78bb1c, Bun 1.4.5, Linux VmRSS). The
 * roughly 1 MiB each flowing tunnel adds beside its queues is already in it.
 */
export const RSS_PER_QUEUE_BYTE = 1.84;

/**
 * Resident memory each connection at rest adds, in KiB: the slope measured
 * over idle connections before the body leak was looked for.
 */
export const RSS_PER_CONNECTION_KIB = 5;

/**
 * Connections at rest are given one part in eight of what the rooms leave,
 * before the queue room is.
 */
const CONNECTION_PARTS = 8;

/**
 * What all the forward proxy's queues together may hold when the
 * container's memory is not known, and the most they are given when it is.
 */
export const QUEUE_ROOM_MIB = 2048;

/** Response queues 64 + Bun itself 256. */
const BESIDE_QUEUES_MIB = 64 + 256;

/** One connection's two queues at their floors (proxy.ts): never less. */
const QUEUE_ROOM_FLOOR_MIB = 8;

/**
 * Memory the solved rooms leave untaken: a forward queue can run tens of MiB
 * past its 4 MiB in one read event (infra/compose.core.yml), and several at
 * once would otherwise meet the OOM killer. Only the solving takes it off;
 * `fits` does not, and the start log warns when the rooms' floors leave less.
 */
export const BODY_ROOM_HEADROOM_MIB = 512;

const MIB = 1024 * 1024;

/** cgroup v2 first, then v1. */
const MEMORY_FILES = [
  "/sys/fs/cgroup/memory.max",
  "/sys/fs/cgroup/memory/memory.limit_in_bytes",
] as const;

function readOrNull(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** The container's memory in MiB, or null when none is set or none is readable. */
export function containerMemoryMib(
  read: (path: string) => string | null = readOrNull,
): number | null {
  for (const path of MEMORY_FILES) {
    const text = read(path)?.trim();
    if (text === undefined) continue;
    const bytes = Number(text);
    // "max" on v2; v1 says "none set" with a number near 2^63.
    if (!Number.isSafeInteger(bytes) || bytes <= 0) return null;
    return bytes / MIB;
  }
  return null;
}

/** The three rooms' shares of what is left over: 4:4:1, as the defaults are. */
const ROOM_PARTS: Readonly<Record<BodyRoom, number>> = {
  stored: 4,
  called: 4,
  other: 1,
};
const ROOM_PARTS_SUM = 9;

const DEFAULT_BODIES_MIB =
  DEFAULT_BODY_ROOM_MIB.stored +
  DEFAULT_BODY_ROOM_MIB.called +
  DEFAULT_BODY_ROOM_MIB.other;

/**
 * Each room in MiB, solved from the container's memory, once the response
 * queues, Bun and the headroom are taken off, in this order:
 * 1. the three rooms to their defaults (512, 512, 128); when the memory is
 *    short of that, shared 4:4:1, each at least its largest single body;
 * 2. one part in eight of what they leave to connections at rest
 *    (`connectionMib`), and the rest to the forward proxy's queue room, up to
 *    2048 MiB, at 1.84 RSS per queue byte;
 * 3. what is still left to the three rooms, 4:4:1, at 2.02 RSS per body byte.
 * "The rooms first" only says who is served first when memory is short. A
 * room the env gives (`given`) wins and stands in for step 1 of its own.
 * `fits` is false when the rooms, the connections and the queue room take
 * more than the memory, headroom not counted.
 */
export function bodyRoomsFor(
  memoryMib: number | null,
  given: Partial<Record<BodyRoom, number>>,
): {
  rooms: Record<BodyRoom, number>;
  fits: boolean;
  connectionMib: number | null;
} {
  const spare =
    memoryMib === null
      ? null
      : (memoryMib - BESIDE_QUEUES_MIB - BODY_ROOM_HEADROOM_MIB) /
        RSS_PER_BODY_BYTE;
  const first = (room: BodyRoom) =>
    given[room] ??
    (spare === null || spare >= DEFAULT_BODIES_MIB
      ? DEFAULT_BODY_ROOM_MIB[room]
      : Math.max(
          BODY_ROOM_FLOOR_MIB[room],
          Math.floor((spare * ROOM_PARTS[room]) / ROOM_PARTS_SUM),
        ));
  const firstRooms = {
    stored: first("stored"),
    called: first("called"),
    other: first("other"),
  };
  const connectionMib = connectionMibFor(memoryMib, firstRooms);
  // The body MiB the memory carries once the connections and a full queue
  // room have theirs.
  const pastQueues =
    memoryMib === null || connectionMib === null
      ? 0
      : (pastRoomsMib(memoryMib, firstRooms) -
          connectionMib -
          QUEUE_ROOM_MIB * RSS_PER_QUEUE_BYTE) /
        RSS_PER_BODY_BYTE;
  const grown = (room: BodyRoom) =>
    firstRooms[room] +
    (given[room] === undefined
      ? Math.floor(
          (Math.max(0, pastQueues) * ROOM_PARTS[room]) / ROOM_PARTS_SUM,
        )
      : 0);
  const rooms = {
    stored: grown("stored"),
    called: grown("called"),
    other: grown("other"),
  };
  const fits =
    memoryMib === null ||
    leftMibOf(
      memoryMib,
      rooms,
      queueRoomMibFor(memoryMib, rooms, connectionMib),
      connectionMib,
    ) >= 0;
  return { rooms, fits, connectionMib };
}

/** What the memory leaves past Bun, the response queues, the headroom and the rooms' RSS, in MiB. */
function pastRoomsMib(
  memoryMib: number,
  rooms: Record<BodyRoom, number> | null,
): number {
  const bodies = rooms === null ? 0 : rooms.stored + rooms.called + rooms.other;
  return (
    memoryMib -
    bodies * RSS_PER_BODY_BYTE -
    BESIDE_QUEUES_MIB -
    BODY_ROOM_HEADROOM_MIB
  );
}

/**
 * The resident memory connections at rest are given, in whole MiB: one part
 * in eight of what the rooms of step 1 leave (`bodyRoomsFor`; none without
 * credential routes), nothing when they leave nothing. Null when the memory
 * is not known: the descriptors alone then count the connections.
 */
export function connectionMibFor(
  memoryMib: number | null,
  firstRooms: Record<BodyRoom, number> | null,
): number | null {
  if (memoryMib === null) return null;
  const left = Math.max(0, pastRoomsMib(memoryMib, firstRooms));
  return Math.floor(left / CONNECTION_PARTS);
}

/**
 * How many connections `connectionMib` holds at rest: each at 5 KiB, and
 * counted twice, since as many again may wait (main.ts). Null when the
 * memory is not known.
 */
export function connectionsInMib(connectionMib: number | null): number | null {
  if (connectionMib === null) return null;
  return Math.floor((connectionMib * 1024) / (2 * RSS_PER_CONNECTION_KIB));
}

/**
 * What the memory has left, in MiB, with the rooms, the connections and the
 * queue room full: their RSS and Bun and the response queues taken off, the
 * headroom not.
 */
function leftMibOf(
  memoryMib: number,
  rooms: Record<BodyRoom, number>,
  queueRoomMib: number,
  connectionMib: number | null,
): number {
  return (
    pastRoomsMib(memoryMib, rooms) +
    BODY_ROOM_HEADROOM_MIB -
    (connectionMib ?? 0) -
    queueRoomMib * RSS_PER_QUEUE_BYTE
  );
}

/**
 * What all the forward proxy's queues together may hold, in MiB: 2048, or
 * what the container's memory leaves once the rooms (none without credential
 * routes), the response queues, Bun, the headroom and the connections'
 * `connectionMib` are taken, counted at what a queue byte costs in RSS, where
 * that is less. The forward proxy counts what its queues hold rather than how
 * many connections it has: a connection at rest holds nothing.
 */
export function queueRoomMibFor(
  memoryMib: number | null,
  rooms: Record<BodyRoom, number> | null,
  connectionMib: number | null,
): number {
  if (memoryMib === null) return QUEUE_ROOM_MIB;
  const left = pastRoomsMib(memoryMib, rooms) - (connectionMib ?? 0);
  return Math.max(
    QUEUE_ROOM_FLOOR_MIB,
    Math.min(QUEUE_ROOM_MIB, Math.floor(left / RSS_PER_QUEUE_BYTE)),
  );
}

/** What a queue room of `queueRoomMib` full costs in resident memory, in MiB. */
export function queueRssMibOf(queueRoomMib: number): number {
  return Math.round(queueRoomMib * RSS_PER_QUEUE_BYTE);
}

/** `bodyRoomsFor`, with the startup log lines it calls for. */
export function bodyRoomsAtStart(
  memoryMib: number | null,
  given: Partial<Record<BodyRoom, number>>,
  logger: ProxyLogger,
): { rooms: Record<BodyRoom, number>; connectionMib: number | null } {
  const { rooms, fits, connectionMib } = bodyRoomsFor(memoryMib, given);
  const queueRoomMib = queueRoomMibFor(memoryMib, rooms, connectionMib);
  const leftMib =
    memoryMib === null
      ? null
      : leftMibOf(memoryMib, rooms, queueRoomMib, connectionMib);
  const roomFields = {
    memoryMib,
    objectStoreMib: rooms.stored,
    modelMib: rooms.called,
    otherMib: rooms.other,
    connectionMib,
    queueRoomMib,
    queueRssMib: queueRssMibOf(queueRoomMib),
    leftMib: leftMib === null ? null : Math.round(leftMib),
  };
  logger.info("Request body rooms set from container memory", roomFields);
  if (!fits) {
    logger.warn(
      "Request body rooms take more than the container memory leaves for them; bodies piling up may run the proxy out of memory",
      roomFields,
    );
  } else if (leftMib !== null && leftMib < BODY_ROOM_HEADROOM_MIB) {
    // The rooms' floors can keep the solving from leaving the headroom.
    const floor =
      connectionMib === 0
        ? `; the connections get no memory share and run at their floor of ${connectionsFor(null)}`
        : "";
    logger.warn(
      `Request body rooms and the queue room leave ${Math.round(leftMib)} MiB of the container memory free when full, under the ${BODY_ROOM_HEADROOM_MIB} MiB headroom${floor}; queues running past their sizes in one read may run the proxy out of memory`,
      roomFields,
    );
  }
  const underFloor = (Object.keys(BODY_ROOM_FLOOR_MIB) as BodyRoom[])
    .filter((room) => (given[room] ?? Infinity) < BODY_ROOM_FLOOR_MIB[room])
    .map(
      (room) =>
        `${ROOM_FIELD[room]} ${given[room]} under ${BODY_ROOM_FLOOR_MIB[room]}`,
    );
  if (underFloor.length > 0) {
    logger.warn(
      "Request body rooms set under the largest single body their routes take; a body larger than its room is refused at once",
      { underFloor: underFloor.join(", ") },
    );
  }
  return { rooms, connectionMib };
}

const ROOM_FIELD: Readonly<Record<BodyRoom, string>> = {
  stored: "objectStoreMib",
  called: "modelMib",
  other: "otherMib",
};

/** One request's bytes in its room, freed once. */
export type HeldBody = { release(): void };

/** How a body that does not fit its room yet waits for it. */
export type BodyWait = {
  /** Its order in the room's line: the exchange line's. */
  place: Place;
  /** The clock time (performance.now) at which it stops waiting. */
  endsAt: number;
  gone: AbortSignal;
};

type BodyWaiter = {
  place: Place;
  bytes: number;
  settle: (held: HeldBody | null) => void;
};

/**
 * Holds a request's body bytes in its purpose's room, now or once they fit.
 * A body not yet read is not held: Bun leaves it on the socket until it is
 * read (Bun 1.4.5, measured on macOS and Linux), so a request waits for its
 * room unread, and only the bodies being read count. Each room's line keeps
 * the exchange line's order, and only its first may take room: a large body
 * is never passed again and again by smaller ones. A room left empty takes
 * any body that fits it, so the line always moves. Null for a body larger
 * than its whole room, at once, since no wait lets it in; and once the wait
 * ends or `gone` aborts.
 */
export function createHeldBodies(
  rooms: Record<BodyRoom, number>,
): (
  bytes: number,
  purpose: EgressPurpose,
  wait: BodyWait,
) => Promise<HeldBody | null> {
  const held: Record<BodyRoom, number> = { stored: 0, called: 0, other: 0 };
  const waiting: Record<BodyRoom, BodyWaiter[]> = {
    stored: [],
    called: [],
    other: [],
  };

  function hold(room: BodyRoom, bytes: number): HeldBody {
    held[room] += bytes;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        held[room] -= bytes;
        serve(room);
      },
    };
  }

  function serve(room: BodyRoom): void {
    for (;;) {
      const first = waiting[room][0];
      if (first === undefined || held[room] + first.bytes > rooms[room]) {
        return;
      }
      first.settle(hold(room, first.bytes));
    }
  }

  return (bytes, purpose, { place, endsAt, gone }) => {
    const room = bodyRoomOf(purpose);
    if (bytes > rooms[room] || gone.aborted) return Promise.resolve(null);
    if (
      bytes === 0 ||
      (waiting[room].length === 0 && held[room] + bytes <= rooms[room])
    ) {
      return Promise.resolve(hold(room, bytes));
    }
    return new Promise((resolve) => {
      const leave = (taken: HeldBody | null) => {
        clearTimeout(timer);
        gone.removeEventListener("abort", hungUp);
        const line = waiting[room];
        const at = line.indexOf(waiter);
        if (at >= 0) line.splice(at, 1);
        resolve(taken);
        // The first gone, the next may fit.
        if (taken === null && at === 0) serve(room);
      };
      const waiter: BodyWaiter = { place, bytes, settle: leave };
      const timer = setTimeout(
        () => leave(null),
        Math.max(0, endsAt - performance.now()),
      );
      const hungUp = () => leave(null);
      gone.addEventListener("abort", hungUp, { once: true });
      const line = waiting[room];
      const at = line.findIndex((other) => behind(other.place, place));
      line.splice(at < 0 ? line.length : at, 0, waiter);
      // Ahead of a first that does not fit, it may.
      serve(room);
    });
  };
}

export class BodyTooLargeError extends Error {}

/** A request body that sent nothing for as long as a request may be held. */
export class BodyStalledError extends Error {}

/** `read`, or a `BodyStalledError` once it has been pending for `ms`. */
export async function arrivingWithin<T>(
  read: Promise<T>,
  ms: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BodyStalledError()), Math.max(0, ms));
  });
  try {
    return await Promise.race([read, stalled]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * When the stall of each body being read is due: the clock time at which its
 * read will have waited the idle time out. Gone once the body is read.
 */
const stallDueAt = new WeakMap<ReadableStream<Uint8Array>, number>();

/**
 * Throws what `stall` was aborted with, first aborting it with a
 * BodyStalledError where the stall of `body` is due by the clock at `now`.
 * The timer of arrivingWithin says the same when its turn comes; a wait that
 * ends at that very instant asks here, so that which of the two timers ran
 * first does not choose the answer.
 */
export function throwIfStalled(
  stall: AbortController,
  body: ReadableStream<Uint8Array> | null,
  now = performance.now(),
): void {
  const dueAt = body === null ? undefined : stallDueAt.get(body);
  if (dueAt !== undefined && now >= dueAt) {
    stall.abort(new BodyStalledError());
  }
  stall.signal.throwIfAborted();
}

/**
 * The request body, all of it in hand before the upstream is dialled, given
 * up the moment `signal` fires, it passes `max` or it sends nothing for
 * `idleMs`. It is copied into one buffer of `max` bytes as it arrives, so
 * neither a copy nor a trickle of tiny chunks holds more than was reserved:
 * the declared length, or for a chunked body the route's largest.
 */
export async function readWhole(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
  max: number,
  idleMs: number,
): Promise<Uint8Array | null> {
  if (body === null) return null;
  const reader = body.getReader();
  const stop = () => {
    reader.cancel(signal.reason).catch(() => {});
  };
  signal.throwIfAborted();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const whole = new Uint8Array(max);
    let total = 0;
    for (;;) {
      stallDueAt.set(body, performance.now() + idleMs);
      const next = await arrivingWithin(reader.read(), idleMs);
      signal.throwIfAborted();
      if (next.done) break;
      if (total + next.value.byteLength > max) {
        // Bun would otherwise go on taking the rest off the socket.
        reader.cancel().catch(() => {});
        throw new BodyTooLargeError();
      }
      whole.set(next.value, total);
      total += next.value.byteLength;
    }
    return whole.subarray(0, total);
  } catch (error) {
    if (error instanceof BodyStalledError) reader.cancel().catch(() => {});
    throw error;
  } finally {
    stallDueAt.delete(body);
    signal.removeEventListener("abort", stop);
  }
}
