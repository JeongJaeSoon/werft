/**
 * The two servers behind a stopping egress proxy: an upstream whose answers
 * stay open until told to end, and an authorizer that counts what it is told.
 */

/** An upstream whose answers stay open until `finish`. */
export function startHeldUpstream(
  options: {
    tls?: { cert: string; key: string };
    answer?: () => Response;
  } = {},
) {
  const finishers: Array<() => void> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 30,
    ...(options.tls ? { tls: options.tls } : {}),
    fetch: (request) =>
      options.answer?.() ??
      (new URL(request.url).pathname.endsWith("/short")
        ? new Response("short")
        : new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("first,"));
                finishers.push(() => {
                  controller.enqueue(new TextEncoder().encode("last"));
                  controller.close();
                });
              },
            }),
          )),
  });
  return {
    port: server.port ?? 0,
    finish: () => {
      for (const finish of finishers.splice(0)) finish();
    },
    stop: () => void server.stop(true),
  };
}

/** Grants `upstream` to every call until `end`. */
export function startDrainAuthorizer(upstreamUrl: string) {
  let ended = false;
  let released = 0;
  let counted = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/private-deny") {
        return new Response("no", { status: 404 });
      }
      if (path === "/exchanges") {
        const { op } = (await request.json()) as { op?: string };
        if (op === "release") {
          // Slow enough that a stop which does not wait for it would be seen.
          await Bun.sleep(100);
          released += 1;
        }
        return Response.json({ state: "open" }, { status: 201 });
      }
      if (path === "/usage") {
        await Bun.sleep(100);
        counted += 1;
        return Response.json({});
      }
      if (ended) return new Response("ended", { status: 403 });
      return Response.json({
        session_id: "sess-1",
        attempt_id: "att-1",
        upstream: { url: upstreamUrl, headers: [] },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    end: () => {
      ended = true;
    },
    released: () => released,
    counted: () => counted,
    stop: () => void server.stop(true),
  };
}
