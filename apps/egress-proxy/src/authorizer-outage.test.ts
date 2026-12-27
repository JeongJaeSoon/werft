import { afterEach, describe, expect, test } from "bun:test";
import { createOutages, throughOutage } from "./authorizer-outage.ts";
import { startCredentialProxy } from "./credential.ts";
import type { ProxyLogger } from "./logger.ts";

const silent: ProxyLogger = { debug() {}, error() {}, info() {}, warn() {} };
const workerToken = crypto.randomUUID();
const authorizerToken = crypto.randomUUID();
const servers: Array<{ stop(force?: boolean): unknown }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

async function until(done: () => boolean, ms = 3_000): Promise<void> {
  const by = performance.now() + ms;
  while (!done()) {
    if (performance.now() > by) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

type Asked = { purpose: string; exchangeId: string | null };

/** The API's authorizer listener, which `down` closes and `up` opens again on its port. */
function api(answer: () => Response | Promise<Response>) {
  const seen = {
    asked: [] as Asked[],
    ledger: [] as Array<{ op: string; exchange_id: string }>,
    /** Calls the API serves itself: a built-in MCP server's, a push. */
    served: [] as string[],
    ledgerDown: false,
  };
  const listen = (port: number) => {
    const server = Bun.serve({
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
          if (seen.ledgerDown) return new Response("down", { status: 500 });
          seen.ledger.push((await request.json()) as (typeof seen.ledger)[0]);
          return Response.json({ state: "open" }, { status: 201 });
        }
        if (pathname === "/usage") return Response.json({});
        seen.served.push(`${request.method} ${pathname}`);
        await request.arrayBuffer();
        return Response.json({ jsonrpc: "2.0", id: 1, result: {} });
      },
    });
    servers.push(server);
    return server;
  };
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
  };
}

function upstream() {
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
  servers.push(server);
  return { hits, port: server.port ?? 0 };
}

const grantTo = (url: string) => () =>
  Response.json({
    session_id: crypto.randomUUID(),
    attempt_id: crypto.randomUUID(),
    upstream: { url, headers: [] },
  });

function proxyOf(
  authorizerUrl: string,
  upstreamPort: number,
  options: Partial<Parameters<typeof startCredentialProxy>[0]> = {},
) {
  const server = startCredentialProxy({
    authorizer: { url: authorizerUrl, token: authorizerToken },
    hostname: "127.0.0.1",
    logger: silent,
    policy: {
      allow: [],
      allowPrivate: [{ host: "upstream.test", port: upstreamPort }],
    },
    port: 0,
    resolve: async () => ["127.0.0.1"],
    undecidedHold: { ms: 4_000, backoffMs: [20] },
    ...options,
  });
  servers.push(server);
  return server;
}

const bearer = { authorization: `Bearer ${workerToken}` };
const CALL = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "act" },
});
const ROUTES: Record<string, [string, RequestInit]> = {
  model: [
    "/provider/v1/messages",
    {
      method: "POST",
      headers: { "x-api-key": workerToken },
      body: '{"model":"m"}',
    },
  ],
  MCP: [
    "/mcp/fake",
    {
      method: "POST",
      headers: { ...bearer, "content-type": "application/json" },
      body: CALL,
    },
  ],
  git: ["/repository/info/refs?service=git-upload-pack", { headers: bearer }],
  packages: ["/packages/npm/left-pad", { headers: bearer }],
};
const requestOf = (port: number, route: string, init: RequestInit = {}) => {
  const [path, its] = ROUTES[route] as [string, RequestInit];
  return fetch(`http://127.0.0.1:${port}${path}`, { ...its, ...init });
};

