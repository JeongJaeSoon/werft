import { afterEach, describe, expect, test } from "bun:test";
import type { TCPSocketListener } from "bun";
import { createProxyLogger } from "./logger.ts";
import { type EgressProxyServer, startEgressProxy } from "./proxy.ts";

type Upstream = {
  listener: TCPSocketListener<{ buffer: string }>;
  /** Connections the upstream accepted. */
  opened(): number;
};

/**
 * An HTTP/1.1 upstream that answers every request head on a connection and
 * counts connections. `after` runs once an answer is written.
 */
function startUpstream(
  answer: (path: string) => string,
  after: (socket: { end(): void }) => void = () => undefined,
): Upstream {
  let opened = 0;
  const listener = Bun.listen<{ buffer: string }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        opened += 1;
        socket.data = { buffer: "" };
      },
      data(socket, chunk) {
        socket.data.buffer += new TextDecoder().decode(chunk);
        for (;;) {
          const end = socket.data.buffer.indexOf("\r\n\r\n");
          if (end < 0) return;
          const head = socket.data.buffer.slice(0, end);
          socket.data.buffer = socket.data.buffer.slice(end + 4);
          socket.write(answer(head.split(" ")[1] ?? ""));
          after(socket);
        }
      },
    },
  });
  return { listener, opened: () => opened };
}

const ok = (path: string): string =>
  `HTTP/1.1 200 OK\r\nconnection: keep-alive\r\ncontent-length: ${path.length}\r\n\r\n${path}`;

describe("upstream connection reuse", () => {
  const stops: Array<() => void> = [];
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
  });

  async function proxyTo(upstream: Upstream): Promise<EgressProxyServer> {
    stops.push(() => upstream.listener.stop(true));
    const proxy = await startEgressProxy({
      // The upstream listens on loopback, which a proxy holds as its own.
      selfAddresses: () => [],
      logger: createProxyLogger("error", () => undefined),
      policy: {
        allow: [],
        allowPrivate: [{ host: "api.test", port: upstream.listener.port }],
      },
      port: 0,
      resolve: async () => ["127.0.0.1"],
    });
    stops.push(() => proxy.stop());
    return proxy;
  }

  /** One request on a fresh client connection, as a worker's heartbeat. */
  async function get(
    proxy: EgressProxyServer,
    upstream: Upstream,
    path: string,
  ): Promise<string> {
    const response = await fetch(
      `http://api.test:${upstream.listener.port}${path}`,
      { keepalive: false, proxy: `http://127.0.0.1:${proxy.port}` },
    );
    return `${response.status} ${await response.text()}`;
  }

  test("requests to one upstream share far fewer connections than requests", async () => {
    const upstream = startUpstream(ok);
    const proxy = await proxyTo(upstream);
    const answers: string[] = [];
    for (let i = 0; i < 20; i += 1) {
      answers.push(await get(proxy, upstream, `/beat/${i}`));
    }
    expect(answers).toEqual(
      Array.from({ length: 20 }, (_, i) => `200 /beat/${i}`),
    );
    expect(upstream.opened()).toBeLessThanOrEqual(2);
  });

  test("a kept connection the upstream closed while idle is dialled afresh", async () => {
    // Closes each connection a moment after its answer, without saying so.
    const upstream = startUpstream(ok, (socket) => {
      setTimeout(() => socket.end(), 20);
    });
    const proxy = await proxyTo(upstream);
    expect(await get(proxy, upstream, "/one")).toBe("200 /one");
    await Bun.sleep(100);
    expect(await get(proxy, upstream, "/two")).toBe("200 /two");
    expect(upstream.opened()).toBe(2);
  });

  test("an upstream that does not say keep-alive, as an API from before it said so, is dialled for every request", async () => {
    const upstream = startUpstream(
      (path) =>
        `HTTP/1.1 200 OK\r\ncontent-length: ${path.length}\r\n\r\n${path}`,
    );
    const proxy = await proxyTo(upstream);
    for (let i = 0; i < 5; i += 1) {
      expect(await get(proxy, upstream, `/beat/${i}`)).toBe(`200 /beat/${i}`);
    }
    expect(upstream.opened()).toBe(5);
  });

  test("an answer that says connection: close leaves nothing to reuse", async () => {
    const upstream = startUpstream(
      (path) =>
        `HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length: ${path.length}\r\n\r\n${path}`,
      (socket) => socket.end(),
    );
    const proxy = await proxyTo(upstream);
    expect(await get(proxy, upstream, "/one")).toBe("200 /one");
    expect(await get(proxy, upstream, "/two")).toBe("200 /two");
    expect(upstream.opened()).toBe(2);
  });

  test("bytes an idle upstream sends close its connection", async () => {
    // A second answer nobody asked for, written after the first.
    const upstream = startUpstream(ok, (socket) => {
      setTimeout(() => (socket as unknown as Bun.Socket).write(ok("/x")), 20);
    });
    const proxy = await proxyTo(upstream);
    expect(await get(proxy, upstream, "/one")).toBe("200 /one");
    await Bun.sleep(100);
    expect(await get(proxy, upstream, "/two")).toBe("200 /two");
    expect(upstream.opened()).toBe(2);
  });
});
