/**
 * A telemetry receiver that gives every request the same answer, or is gone
 * when there is none to give, and how many times it was asked.
 */
export async function startFakeTelemetryRelay(
  answer: (() => Response | Promise<Response>) | null,
): Promise<{ url: string; asked(): number; stop(): void }> {
  let asked = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: () => {
      asked += 1;
      return answer?.() ?? new Response();
    },
  });
  const url = server.url.origin;
  if (answer === null) await server.stop(true);
  return {
    url,
    asked: () => asked,
    stop: () => void server.stop(true),
  };
}
