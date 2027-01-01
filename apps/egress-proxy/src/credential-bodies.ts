import type { UpstreamBody } from "@werft-ai/system/upstream-http";
import {
  MAX_OBJECT_BODY_BYTES,
  MAX_REQUEST_BODY_BYTES,
  PUSH_BODY_HELD_BYTES,
} from "./credential-constants.ts";
import type { EgressGrant } from "./credential-grant.ts";
import {
  type CredentialRoute,
  MAX_LFS_BATCH_ANSWER_BYTES,
} from "./credential-route.ts";
import { arrivingWithin, BodyStalledError } from "./request-bodies.ts";

/** `work`, or the signal's reason if it fires first: a hung lookup too. */
export function untilEnded<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * What an admitted request may make Bun hold: its declared length, or for a
 * body sent chunked the route's largest, taken whole at once: reserved as
 * it arrived, half-read bodies could share a room out and each wait on the
 * others. An object store body has to declare its length, since that length
 * is what the authorizer signs. A push may be of any size, since no more of it
 * than PUSH_BODY_HELD_BYTES is held at a time.
 */
export function bodyReservation(
  headers: Headers,
  { purpose, push }: Pick<CredentialRoute, "purpose" | "push">,
): { bytes: number } | { refused: 411 | 413 } {
  const cap = push
    ? Number.MAX_SAFE_INTEGER
    : purpose === "object_store"
      ? MAX_OBJECT_BODY_BYTES
      : MAX_REQUEST_BODY_BYTES;
  const held = push ? PUSH_BODY_HELD_BYTES : cap;
  const declared = declaredLength(headers);
  if (declared === null) {
    return purpose === "object_store" ? { refused: 411 } : { bytes: held };
  }
  return Number.isSafeInteger(declared) && declared >= 0 && declared <= cap
    ? { bytes: Math.min(declared, held) }
    : { refused: 413 };
}

/** Null for a body sent chunked. */
function declaredLength(headers: Headers): number | null {
  return headers.has("transfer-encoding")
    ? null
    : Number(headers.get("content-length") ?? "0");
}

/** A push's body, streamed to the API as the client frames it. */
export function pushBody(
  streamed: ReadableStream<Uint8Array> | null,
  headers: Headers,
): UpstreamBody {
  return streamed && { stream: streamed, length: declaredLength(headers) };
}

/**
 * An object store PUT's body, streamed upstream at the length the authorizer
 * signed. Bun already holds the worker to the length it declared, and the
 * authorizer signed that same declaration; the upstream client checks the
 * stream against it again as it writes.
 */
export function objectBody(
  streamed: ReadableStream<Uint8Array> | null,
  grant: EgressGrant,
): UpstreamBody {
  const declared = grant.headers.find(([name]) => name === "content-length");
  if (declared === undefined || streamed === null) return null;
  return { stream: streamed, length: Number(declared[1]) };
}

/**
 * A request body taken off the request as it arrives, from admission on and
 * whatever the pace of what reads the stream. Bun holds what a client sent
 * either way, inside the reservation made for it; taken this way, a gap
 * between chunks is the client's own silence, and it is seen while the
 * authorizer is asked, a name is looked up or a write upstream is not
 * draining. `stalled` hears of a gap of `idleMs`, the first counted from
 * now. The stream fails when `signal` fires, which is how a stall that ends
 * the exchange reaches whoever reads it.
 */
export function arrivingBody(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
  idleMs: number,
  stalled: (error: BodyStalledError) => void,
): ReadableStream<Uint8Array> | null {
  if (body === null) return null;
  const reader = body.getReader();
  let over = false;
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const stop = () => {
        over = true;
        reader.cancel(signal.reason).catch(() => {});
        controller.error(signal.reason);
      };
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      (async () => {
        try {
          for (;;) {
            const next = await arrivingWithin(reader.read(), idleMs);
            if (over) return;
            if (next.done) return controller.close();
            controller.enqueue(next.value);
          }
        } catch (error) {
          if (over) return;
          if (!(error instanceof BodyStalledError)) {
            return controller.error(error);
          }
          // Ends the exchange, and through `signal` this stream. Unless the
          // upstream has answered: then the rest is no longer waited on, and
          // the stream fails here, which only stops the upload.
          stalled(error);
          if (over) return;
          over = true;
          reader.cancel(error).catch(() => {});
          controller.error(error);
        } finally {
          signal.removeEventListener("abort", stop);
        }
        // The stream had ended another way already.
      })().catch(() => {});
    },
    cancel(reason) {
      over = true;
      return reader.cancel(reason);
    },
  });
}

/**
 * A request body taken off the request only as fast as the stream is read, so
 * that one larger than memory passes through: what is not read stays on the
 * client's side of the socket. `stalled` hears of a client that sends nothing
 * for `idleMs` while it is being read, never of a reader that takes its time.
 */
export function pulledBody(
  body: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
  idleMs: number,
  stalled: (error: BodyStalledError) => void,
): ReadableStream<Uint8Array> | null {
  if (body === null) return null;
  const reader = body.getReader();
  let over = false;
  let stop = () => {};
  const end = () => {
    over = true;
    signal.removeEventListener("abort", stop);
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        stop = () => {
          end();
          reader.cancel(signal.reason).catch(() => {});
          controller.error(signal.reason);
        };
        if (signal.aborted) return stop();
        signal.addEventListener("abort", stop, { once: true });
      },
      async pull(controller) {
        try {
          const next = await arrivingWithin(reader.read(), idleMs);
          if (over) return;
          if (!next.done) return controller.enqueue(next.value);
          end();
          controller.close();
        } catch (error) {
          if (error instanceof BodyStalledError) stalled(error);
          if (over) return;
          end();
          reader.cancel(error).catch(() => {});
          controller.error(error);
        }
      },
      cancel(reason) {
        end();
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

const S3_ERROR_CODES: Record<number, string> = {
  401: "InvalidAccessKeyId",
  403: "AccessDenied",
  409: "AccessDenied",
  413: "EntityTooLarge",
  502: "BadGateway",
  503: "ServiceUnavailable",
};

/**
 * A refusal an S3 client can read: its SDK reports the code as the error's
 * name (`AccessDenied`), and retries the ones S3 itself would have it retry.
 */
export function s3Error(status: number, message: string): Response {
  const code = S3_ERROR_CODES[status] ?? "InternalError";
  const escaped = message.replace(
    /[<>&]/g,
    (char) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" })[char] ?? char,
  );
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${escaped}</Message></Error>\n`,
    { status, headers: { "content-type": "application/xml" } },
  );
}

/** A batch answer's JSON; null for one too large, encoded or not JSON. */
export async function lfsAnswer(response: Response): Promise<unknown> {
  const encoding = response.headers.get("content-encoding");
  if (encoding !== null && encoding.toLowerCase() !== "identity") {
    await response.body?.cancel();
    return null;
  }
  const body = await readAtMost(response, MAX_LFS_BATCH_ANSWER_BYTES);
  if (body === null) return null;
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
}

/** A body of at most `max` bytes; null for one that is larger or breaks off. */
export async function readAtMost(
  response: Response,
  max: number,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const body = await readWhole(response, max);
  return typeof body === "string" ? null : body;
}

/** A body of at most `max` bytes, or why it was not read to its end. */
export async function readWhole(
  response: Response,
  max: number,
): Promise<Uint8Array<ArrayBuffer> | "too_large" | "cut_off"> {
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > max) {
        await reader.cancel();
        return "too_large";
      }
      chunks.push(next.value);
    }
  } catch {
    return "cut_off";
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}
