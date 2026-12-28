import type { Context } from "hono";
import type { ApiEnvironment } from "../app.ts";

/**
 * An image whose bytes came from outside: the answer names the format they
 * were checked to be in and lets a browser do nothing with them but draw
 * them. The reader's own browser keeps it and asks again before each use.
 */
export function outsideImage(
  context: Context<ApiEnvironment>,
  image: { bytes: Uint8Array; contentType: string; version: string },
): Response {
  const etag = `"${image.version}"`;
  const headers = {
    "Cache-Control": "private, no-cache",
    ETag: etag,
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
  };
  if (context.req.header("If-None-Match") === etag) {
    return context.body(null, 304, headers);
  }
  return context.body(Uint8Array.from(image.bytes), 200, {
    ...headers,
    "Content-Type": image.contentType,
  });
}
