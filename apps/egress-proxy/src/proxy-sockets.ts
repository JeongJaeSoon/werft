/**
 * The forward proxy's hold on its sockets: stopping and starting a socket's
 * reading, and the queue of what a slow peer has not taken yet (proxy.ts).
 */
import type { Socket } from "bun";

export type Queue = { bytes: number; chunks: Uint8Array[] };

/**
 * Bun's TCP sockets stop and restart reading at runtime — the peer then sees
 * TCP backpressure instead of this process buffering — but `bun-types` only
 * declares it on WebSocket, so the cast lives here rather than at four call
 * sites.
 *
 * ponytail: a hand-written declaration of someone else's API, verified
 * against Bun 1.3.11. Delete it the moment `bun-types` carries `pause` and
 * `resume` on `Socket`; if a Bun upgrade ever drops them, the proxy would
 * buffer without limit, so `a client that stops reading is dropped` is the
 * test that has to stay green.
 */
type SocketReader = { pause(): boolean; resume(): boolean };

function reader(socket: Socket<never> | Socket<unknown>): SocketReader {
  return socket as unknown as SocketReader;
}

/**
 * The sockets this proxy is not reading, by its own account, because Bun's
 * does not hold: a write that comes back short turns the socket's reading
 * back on, and `pause()` on a socket Bun still counts as paused does nothing
 * (Bun 1.3.14, macOS and Linux). A peer that sends while it is being sent to
 * would otherwise fill its queue without end. Bun 1.4.5 keeps a paused
 * socket paused; this and the second half of `write` go when the pin moves.
 *
 * A stop takes hold between read events, not inside one: Bun 1.3.14 reads
 * on while reads come back full, paused or not, so a fast peer can put a
 * queue past its floor by one event's reads rather than by one read.
 */
const stopped = new WeakSet<object>();

export function stopReading(socket: Socket<never> | Socket<unknown>): void {
  stopped.add(socket);
  reader(socket).pause();
}

export function startReading(socket: Socket<never> | Socket<unknown>): void {
  stopped.delete(socket);
  reader(socket).resume();
}

/**
 * Hands the socket what it takes of `bytes`. A socket this proxy had
 * stopped reading is stopped again after a short write, the one write that
 * undoes it, and the resume is what makes Bun act on the pause. Not after a
 * whole write: the resume also asks for a drain, which a socket with room
 * answers at once, every time.
 */
function write(target: Socket<unknown>, bytes: Uint8Array): number {
  // A closed socket reports -1, which must not be read as an offset.
  const written = Math.max(0, target.write(bytes));
  if (written < bytes.byteLength && stopped.has(target)) {
    reader(target).resume();
    reader(target).pause();
  }
  return written;
}

/** false once the queue is past the cap, which the caller answers by pausing. */
export function push(
  target: Socket<unknown>,
  queue: Queue,
  chunk: Uint8Array,
  max: number,
): boolean {
  let remainder = chunk;
  if (queue.chunks.length === 0) {
    const written = write(target, chunk);
    if (written >= chunk.byteLength) return true;
    remainder = chunk.subarray(written);
  }
  queue.chunks.push(remainder);
  queue.bytes += remainder.byteLength;
  return queue.bytes <= max;
}

export function flush(target: Socket<unknown>, queue: Queue): void {
  while (queue.chunks.length > 0) {
    const head = queue.chunks[0];
    if (head === undefined) return;
    const written = write(target, head);
    if (written === 0) return;
    queue.bytes -= written;
    if (written < head.byteLength) {
      queue.chunks[0] = head.subarray(written);
      return;
    }
    queue.chunks.shift();
  }
}

export function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(left.byteLength + right.byteLength);
  out.set(left, 0);
  out.set(right, left.byteLength);
  return out;
}
