/**
 * Stands where a worker's gateway calls arrive and answers every one with a
 * 503 in the gateway's error envelope, carrying `code`.
 */
export function createRefusingGateway(code: string) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json(
        { error: { code, message: "refused", retryable: true } },
        { status: 503 },
      ),
  });
  return { port: Number(server.port), stop: () => server.stop(true) };
}
