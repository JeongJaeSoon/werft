/**
 * The web read route: one page, read for the API. The request names no
 * address; the authorizer's grant carries the one its token stands for, with
 * the few headers it is asked with. A redirect is handed back, not followed:
 * where it leads is the API's to judge.
 */
export const WEB_READ_PATH = "/web-read";

/** From admission to the last byte: shorter than the first regrant, which a spent token would lose. */
export const WEB_READ_TIMEOUT_MS = 20_000;

/** A longer page ends here, with no word that it was cut. */
export const MAX_WEB_READ_BYTES = 5 * 1024 * 1024;

/**
 * The status the address itself answered. Set on nothing else, so an answer
 * without it is this proxy's own, or one from before the route.
 */
export const WEB_READ_STATUS_HEADER = "x-werft-web-read-status";

/** A URL's location at its longest; a longer one is not handed back. */
const MAX_LOCATION_LENGTH = 8 * 1024;

/** The body up to `max` bytes; the rest is not taken from the upstream. */
function upTo(
  body: ReadableStream<Uint8Array>,
  max: number,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let left = max;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) return controller.close();
      controller.enqueue(value.subarray(0, left));
      left -= value.byteLength;
      if (left > 0) return;
      controller.close();
      await reader.cancel().catch(() => {});
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

/** What the API is handed of the address's answer. */
export async function webReadAnswer(
  response: Response,
  max = MAX_WEB_READ_BYTES,
): Promise<Response> {
  const headers = new Headers({
    [WEB_READ_STATUS_HEADER]: String(response.status),
  });
  const encoding = response.headers.get("content-encoding");
  if (encoding !== null) headers.set("x-werft-web-read-encoding", encoding);
  const type = response.headers.get("content-type");
  // Never as the answer's own type: nothing on the way may act on it.
  if (type !== null) headers.set("x-werft-web-read-type", type);
  headers.set("content-type", "application/octet-stream");
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (location !== null && location.length <= MAX_LOCATION_LENGTH) {
      headers.set("x-werft-web-read-location", location);
    }
    return new Response(null, { headers });
  }
  return new Response(
    response.body === null ? null : upTo(response.body, max),
    { headers },
  );
}
