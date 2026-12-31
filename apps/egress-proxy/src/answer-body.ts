/**
 * A credential route answer's body on its way to the worker (credential.ts).
 *
 * Bun writes an answer's head together with the first bytes of its body, and
 * cuts the connection when a body's stream fails. A body that fails before
 * its first chunk would so reach the worker as a reset with no status at
 * all, which is why the first chunk is waited for before the answer is
 * handed to Bun: until then a failure can still be answered as one. Not
 * with the unreached mark, though: the upstream's head did come.
 */

import type { UsageMeter } from "./usage.ts";

/**
 * A body that frees its slot once it ends, errors or is cancelled, handed
 * over once its first chunk has come. Rejects, the slot left to the caller,
 * when it fails before that; an upstream's body fails when its exchange
 * ends. A failure after it errors the stream, which cuts the worker's
 * connection.
 */
export async function tracked(
  body: ReadableStream<Uint8Array> | null,
  done: () => void,
): Promise<ReadableStream<Uint8Array> | null> {
  if (body === null) {
    done();
    return null;
  }
  const reader = body.getReader();
  const first = await reader.read();
  if (first.done) done();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (first.done) controller.close();
      else controller.enqueue(first.value);
    },
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          done();
          controller.close();
          return;
        }
        controller.enqueue(next.value);
      } catch (error) {
        done();
        controller.error(error);
      }
    },
    cancel(reason) {
      done();
      return reader.cancel(reason);
    },
  });
}

/** How reading a body ended: `cut` is by its exchange's end or its reader. */
export type BodyEnd = "whole" | "failed" | "cut";

/**
 * A body read through `meter`, which is settled once however the exchange ends:
 * the body in full, broken or cancelled, or the exchange cut, which is all a
 * worker that hung up leaves behind (Bun neither reads nor cancels the body
 * after that, ). A cut stream was still billed for what the upstream had done.
 */
export function metered<Body extends ReadableStream<Uint8Array> | null>(
  body: Body,
  meter: Pick<UsageMeter, "observe">,
  ended: AbortSignal,
  settle: (read: BodyEnd) => void,
): Body | ReadableStream<Uint8Array> {
  let settled = false;
  const done = (read: BodyEnd) => {
    if (settled) return;
    settled = true;
    ended.removeEventListener("abort", cut);
    settle(read);
  };
  const cut = () => done("cut");
  if (body === null || ended.aborted) {
    done(ended.aborted ? "cut" : "whole");
    if (body === null) return body;
  }
  ended.addEventListener("abort", cut);
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          done("whole");
          controller.close();
          return;
        }
        meter.observe(next.value);
        controller.enqueue(next.value);
      } catch (error) {
        done("failed");
        controller.error(error);
      }
    },
    cancel(reason) {
      cut();
      return reader.cancel(reason);
    },
  });
}
