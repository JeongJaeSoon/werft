/** A server over HTTP that takes every request and answers none. */
export function startFakeSilentServer(): {
  url: string;
  /** Settles once it was asked for something. */
  asked: Promise<void>;
  stop(): void;
} {
  const asked = Promise.withResolvers<void>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch() {
      asked.resolve();
      return new Promise<Response>(() => {});
    },
  });
  return {
    url: server.url.href,
    asked: asked.promise,
    stop: () => void server.stop(true),
  };
}
