const ABANDONED = Symbol("abandoned");

export type Collected = { bytes: Uint8Array; overflowed: boolean };

/**
 * Reads a pipe up to `limit` bytes. Without `onOverflow` the rest is drained
 * and dropped, so the writer never blocks on a full pipe; with it, reading
 * stops and the writer is expected to be killed. Reading also stops once
 * `abandon` settles, whoever still holds the pipe.
 */
export async function collect(
  stream: ReadableStream<Uint8Array>,
  limit: number,
  abandon: Promise<void>,
  onOverflow?: () => void,
): Promise<Collected> {
  const chunks: Uint8Array[] = [];
  let held = 0;
  let overflowed = false;
  const reader = stream.getReader();
  const abandoned = abandon.then(() => ABANDONED);
  for (;;) {
    const next = await Promise.race([reader.read(), abandoned]);
    if (typeof next === "symbol") {
      await reader.cancel().catch(() => undefined);
      break;
    }
    const { done, value } = next;
    if (done) break;
    if (overflowed) continue;
    if (held + value.byteLength > limit) {
      overflowed = true;
      const room = limit - held;
      if (room > 0) chunks.push(value.subarray(0, room));
      held = limit;
      if (onOverflow !== undefined) {
        onOverflow();
        await reader.cancel().catch(() => undefined);
        break;
      }
      continue;
    }
    chunks.push(value);
    held += value.byteLength;
  }
  const bytes = new Uint8Array(held);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, overflowed };
}

/**
 * The last `limit` bytes of a pipe, as whole lines: once anything has been
 * dropped the first, partial line goes too, so no cut lands inside a URL or
 * credential the redaction would then no longer recognise.
 */
export async function collectTail(
  stream: ReadableStream<Uint8Array>,
  limit: number,
  abandon: Promise<void>,
  heard?: () => void,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  let held = 0;
  // The byte just before what is kept, once anything has been dropped.
  let before: number | undefined;
  const reader = stream.getReader();
  const abandoned = abandon.then(() => ABANDONED);
  for (;;) {
    const next = await Promise.race([reader.read(), abandoned]);
    if (typeof next === "symbol") {
      await reader.cancel().catch(() => undefined);
      break;
    }
    const { done, value } = next;
    if (done) break;
    heard?.();
    chunks.push(value);
    held += value.byteLength;
    while (
      chunks.length > 1 &&
      held - (chunks[0] as Uint8Array).byteLength >= limit
    ) {
      const gone = chunks.shift() as Uint8Array;
      held -= gone.byteLength;
      before = gone.at(-1);
    }
  }
  const bytes = new Uint8Array(held);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let kept = bytes;
  if (held > limit) {
    kept = bytes.subarray(held - limit);
    before = bytes[held - limit - 1];
  }
  if (before !== undefined && before !== 0x0a) {
    const newline = kept.indexOf(0x0a);
    kept =
      newline < 0 ? kept.subarray(kept.byteLength) : kept.subarray(newline + 1);
  }
  return new TextDecoder().decode(kept);
}
