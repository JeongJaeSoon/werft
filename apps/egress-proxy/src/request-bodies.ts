/** Credential route request bodies: whose room they are held in, and how they are read. */
import { readFileSync } from "node:fs";
import type { EgressPurpose } from "./credential.ts";
import type { ProxyLogger } from "./logger.ts";

/**
 * Request body bytes all routes that are neither the object store nor a
 * model call (MCP, repository, packages, judgment) together may hold. Their
 * own room: an object store upload answered 503 ends a checkpoint after a
 * few tries, and a model call is answered for model calls' bytes alone.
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
 * Measured on Linux (oven/bun:1.3.14, VmRSS): the most resident memory per
 * body byte held across four runs. The working is in infra/compose.core.yml.
 */
const RSS_PER_BODY_BYTE = 2.02;

/**
 * What all the forward proxy's queues together may hold when the
 * container's memory is not known, and the most they are given when it is.
 */
export const QUEUE_ROOM_MIB = 2048;

/** Response queues 64 + Bun itself 256. */
const BESIDE_QUEUES_MIB = 64 + 256;

/** Response queues, forward proxy queues and Bun itself. */
const BESIDE_BODIES_MIB = BESIDE_QUEUES_MIB + QUEUE_ROOM_MIB;

/** One connection's two queues at their floors (proxy.ts): never less. */
const QUEUE_ROOM_FLOOR_MIB = 8;

/**
 * Memory the solved rooms leave untaken: a forward queue can run tens of MiB
 * past its 4 MiB in one read event (infra/compose.core.yml), and several at
 * once would otherwise meet the OOM killer. Only the solving takes it off;
 * `fits` does not.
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

/**
 * Each room in MiB, solved from the container's memory:
 * rooms x 2.02 + 2368 MiB + 512 MiB headroom < memory, shared 4:4:1 as the
 * defaults are, each at least its largest single body. `given` (the env)
 * wins. `fits` is false when the rooms take more than the memory leaves for
 * them, headroom not counted.
 */
export function bodyRoomsFor(
  memoryMib: number | null,
  given: Partial<Record<BodyRoom, number>>,
): { rooms: Record<BodyRoom, number>; fits: boolean } {
  const spare =
    memoryMib === null
      ? null
      : (memoryMib - BESIDE_BODIES_MIB - BODY_ROOM_HEADROOM_MIB) /
        RSS_PER_BODY_BYTE;
  const solved = (room: BodyRoom, parts: number) =>
    spare === null
      ? DEFAULT_BODY_ROOM_MIB[room]
      : Math.max(BODY_ROOM_FLOOR_MIB[room], Math.floor((spare * parts) / 9));
  const rooms = {
    stored: given.stored ?? solved("stored", 4),
    called: given.called ?? solved("called", 4),
    other: given.other ?? solved("other", 1),
  };
  const bodies = rooms.stored + rooms.called + rooms.other;
  const fits =
    memoryMib === null ||
    bodies * RSS_PER_BODY_BYTE + BESIDE_BODIES_MIB <= memoryMib;
  return { rooms, fits };
}

/**
 * What all the forward proxy's queues together may hold, in MiB: the 2048
 * the body rooms are solved beside, or what the container's memory leaves
 * once the rooms (none without credential routes), the response queues
 * and Bun are taken, where that is less. As for `fits`, the headroom is not
 * counted. The forward proxy counts what its queues hold rather than how
 * many connections it has: a connection at rest holds nothing.
 */
export function queueRoomMibFor(
  memoryMib: number | null,
  rooms: Record<BodyRoom, number> | null,
): number {
  if (memoryMib === null) return QUEUE_ROOM_MIB;
  const bodies = rooms === null ? 0 : rooms.stored + rooms.called + rooms.other;
  const left = memoryMib - bodies * RSS_PER_BODY_BYTE - BESIDE_QUEUES_MIB;
  return Math.max(
    QUEUE_ROOM_FLOOR_MIB,
    Math.min(QUEUE_ROOM_MIB, Math.floor(left)),
  );
}

