import { afterEach, describe, expect, test } from "bun:test";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";
import type { EgressResolver } from "./policy.ts";
import { type EgressProxyServer, startEgressProxy } from "./proxy.ts";

// What reaches this proxy's own two listeners when one of its addresses is
// taken for a server: a workspace MCP server registered at it, or a
// destination a worker names. Neither listener serves such a request, on
// whatever network the address is.

const silent = createProxyLogger("error", () => undefined);
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Sends `text` as it is and returns the head of what comes back. */
function raw(port: number, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let heard = "";
    const timer = setTimeout(() => resolve(heard), 2_000);
    const done = () => {
      clearTimeout(timer);
      resolve(heard);
    };
    Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(socket) {
          socket.write(text);
        },
        data(socket, chunk) {
          heard += new TextDecoder().decode(chunk);
          if (heard.includes("\r\n\r\n")) {
            socket.end();
            done();
          }
        },
        close: done,
        error(_socket, error) {
          clearTimeout(timer);
          reject(error);
        },
      },
    }).catch(reject);
  });
}

const statusOf = (head: string) => head.slice(0, head.indexOf("\r\n"));

/** A forward proxy whose every dial is written down and fails. */
async function forward(options: {
  selfAddresses?: () => readonly string[];
  allowPrivate: { host: string; port: number }[];
  resolve?: EgressResolver;
  /** Run when a dial is made, before it fails. */
  onDial?: (destination: string) => void;
}): Promise<{ proxy: EgressProxyServer; dialled: string[] }> {
  const dialled: string[] = [];
  const proxy = await startEgressProxy({
    hostname: "127.0.0.1",
    logger: silent,
    policy: { allow: [], allowPrivate: options.allowPrivate },
    port: 0,
    connect: async ({ hostname, port }) => {
      dialled.push(`${hostname}:${port}`);
      options.onDial?.(`${hostname}:${port}`);
      throw new Error("nothing listens in this test");
    },
    ...(options.resolve === undefined ? {} : { resolve: options.resolve }),
    ...(options.selfAddresses === undefined
      ? {}
      : { selfAddresses: options.selfAddresses }),
  });
  cleanups.push(() => proxy.stop());
  return { proxy, dialled };
}