describe.each(Object.keys(ROUTES))(
  "the %s route while the API is away",
  (route) => {
    test("waits with nothing sent, and once the API is back and grants it goes out once", async () => {
      const up = upstream();
      const auth = api(grantTo(`http://upstream.test:${up.port}/base`));
      const proxy = proxyOf(auth.url, up.port);
      auth.down();
      const response = requestOf(proxy.port, route);
      await Bun.sleep(300);
      expect(up.hits).toEqual([]);
      auth.up();
      expect((await response).status).toBe(200);
      expect(up.hits).toHaveLength(1);
    });

    test("is refused, with nothing sent, when the API comes back and refuses it", async () => {
      const up = upstream();
      const auth = api(() => new Response("no", { status: 403 }));
      const proxy = proxyOf(auth.url, up.port);
      auth.down();
      const response = requestOf(proxy.port, route);
      await Bun.sleep(100);
      auth.up();
      expect((await response).status).toBe(403);
      expect(auth.asked).toHaveLength(1);
      expect(up.hits).toEqual([]);
    });

    test("a refusal is answered at once, asked for once", async () => {
      const up = upstream();
      const auth = api(() => new Response("no", { status: 403 }));
      const proxy = proxyOf(auth.url, up.port, {
        undecidedHold: { ms: 60_000, backoffMs: [30_000] },
      });
      expect((await requestOf(proxy.port, route)).status).toBe(403);
      expect(auth.asked).toHaveLength(1);
      expect(up.hits).toEqual([]);
    });

    test("the wait ends, says why, and the same request sent again does not start another", async () => {
      const up = upstream();
      const auth = api(grantTo(`http://upstream.test:${up.port}`));
      const proxy = proxyOf(auth.url, up.port, {
        undecidedHold: { ms: 400, backoffMs: [20] },
      });
      auth.down();
      const timed = async () => {
        const from = performance.now();
        const response = await requestOf(proxy.port, route);
        const said = await response.text();
        return { status: response.status, said, ms: performance.now() - from };
      };
      const first = await timed();
      expect(first.status).toBe(503);
      expect(first.said).toStartWith("authorizer_unreachable: ");
      expect(first.ms).toBeGreaterThanOrEqual(390);
      const second = await timed();
      expect(second.status).toBe(503);
      expect(second.ms).toBeLessThan(200);
      expect(up.hits).toEqual([]);
    });
  },
);

test("a request whose caller hangs up while it waits is not asked about again, nor sent", async () => {
  const up = upstream();
  let answer = () => new Response("down", { status: 500 });
  const auth = api(() => answer());
  const proxy = proxyOf(auth.url, up.port);
  const caller = new AbortController();
  const response = requestOf(proxy.port, "model", { signal: caller.signal });
  response.catch(() => {});
  await until(() => auth.asked.length >= 2);
  caller.abort();
  await until(() => proxy.open() === 0);
  answer = grantTo(`http://upstream.test:${up.port}`);
  const asked = auth.asked.length;
  await Bun.sleep(200);
  expect(auth.asked).toHaveLength(asked);
  expect(up.hits).toEqual([]);
});

test("a model call whose grant was made and its answer lost is asked for under the same exchange, and sent once", async () => {
  const up = upstream();
  const granted = grantTo(`http://upstream.test:${up.port}`);
  let lost = false;
  const auth = api(async () => {
    if (lost) return granted();
    lost = true;
    // The body ends short of its length: made, and never read whole.
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"session_id":'));
          setTimeout(() => controller.error(new Error("gone")), 20);
        },
      }),
    );
  });
  const proxy = proxyOf(auth.url, up.port);
  expect((await requestOf(proxy.port, "model")).status).toBe(200);
  const exchanges = auth.asked.map(({ exchangeId }) => exchangeId);
  expect(exchanges).toHaveLength(2);
  expect(exchanges[0]).not.toBeNull();
  expect(exchanges[1]).toBe(exchanges[0] ?? "");
  expect(up.hits).toHaveLength(1);
});

