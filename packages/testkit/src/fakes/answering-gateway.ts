/**
 * Stands where a worker's gateway calls arrive, for a worker run as a process
 * of its own: `answer` gets each call's route under `/internal/worker`.
 */
export function createAnsweringGateway(
  answer: (path: string) => Response | Promise<Response>,
) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) =>
      answer(new URL(request.url).pathname.replace("/internal/worker", "")),
  });
  return {
    origin: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
}
