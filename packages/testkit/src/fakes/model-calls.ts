/**
 * The two servers on either side of a model call through the egress proxy: a
 * provider giving `answers` in turn, the last one for every call after, and a
 * control host that grants every call and keeps what it is told of each.
 */
export function startModelCallFakes(options: {
  answers: Array<() => Response | Promise<Response>>;
  /** Beside the upstream, what every grant says. */
  grant: Record<string, unknown>;
  /** The provider as the grant names it. */
  upstreamHost: string;
  /** The credential the grant carries, made by the test. */
  credential: string;
  /** Where the grant points in place of the provider. */
  upstreamPort?: number | undefined;
  /** What the control host answers a call's record with; 200 when unset. */
  takes?: (() => Response | Promise<Response>) | undefined;
}) {
  const { answers, takes } = options;
  const calls: Array<Record<string, unknown> & { exchange_id: string }> = [];
  const bearers: string[] = [];
  const money: string[] = [];
  let asked = 0;
  const listen = (fetch: (request: Request) => Response | Promise<Response>) =>
    Bun.serve({ hostname: "127.0.0.1", port: 0, fetch });
  const provider = listen(async (request) => {
    await request.text();
    const answer = answers[Math.min(asked++, answers.length - 1)];
    return answer?.() ?? new Response(null, { status: 500 });
  });
  const port = options.upstreamPort ?? provider.port ?? 0;
  const controlHost = listen(async (request) => {
    const path = new URL(request.url).pathname;
    const text = await request.text();
    if (path === "/model-calls") {
      bearers.push(request.headers.get("authorization") ?? "");
      calls.push(JSON.parse(text));
      return (await takes?.()) ?? Response.json({});
    }
    if (path === "/usage") {
      money.push("usage");
      return Response.json({});
    }
    if (path === "/exchanges") {
      money.push(JSON.parse(text).op);
      return Response.json({ state: "open" }, { status: 201 });
    }
    return Response.json({
      ...options.grant,
      upstream: {
        url: `http://${options.upstreamHost}:${port}`,
        headers: [["x-api-key", options.credential]],
      },
    });
  });
  return {
    url: `http://127.0.0.1:${controlHost.port}`,
    port,
    /** Every record told, a repeated one again. */
    calls,
    bearers,
    /** What the usage report and the exchange ledger were told, in order. */
    money,
    stop: () => {
      provider.stop(true);
      controlHost.stop(true);
    },
  };
}