describe("the API goes away between a model call's grant and its ledger entry", () => {
  test("the call waits, is granted anew, and goes out once under one entry", async () => {
    const up = upstream();
    const auth = api(grantTo(`http://upstream.test:${up.port}`));
    auth.seen.ledgerDown = true;
    const proxy = proxyOf(auth.url, up.port);
    const response = requestOf(proxy.port, "model");
    await until(() => auth.asked.length === 1);
    await Bun.sleep(200);
    expect(up.hits).toEqual([]);
    auth.seen.ledgerDown = false;
    expect((await response).status).toBe(200);
    expect(auth.asked).toHaveLength(2);
    expect(auth.ledger.filter(({ op }) => op === "open")).toHaveLength(1);
    expect(up.hits).toHaveLength(1);
  });

  test("refused when it is granted anew, it is not sent and gives its entry back", async () => {
    const up = upstream();
    let answer = grantTo(`http://upstream.test:${up.port}`);
    const auth = api(() => answer());
    auth.seen.ledgerDown = true;
    const proxy = proxyOf(auth.url, up.port);
    const response = requestOf(proxy.port, "model");
    await until(() => auth.asked.length === 1);
    answer = () => new Response("no", { status: 403 });
    auth.seen.ledgerDown = false;
    expect((await response).status).toBe(403);
    await until(() => auth.ledger.length === 2);
    expect(auth.ledger.map(({ op }) => op)).toEqual(["open", "release"]);
    expect(up.hits).toEqual([]);
  });
});

/** What the API serves itself, on a grant that names a path of its own. */
const OWN: Record<string, { path: string; url: string; init: RequestInit }> = {
  "a built-in tool call": {
    path: "/mcp/github",
    url: "/mcp/github",
    init: {
      method: "POST",
      headers: { ...bearer, "content-type": "application/json" },
      body: CALL,
    },
  },
  "a push": {
    path: "/repository/git-receive-pack",
    url: `/git-push/${crypto.randomUUID()}`,
    init: { method: "POST", headers: bearer, body: "0000" },
  },
};

describe.each(Object.entries(OWN))(
  "%s granted just before the API goes away",
  (_, own) => {
    /** The API goes at the first lookup, between the grant and the dial. */
    const goingAway = (answer: () => Response) => {
      const auth = api(answer);
      let looked = false;
      const proxy = proxyOf(auth.url, 1, {
        undecidedHold: { ms: 10_000, backoffMs: [20] },
        resolve: async () => {
          if (!looked) {
            looked = true;
            auth.down();
          }
          return ["127.0.0.1"];
        },
      });
      const send = () =>
        fetch(`http://127.0.0.1:${proxy.port}${own.path}`, own.init);
      return { auth, send };
    };

    test("longer than it is dialled again for, it goes on a new grant, once", async () => {
      const { auth, send } = goingAway(grantTo(own.url));
      const response = send();
      await Bun.sleep(3_500);
      auth.up();
      expect((await response).status).toBe(200);
      expect(auth.asked).toHaveLength(2);
      expect(auth.served).toHaveLength(1);
    }, 15_000);

    test("refused when it is asked for again, it never reaches the API", async () => {
      let answer = grantTo(own.url);
      const { auth, send } = goingAway(() => answer());
      const response = send();
      await Bun.sleep(3_500);
      answer = () => new Response("no", { status: 403 });
      auth.up();
      expect((await response).status).toBe(403);
      expect(auth.served).toEqual([]);
    }, 15_000);
  },
);

describe("an outage's hold", () => {
  test("is one for all an asker asks in it, another asker's its own, and a later outage's anew", () => {
    let now = 1_000;
    const outages = createOutages(75_000, () => now);
    expect(outages.unanswered("one", 1_000)).toBe(75_000);
    now = 21_000;
    // A request of its own, first asked for only now.
    expect(outages.unanswered("one", 21_000)).toBe(55_000);
    expect(outages.unanswered("other", 21_000)).toBe(75_000);
    now = 52_000;
    expect(outages.unanswered("one", 52_000)).toBe(75_000);
    outages.answered("one");
    now = 53_000;
    expect(outages.unanswered("one", 53_000)).toBe(75_000);
  });

  test("ends for a request that alone gets no answer while others of its asker do", async () => {
    const outages = createOutages(300);
    const others = setInterval(() => outages.answered("one"), 5);
    let asked = 0;
    const from = performance.now();
    const { answer, waited } = await throughOutage(
      async () => {
        asked += 1;
        return null;
      },
      (said) => said === null,
      {
        outages,
        asker: "one",
        backoffMs: [20],
        sleep: Bun.sleep,
        ended: () => performance.now() - from > 3_000,
      },
    );
    clearInterval(others);
    expect({ answer, waited }).toEqual({ answer: null, waited: true });
    expect(asked).toBeGreaterThan(1);
    expect(performance.now() - from).toBeLessThan(2_000);
  });
});