/** `bodyRoomsFor`, with the startup log lines it calls for. */
export function bodyRoomsAtStart(
  memoryMib: number | null,
  given: Partial<Record<BodyRoom, number>>,
  logger: ProxyLogger,
): Record<BodyRoom, number> {
  const { rooms, fits } = bodyRoomsFor(memoryMib, given);
  const roomFields = {
    memoryMib,
    objectStoreMib: rooms.stored,
    modelMib: rooms.called,
    otherMib: rooms.other,
  };
  logger.info("Request body rooms set from container memory", roomFields);
  if (!fits) {
    logger.warn(
      "Request body rooms take more than the container memory leaves for them; bodies piling up may run the proxy out of memory",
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
  return rooms;
}

const ROOM_FIELD: Readonly<Record<BodyRoom, string>> = {
  stored: "objectStoreMib",
  called: "modelMib",
  other: "otherMib",
};

/** One request's bytes in its room: grown as a chunked body arrives, freed once. */
export type HeldBody = {
  /** False, holding nothing more, when `bytes` do not fit; negative gives back. */
  grow(bytes: number): boolean;
  release(): void;
};

/** Reserves `bytes` in the purpose's room, or null when they do not fit. */
export function createHeldBodies(
  rooms: Record<BodyRoom, number>,
): (bytes: number, purpose: EgressPurpose) => HeldBody | null {
  const held: Record<BodyRoom, number> = { stored: 0, called: 0, other: 0 };
  return (bytes, purpose) => {
    const room = bodyRoomOf(purpose);
    let mine = 0;
    let released = false;
    const grow = (more: number) => {
      if (released || held[room] + more > rooms[room]) return false;
      held[room] += more;
      mine += more;
      return true;
    };
    if (!grow(bytes)) return null;
    return {
      grow,
      release: () => {
        if (released) return;
        released = true;
        held[room] -= mine;
      },
    };
  };
}

export class BodyTooLargeError extends Error {}

/** A request body that sent nothing for as long as a request may be held. */
export class BodyStalledError extends Error {}

/** A chunked body whose bytes, as they arrived, no longer fit its room. */
export class BodyCrowdedError extends Error {}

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

/** What a chunked body is copied into while its length is not yet known. */
const BLOCK_BYTES = 64 * 1024;

/**
 * The request body, all of it in hand before the upstream is dialled, given
 * up the moment `signal` fires, it passes `max` or it sends nothing for
 * `idleMs`. A body of known length is copied into one buffer of the
 * reserved size as it arrives, so neither a copy nor a trickle of tiny
 * chunks holds more than the reservation. A chunked one (`held` given)
 * reserves as it arrives instead: block by block, and the whole once more
 * for the moment it is gathered, so what it holds is always reserved, and
 * it is crowded out only by bytes that came.
 */
export async function readWhole(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
  max: number,
  idleMs: number,
  held?: HeldBody,
): Promise<Uint8Array | null> {
  if (body === null) return null;
  const reader = body.getReader();
  const stop = () => {
    reader.cancel(signal.reason).catch(() => {});
  };
  signal.throwIfAborted();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const whole = held === undefined ? new Uint8Array(max) : null;
    const blocks: Uint8Array[] = [];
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
      if (whole !== null) whole.set(next.value, total);
      else if (!intoBlocks(blocks, next.value, total, held)) {
        reader.cancel().catch(() => {});
        throw new BodyCrowdedError();
      }
      total += next.value.byteLength;
    }
    if (whole !== null) return whole.subarray(0, total);
    if (!held?.grow(total)) throw new BodyCrowdedError();
    const gathered = new Uint8Array(total);
    blocks.forEach((block, n) => {
      gathered.set(block.subarray(0, total - n * BLOCK_BYTES), n * BLOCK_BYTES);
    });
    held.grow(-blocks.length * BLOCK_BYTES);
    return gathered;
  } catch (error) {
    if (error instanceof BodyStalledError) reader.cancel().catch(() => {});
    throw error;
  } finally {
    stallDueAt.delete(body);
    signal.removeEventListener("abort", stop);
  }
}

/** Copies `chunk` on after `total` bytes, reserving each block it opens. */
function intoBlocks(
  blocks: Uint8Array[],
  chunk: Uint8Array,
  total: number,
  held: HeldBody | undefined,
): boolean {
  for (let at = 0; at < chunk.byteLength; ) {
    const filled = (total + at) % BLOCK_BYTES;
    if (filled === 0) {
      if (!held?.grow(BLOCK_BYTES)) return false;
      blocks.push(new Uint8Array(BLOCK_BYTES));
    }
    const n = Math.min(chunk.byteLength - at, BLOCK_BYTES - filled);
    blocks.at(-1)?.set(chunk.subarray(at, at + n), filled);
    at += n;
  }
  return true;
}
