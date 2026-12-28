/**
 * The API as the egress proxy asks it (authorizations, the exchange ledger,
 * the calls it serves itself), which `down` closes and `up` opens again on
 * the same port. `answer` gives each authorization.
 */
export function startRestartingApi(answer: () => Response | Promise<Response>) {
  const seen = {
    asked: [] as Array<{ purpose: string; exchangeId: string | null }>,
    ledger: [] as Array<{ op: string; exchange_id: string }>,
    /** Calls the API serves itself: a built-in MCP server's, a push. */
    served: [] as string[],
    ledgerDown: false,
    /** Ledger calls answered with a 500 while `ledgerDown`. */
    ledgerRefused: 0,
  };
  const listen = (port: number) =>
    Bun.serve({
      hostname: "127.0.0.1",
      port,
      async fetch(request) {
        const { pathname } = new URL(request.url);
        if (pathname === "/authorize") {
          const { purpose } = (await request.json()) as { purpose: string };
          const exchangeId = request.headers.get("x-werft-exchange-id");
          seen.asked.push({ purpose, exchangeId });
          return answer();
        }
        if (pathname === "/exchanges") {
          if (seen.ledgerDown) {
            seen.ledgerRefused += 1;
            return new Response("down", { status: 500 });
          }
          seen.ledger.push((await request.json()) as (typeof seen.ledger)[0]);
          return Response.json({ state: "open" }, { status: 201 });
        }
        if (pathname === "/usage") return Response.json({});
        seen.served.push(`${request.method} ${pathname}`);
        await request.arrayBuffer();
        return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
      },
    });
  let server = listen(0);
  const port = server.port ?? 0;
  return {
    ...seen,
    seen,
    url: `http://127.0.0.1:${port}`,
    down: () => server.stop(true),
    up: () => {
      server = listen(port);
    },
    stop: () => server.stop(true),
  };
}

/** An upstream that says which requests reached it, and answers as a model. */
export function startCountingUpstream() {
  const hits: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      await request.arrayBuffer();
      hits.push(`${request.method} ${new URL(request.url).pathname}`);
      return Response.json({ usage: { input_tokens: 1, output_tokens: 1 } });
    },
  });
  return { hits, port: server.port ?? 0, stop: () => server.stop(true) };
}
