/**
 * `fetch` served behind a proxy that goes while an answer passes it: all but
 * the last bytes of the answer reach the caller, then its connection is cut.
 */
export function serveThroughCuttingProxy(
  fetch: (request: Request) => Response | Promise<Response>,
): { url: string; stop: () => Promise<void> } {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch });
  const proxy = Bun.listen<{ up?: Bun.Socket }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      async open(down) {
        down.data = {};
        down.pause();
        down.data.up = await Bun.connect({
          hostname: "127.0.0.1",
          port: server.port as number,
          socket: {
            data(up, answer) {
              down.write(answer.subarray(0, answer.length - 20));
              down.flush();
              down.terminate();
              up.end();
            },
          },
        });
        down.resume();
      },
      data(down, asked) {
        down.data.up?.write(asked);
      },
    },
  });
  return {
    url: `http://127.0.0.1:${proxy.port}`,
    async stop() {
      proxy.stop(true);
      await server.stop(true);
    },
  };
}