describe("the forward listener", () => {
  test("a request in origin form, as an MCP client sends one, is a 400 and nothing is dialled", async () => {
    const { proxy, dialled } = await forward({
      selfAddresses: () => [],
      allowPrivate: [{ host: "127.0.0.1", port: 3129 }],
    });
    for (const head of [
      "POST /mcp HTTP/1.1\r\nhost: 10.244.46.3:3128\r\ncontent-type: application/json\r\ncontent-length: 2\r\n\r\n{}",
      "GET /mcp HTTP/1.1\r\nhost: 10.244.46.3:3128\r\naccept: text/event-stream\r\n\r\n",
      "GET /.well-known/oauth-protected-resource HTTP/1.1\r\nhost: egress-proxy:3128\r\n\r\n",
      "POST / HTTP/1.1\r\nhost: 127.0.0.1:3129\r\ncontent-length: 0\r\n\r\n",
    ]) {
      const answer = await raw(proxy.port, head);
      expect([head.split(" HTTP")[0], statusOf(answer)]).toEqual([
        head.split(" HTTP")[0],
        "HTTP/1.1 400 Bad Request",
      ]);
      expect(answer).toContain("only absolute-form requests are proxied");
    }
    expect(dialled).toEqual([]);
  });

  const SELF = [
    "127.0.0.1",
    "::1",
    "172.30.0.6",
    "10.244.46.3",
    "fd24:2469::3",
  ];
  const resolve: EgressResolver = async (host) => {
    switch (host) {
      // Names an operator listed, or a worker's own, that answer with one
      // of this proxy's addresses.
      case "self.test":
        return ["10.244.46.3"];
      case "half.test":
        return ["10.244.46.10", "172.30.0.6"];
      case "mapped.test":
        return ["::ffff:10.244.46.3"];
      case "six.test":
        return ["FD24:2469:0:0:0:0:0:3"];
      case "local.test":
        return ["127.0.0.1"];
      case "outside.test":
        return ["10.244.46.10"];
      default:
        // The OS resolver answers an address literal with itself.
        return [host];
    }
  };
  const LISTED = [
    "10.244.46.3",
    "172.30.0.6",
    "127.0.0.1",
    "::1",
    "fd24:2469::3",
    "self.test",
    "half.test",
    "mapped.test",
    "six.test",
    "local.test",
    "outside.test",
  ].flatMap((host) => [3128, 3129].map((port) => ({ host, port })));

  test("a destination that is one of this proxy's own addresses is refused whatever the lists say", async () => {
    const { proxy, dialled } = await forward({
      selfAddresses: () => SELF,
      allowPrivate: LISTED,
      resolve,
    });
    for (const host of [
      "10.244.46.3",
      "172.30.0.6",
      "127.0.0.1",
      "[::1]",
      "[fd24:2469::3]",
      "self.test",
      "half.test",
      "mapped.test",
      "six.test",
      "local.test",
    ]) {
      for (const port of [3128, 3129]) {
        for (const head of [
          `POST http://${host}:${port}/mcp/github HTTP/1.1\r\nhost: ${host}:${port}\r\ncontent-length: 2\r\n\r\n{}`,
          `CONNECT ${host}:${port} HTTP/1.1\r\nhost: ${host}:${port}\r\n\r\n`,
        ]) {
          const answer = await raw(proxy.port, head);
          expect([head.split(" HTTP")[0], statusOf(answer)]).toEqual([
            head.split(" HTTP")[0],
            "HTTP/1.1 403 Blocked by Werft",
          ]);
        }
      }
    }
    expect(dialled).toEqual([]);
    // The lists are live: a listed host on the same network is dialled.
    await raw(
      proxy.port,
      "GET http://outside.test:3129/mcp HTTP/1.1\r\nhost: outside.test:3129\r\n\r\n",
    );
    expect(dialled).toEqual(["10.244.46.10:3129"]);
  });

  test("the refusal says the destination is this proxy, and is not reported as one to list", async () => {
    const reported: unknown[] = [];
    const proxy = await startEgressProxy({
      hostname: "127.0.0.1",
      logger: silent,
      policy: { allow: [], allowPrivate: [{ host: "self.test", port: 3129 }] },
      port: 0,
      resolve,
      selfAddresses: () => SELF,
      reportDenial: (denial) => reported.push(denial),
    });
    cleanups.push(() => proxy.stop());
    const answer = await raw(
      proxy.port,
      "GET http://self.test:3129/mcp HTTP/1.1\r\nhost: self.test:3129\r\nproxy-authorization: Basic d2VyZnQ6d2VkX3g=\r\n\r\n",
    );
    expect(statusOf(answer)).toBe("HTTP/1.1 403 Blocked by Werft");
    expect(answer).toContain('"code":"address_reserved"');
    expect(reported).toEqual([]);
  });

  test("the addresses are read at every dispatch: one taken after the start is refused", async () => {
    const own = ["172.30.0.6"];
    const { proxy, dialled } = await forward({
      selfAddresses: () => own,
      allowPrivate: LISTED,
      resolve,
    });
    const head =
      "GET http://10.244.46.3:3129/mcp HTTP/1.1\r\nhost: 10.244.46.3:3129\r\n\r\n";
    await raw(proxy.port, head);
    expect(dialled).toEqual(["10.244.46.3:3129"]);
    // The proxy is attached to another network.
    own.push("10.244.46.3");
    expect(statusOf(await raw(proxy.port, head))).toBe(
      "HTTP/1.1 403 Blocked by Werft",
    );
    expect(dialled).toEqual(["10.244.46.3:3129"]);
  });

  test("with a loopback interface every loopback address is the proxy's own, not only the one the interface is given as", async () => {
    const listed = ["127.0.0.2", "127.8.9.10", "loop.test", "10.244.46.10"].map(
      (host) => ({ host, port: 3129 }),
    );
    const names: EgressResolver = async (host) =>
      host === "loop.test" ? ["127.0.0.53"] : [host];
    const withLoopback = await forward({
      selfAddresses: () => ["127.0.0.1", "172.30.0.6"],
      allowPrivate: listed,
      resolve: names,
    });
    for (const host of ["127.0.0.2", "127.8.9.10", "loop.test"]) {
      for (const head of [
        `GET http://${host}:3129/mcp HTTP/1.1\r\nhost: ${host}:3129\r\n\r\n`,
        `CONNECT ${host}:3129 HTTP/1.1\r\nhost: ${host}:3129\r\n\r\n`,
      ]) {
        expect([
          head.split(" HTTP")[0],
          statusOf(await raw(withLoopback.proxy.port, head)),
        ]).toEqual([head.split(" HTTP")[0], "HTTP/1.1 403 Blocked by Werft"]);
      }
    }
    expect(withLoopback.dialled).toEqual([]);
    await raw(
      withLoopback.proxy.port,
      "GET http://10.244.46.10:3129/mcp HTTP/1.1\r\nhost: 10.244.46.10:3129\r\n\r\n",
    );
    expect(withLoopback.dialled).toEqual(["10.244.46.10:3129"]);
  });

  test("with its own addresses unreadable nothing is dialled, listed or not", async () => {
    const { proxy, dialled } = await forward({
      selfAddresses: () => {
        throw new Error("uv_interface_addresses");
      },
      allowPrivate: LISTED,
      resolve,
    });
    for (const head of [
      "GET http://outside.test:3129/mcp HTTP/1.1\r\nhost: outside.test:3129\r\n\r\n",
      "CONNECT outside.test:3129 HTTP/1.1\r\nhost: outside.test:3129\r\n\r\n",
    ]) {
      expect([
        head.split(" HTTP")[0],
        statusOf(await raw(proxy.port, head)),
      ]).toEqual([head.split(" HTTP")[0], "HTTP/1.1 503 Service Unavailable"]);
    }
    expect(dialled).toEqual([]);
  });

  test("its own addresses unreadable right before a dial: that address is not dialled", async () => {
    let broken = false;
    const { proxy, dialled } = await forward({
      selfAddresses: () => {
        if (broken) throw new Error("uv_interface_addresses");
        return ["172.30.0.6"];
      },
      allowPrivate: [{ host: "two.test", port: 3129 }],
      resolve: async () => ["10.244.46.10", "10.244.46.11"],
      onDial: () => {
        broken = true;
      },
    });
    const answer = await raw(
      proxy.port,
      "GET http://two.test:3129/mcp HTTP/1.1\r\nhost: two.test:3129\r\n\r\n",
    );
    expect(statusOf(answer)).toBe("HTTP/1.1 503 Service Unavailable");
    expect(answer).toContain("retry-after: 1\r\n");
    expect(dialled).toEqual(["10.244.46.10:3129"]);
  });

  test("each address is asked again right before it is dialled: one taken while an earlier one was tried is not", async () => {
    const own = ["172.30.0.6"];
    const { proxy, dialled } = await forward({
      selfAddresses: () => own,
      allowPrivate: [{ host: "two.test", port: 3129 }],
      resolve: async () => ["10.244.46.10", "10.244.46.3"],
      // While the first address is tried, the proxy is attached to a
      // network and given the second.
      onDial: () => {
        own.push("10.244.46.3");
      },
    });
    const answer = await raw(
      proxy.port,
      "GET http://two.test:3129/mcp HTTP/1.1\r\nhost: two.test:3129\r\n\r\n",
    );
    expect(statusOf(answer)).toBe("HTTP/1.1 403 Blocked by Werft");
    expect(answer).toContain('"code":"address_reserved"');
    expect(dialled).toEqual(["10.244.46.10:3129"]);
  });

  test("left to itself it reads the host's interfaces, loopback among them", async () => {
    let heard = 0;
    const sink = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data() {
          heard += 1;
        },
        open() {
          heard += 1;
        },
      },
    });
    cleanups.push(() => sink.stop(true));
    const proxy = await startEgressProxy({
      hostname: "127.0.0.1",
      logger: silent,
      policy: {
        allow: [],
        allowPrivate: [{ host: "127.0.0.1", port: sink.port }],
      },
      port: 0,
    });
    cleanups.push(() => proxy.stop());
    const answer = await raw(
      proxy.port,
      `GET http://127.0.0.1:${sink.port}/mcp HTTP/1.1\r\nhost: 127.0.0.1:${sink.port}\r\n\r\n`,
    );
    expect(statusOf(answer)).toBe("HTTP/1.1 403 Blocked by Werft");
    expect(heard).toBe(0);
  });
});

