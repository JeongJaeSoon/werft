/** Credential route request bodies: whose room they are held in, and how they are read. */
import type { EgressPurpose } from "./credential.ts";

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
