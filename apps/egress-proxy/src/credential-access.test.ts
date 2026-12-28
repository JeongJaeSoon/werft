import { afterEach, describe, expect, test } from "bun:test";
import type { AccessKey } from "./access-report.ts";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";

type Count = AccessKey & { requests: number; sent: number; received: number };

/** What was counted, one line per opened exchange's key. */
function counts() {
  const lines = new Map<string, Count>();
  return {
    all: () => [...lines.values()],
    open(key: AccessKey) {
      const id = JSON.stringify(key);
      const line = lines.get(id) ?? {
        ...key,
        requests: 0,
        sent: 0,
        received: 0,
      };
      line.requests += 1;
      lines.set(id, line);
      return {
        sent(bytes: number) {
          line.sent += bytes;
        },
        received(bytes: number) {
          line.received += bytes;
        },
      };
    },
  };
}

describe("what a credential route counts", () => {
  const servers: Array<{ stop(force?: boolean): void }> = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.stop(true);
  });

  function serve(handle: (request: Request) => Response | Promise<Response>) {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handle });
    servers.push(server);
    return server.port ?? 0;
  }

  function proxy(port: number, granted: Record<string, unknown>) {
    const token = crypto.randomUUID();
    const secret = crypto.randomUUID();
    const authorizer = serve(() =>
      Response.json({
        session_id: "session",
        attempt_id: "attempt",
        upstream: { url: `http://upstream.test:${port}/o/docs`, headers: [] },
        ...granted,
      }),
    );
    const access = counts();
    const server = startCredentialProxy({
      access,
      authorizer: { url: `http://127.0.0.1:${authorizer}`, token: secret },
      hostname: "127.0.0.1",
      logger: createProxyLogger("error", () => {}),
      policy: { allow: [], allowPrivate: [{ host: "upstream.test", port }] },
      port: 0,
      resolve: async (host) => (host === "upstream.test" ? ["127.0.0.1"] : []),
    });
    servers.push(server);
    const ask = (path: string, init: RequestInit = {}) =>
      fetch(`http://127.0.0.1:${server.port}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${token}`, ...init.headers },
      });
    return { access, ask, token };
  }

  const repository = { route: "repository", route_ref: "docs" };

  test("a clone's requests, with what went out and what came back", async () => {
    const pack = "p".repeat(300_000);
    const port = serve(async (request) => {
      await request.arrayBuffer();
      return new Response(request.method === "POST" ? pack : "refs");
    });
    const { access, ask, token } = proxy(port, { counted: repository });
    const refs = await ask(
      "/repository/docs/.git/info/refs?service=git-upload-pack",
    );
    expect(await refs.text()).toBe("refs");
    const wants = "w".repeat(100_000);
    const fetched = await ask("/repository/docs/.git/git-upload-pack", {
      method: "POST",
      body: wants,
    });
    expect((await fetched.text()).length).toBe(pack.length);
    expect(access.all()).toEqual([
      {
        token,
        route: "repository",
        routeRef: "docs",
        host: "upstream.test",
        port,
        network: "public",
        requests: 2,
        sent: expect.any(Number),
        received: expect.any(Number),
      },
    ]);
    const line = access.all()[0];
    expect(line?.sent).toBeGreaterThan(wants.length);
    expect(line?.sent).toBeLessThan(wants.length + 2_000);
    expect(line?.received).toBeGreaterThan(pack.length);
    expect(line?.received).toBeLessThan(pack.length + 2_000);
  });

  test("a package's requests, under its registry", async () => {
    const port = serve(() => Response.json({ name: "left-pad" }));
    const { access, ask } = proxy(port, {
      counted: { route: "packages", route_ref: "npm" },
    });
    await (await ask("/packages/npm/left-pad")).text();
    expect(access.all()).toMatchObject([
      {
        route: "packages",
        routeRef: "npm",
        host: "upstream.test",
        requests: 1,
      },
    ]);
  });

  test("nothing for a grant the authorizer keeps no record of, or marks unreadably", async () => {
    const port = serve(() => new Response("refs"));
    for (const counted of [
      undefined,
      "repository",
      { route: "forward", route_ref: "docs" },
      { route: "repository", route_ref: 3 },
    ]) {
      const { access, ask } = proxy(port, { counted });
      const answer = await ask(
        "/repository/docs/.git/info/refs?service=git-upload-pack",
      );
      expect(answer.status).toBe(200);
      expect(access.all()).toEqual([]);
    }
  });

  test("a request that reached no upstream, with no bytes", async () => {
    const closed = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    const port = closed.port ?? 0;
    closed.stop(true);
    const { access, ask } = proxy(port, { counted: repository });
    const answer = await ask(
      "/repository/docs/.git/info/refs?service=git-upload-pack",
    );
    expect(answer.status).toBe(502);
    expect(access.all()).toMatchObject([{ requests: 1, sent: 0, received: 0 }]);
  });
});
