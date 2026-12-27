/** A file over HTTP that never ends, and how many MiB of it were sent. */
export function startFakeEndlessFile(): {
  url: string;
  sentMiB(): number;
  stop(): void;
} {
  let sent = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      new Response(
        new ReadableStream({
          pull(stream) {
            sent += 1;
            stream.enqueue(new Uint8Array(1024 * 1024));
          },
        }),
      ),
  });
  return {
    url: server.url.href,
    sentMiB: () => sent,
    stop: () => void server.stop(true),
  };
}
