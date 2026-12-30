import { afterEach, describe, expect, test } from "bun:test";
import type { TCPSocketListener } from "bun";
import { createProxyLogger } from "./logger.ts";
import { type EgressProxyServer, startEgressProxy } from "./proxy.ts";
import { type Lane, resendable } from "./proxy-state.ts";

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

  /** `asGateway`: the upstream is the control API the proxy is told of. */
  async function proxyTo(
    upstream: Upstream,
    asGateway = false,
  ): Promise<EgressProxyServer> {
    stops.push(() => upstream.listener.stop(true));
    const port = upstream.listener.port;
    const proxy = await startEgressProxy({
      // The upstream listens on loopback, which a proxy holds as its own.
      selfAddresses: () => [],
      logger: createProxyLogger("error", () => undefined),
      policy: { allow: [], allowPrivate: [{ host: "api.test", port }] },
      port: 0,
      resolve: async () => ["127.0.0.1"],
      ...(asGateway ? { gateway: { host: "api.test", port } } : {}),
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

  /**
   * An upstream that answers one request on a connection, saying keep-alive,
   * and ends the connection at its next request without reading it: what a
   * Bun server that has stopped listening does to a kept connection.
   */
  function endingKeptAtNextRequest(): Upstream & { seen: string[] } {
    let opened = 0;
    const seen: string[] = [];
    const served = new WeakSet<object>();
    const listener = Bun.listen<{ buffer: string }>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          opened += 1;
          socket.data = { buffer: "" };
        },
        data(socket, chunk) {
          if (served.has(socket)) {
            socket.end();
            return;
          }
          socket.data.buffer += new TextDecoder().decode(chunk);
          const end = socket.data.buffer.indexOf("\r\n\r\n");
          if (end < 0) return;
          const head = socket.data.buffer.slice(0, end);
          const body = socket.data.buffer.slice(end + 4);
          const length = Number(/content-length: (\d+)/i.exec(head)?.[1] ?? 0);
          if (body.length < length) return;
          served.add(socket);
          seen.push(`${head.split(" ")[1]} ${body.length}`);
          socket.write(ok(`${body.length}`));
        },
      },
    });
    return { listener, opened: () => opened, seen };
  }

  async function send(
    proxy: EgressProxyServer,
    upstream: Upstream,
    method: string,
    path: string,
    body?: string,
  ): Promise<string> {
    const response = await fetch(
      `http://api.test:${upstream.listener.port}${path}`,
      {
        method,
        ...(body === undefined ? {} : { body }),
        keepalive: false,
        proxy: `http://127.0.0.1:${proxy.port}`,
      },
    );
    return `${response.status} ${(await response.text()).trim()}`;
  }

  const unanswered = expect.stringMatching(
    /^502 .*"code":"address_unreached".*"next":"check_first"/,
  );

  test("a PUT to the control API sent down a kept connection its upstream ends unread is sent again, body and all, down a new connection", async () => {
    const upstream = endingKeptAtNextRequest();
    const proxy = await proxyTo(upstream, true);
    expect(await send(proxy, upstream, "PUT", "/one", "poll")).toBe("200 4");
    expect(await send(proxy, upstream, "PUT", "/two", "again")).toBe("200 5");
    expect(upstream.seen).toEqual(["/one 4", "/two 5"]);
    expect(upstream.opened()).toBe(2);
  });

  test("a POST to the control API that meets such a connection is not sent again: it is answered 502, and the one after it is dialled afresh", async () => {
    const upstream = endingKeptAtNextRequest();
    const proxy = await proxyTo(upstream, true);
    expect(await send(proxy, upstream, "POST", "/one", "poll")).toBe("200 4");
    expect(await send(proxy, upstream, "POST", "/two", "poll")).toEqual(
      unanswered,
    );
    expect(await send(proxy, upstream, "POST", "/three", "poll")).toBe("200 4");
    expect(upstream.seen).toEqual(["/one 4", "/three 4"]);
    expect(upstream.opened()).toBe(2);
  });

  test("a GET to any other destination that meets such a connection is not sent again either", async () => {
    const upstream = endingKeptAtNextRequest();
    const proxy = await proxyTo(upstream);
    expect(await send(proxy, upstream, "GET", "/one")).toBe("200 0");
    expect(await send(proxy, upstream, "GET", "/two")).toEqual(unanswered);
    expect(upstream.seen).toEqual(["/one 0"]);
  });

  test("a PUT to the control API larger than a head that meets such a connection is answered 502, and the one after it is dialled afresh", async () => {
    const upstream = endingKeptAtNextRequest();
    const proxy = await proxyTo(upstream, true);
    expect(await send(proxy, upstream, "PUT", "/one", "poll")).toBe("200 4");
    expect(
      await send(proxy, upstream, "PUT", "/large", "x".repeat(32 * 1024)),
    ).toEqual(unanswered);
    expect(await send(proxy, upstream, "PUT", "/three", "poll")).toBe("200 4");
    expect(upstream.seen).toEqual(["/one 4", "/three 4"]);
    expect(upstream.opened()).toBe(2);
  });

  test("only GET, HEAD, PUT, DELETE and OPTIONS to the control API may be sent again", () => {
    const methods = [
      "GET",
      "HEAD",
      "PUT",
      "DELETE",
      "OPTIONS",
      "POST",
      "PATCH",
    ];
    const allowed = (lane: Lane) =>
      methods.filter((method) => resendable(`${method} /x HTTP/1.1`, lane));
    expect(allowed("control")).toEqual([
      "GET",
      "HEAD",
      "PUT",
      "DELETE",
      "OPTIONS",
    ]);
    expect(allowed("work")).toEqual([]);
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
