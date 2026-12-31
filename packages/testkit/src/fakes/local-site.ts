/** A server of this machine a test answers for, on a port nobody else has. */
export function startLocalSite(
  answer: (request: Request) => Response | Promise<Response>,
  options: { hostname?: string; tls?: { cert: string; key: string } } = {},
): { port: number; stop(): void } {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    ...options,
    fetch: answer,
  });
  return { port: server.port ?? 0, stop: () => void server.stop(true) };
}