describe("the credential listener", () => {
  function listeners() {
    const asked: string[] = [];
    const authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        asked.push(new URL(request.url).pathname);
        return new Response("unknown", { status: 401 });
      },
    });
    cleanups.push(() => authorizer.stop(true));
    const credential = startCredentialProxy({
      authorizer: {
        url: `http://127.0.0.1:${authorizer.port}`,
        token: "fixture",
      },
      hostname: "127.0.0.1",
      logger: silent,
      policy: { allow: [], allowPrivate: [] },
      port: 0,
    });
    cleanups.push(() => credential.stop());
    return { asked, origin: `http://127.0.0.1:${credential.port}` };
  }

  test("what an MCP client sends to a server registered at this address has no route: 404, and the authorizer is not asked", async () => {
    const { asked, origin } = listeners();
    for (const [method, path] of [
      ["POST", "/mcp"],
      ["GET", "/mcp"],
      ["DELETE", "/mcp"],
      ["POST", "/"],
      ["GET", "/.well-known/oauth-protected-resource"],
      ["GET", "/.well-known/oauth-authorization-server"],
      ["POST", "/mcp/github/extra"],
      ["POST", "/mcp/github?session=1"],
    ] as const) {
      const response = await fetch(`${origin}${path}`, {
        method,
        headers: {
          // A bearer the registration stored rides along, and changes nothing.
          authorization: "Bearer stored-by-a-workspace",
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      expect([method, path, response.status]).toEqual([method, path, 404]);
      expect(await response.text()).toBe("no such credential route\n");
    }
    expect(asked).toEqual([]);
  });

  test("asked under the authorizer's bearer the listener says the addresses this proxy holds at that moment; an MCP client's bearer gets a 401 and the authorizer is not asked", async () => {
    const asked: string[] = [];
    const authorizer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        asked.push(new URL(request.url).pathname);
        return new Response("unknown", { status: 401 });
      },
    });
    cleanups.push(() => authorizer.stop(true));
    const word = "w".repeat(40);
    const held = ["172.30.0.6", "127.0.0.1"];
    const credential = startCredentialProxy({
      authorizer: { url: `http://127.0.0.1:${authorizer.port}`, token: word },
      hostname: "127.0.0.1",
      logger: silent,
      policy: { allow: [], allowPrivate: [] },
      port: 0,
      selfAddresses: () => held,
    });
    cleanups.push(() => credential.stop());
    const ask = (authorization: string) =>
      fetch(`http://127.0.0.1:${credential.port}/own-addresses`, {
        headers: { authorization },
      });
    // Attached to another network since the start.
    held.push("10.244.46.3");
    const answer = await ask(`Bearer ${word}`);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({
      addresses: ["10.244.46.3", "127.0.0.1", "172.30.0.6"],
    });
    const refused = await ask(`Bearer ${"s".repeat(40)}`);
    expect(refused.status).toBe(401);
    expect(await refused.text()).not.toContain("10.244.46.3");
    expect(asked).toEqual([]);
  });

  test("a route asked for with no egress token is a 401, and the authorizer is not asked", async () => {
    const { asked, origin } = listeners();
    for (const path of ["/mcp/github", "/mcp/werft", "/provider/v1/messages"]) {
      const response = await fetch(`${origin}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect([path, response.status]).toEqual([path, 401]);
      expect(await response.text()).toBe("one egress token is required\n");
    }
    expect(asked).toEqual([]);
  });

  test("a bearer that is no attempt's egress token opens nothing: the authorizer refuses it and no upstream is dialled", async () => {
    const { asked, origin } = listeners();
    const response = await fetch(`${origin}/mcp/github`, {
      method: "POST",
      headers: {
        authorization: "Bearer stored-by-a-workspace",
        "content-type": "application/json",
      },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    });
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect(asked).toEqual(["/authorize"]);
  });
});
