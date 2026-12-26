/**
 * An upstream that reads a body of any size to its end and then answers
 * "taken". `started` settles at the first bytes, before the body has ended.
 */
export function startReadingUpstream() {
  let read = 0;
  const started = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: Number.MAX_SAFE_INTEGER,
    async fetch(request) {
      for await (const part of request.body ?? []) {
        read += part.byteLength;
        started.resolve();
      }
      return new Response("taken");
    },
  });
  return {
    url: server.url.href,
    started: started.promise,
    bytesRead: () => read,
    stop: () => server.stop(true),
  };
}
