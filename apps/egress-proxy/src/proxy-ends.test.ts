import { afterEach, expect, test } from "bun:test";
import type { ProxyLogger } from "./logger.ts";
import { startEgressProxy } from "./proxy.ts";
import type { EgressProxyOptions } from "./proxy-options.ts";

/** What a client's connection ends as, and what it gives back. */

const stops: Array<() => void> = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

const until = async (done: () => boolean) => {
  const end = Date.now() + 3_000;
  while (!done() && Date.now() < end) await Bun.sleep(5);
};

function upstreamThat(
  data: (
    socket: { write(text: string): number; end(): void },
    text: string,
  ) => void,
) {
  const upstream = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data: (socket, chunk) => data(socket, new TextDecoder().decode(chunk)),
    },
  });
  stops.push(() => upstream.stop(true));
  return upstream;
}

async function proxyWith(
  options: Pick<EgressProxyOptions, "policy" | "connect"> &
    Partial<EgressProxyOptions>,
  line: (message: string) => void = () => {},
) {
  const logger: ProxyLogger = {
    debug: line,
    error: line,
    info: line,
    warn: line,
  };
  const proxy = await startEgressProxy({
    hostname: "127.0.0.1",
    port: 0,
    logger,
    resolve: async () => ["93.184.216.34"],
    selfAddresses: () => [],
    ...options,
  });
  stops.push(() => proxy.stop());
  return proxy;
}

async function client(port: number, text: string) {
  const heard = { text: "", closed: false };
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      open: (opened) => void opened.write(text),
      data(_socket, chunk) {
        heard.text += new TextDecoder().decode(chunk);
      },
      close() {
        heard.closed = true;
      },
    },
  });
  return { socket, heard };
}

test("a tunnel that fails once it was answered is closed, with no second answer in it", async () => {
  const upstream = upstreamThat(() => {});
  const proxy = await proxyWith(
    {
      policy: { allow: [{ host: "listed.test", port: 443 }], allowPrivate: [] },
      connect: ({ socket }) =>
        Bun.connect({ hostname: "127.0.0.1", port: upstream.port, socket }),
    },
    (message) => {
      if (message.startsWith("Dropping a tunnel whose ClientHello"))
        throw new TypeError("could not write the line");
    },
  );
  // Bytes that are no ClientHello, behind the CONNECT in one write.
  const { heard } = await client(
    proxy.port,
    "CONNECT listed.test:443 HTTP/1.1\r\nhost: listed.test:443\r\n\r\nnot a hello",
  );
  await until(() => heard.closed);
  expect(heard).toEqual({
    text: "HTTP/1.1 200 Connection Established\r\n\r\n",
    closed: true,
  });
});

test("a client that leaves while its request is sent again gives its slot back", async () => {
  const request = (path: string) =>
    `GET http://gateway.test${path} HTTP/1.1\r\nhost: gateway.test\r\nconnection: keep-alive\r\n\r\n`;
  const answered = new WeakSet<object>();
  const upstream = upstreamThat((socket, text) => {
    // As a server that stopped listening does to a kept connection.
    if (text.startsWith("GET /again") && answered.has(socket)) {
      socket.end();
      return;
    }
    answered.add(socket);
    socket.write(
      "HTTP/1.1 200 OK\r\nconnection: keep-alive\r\ncontent-length: 2\r\n\r\nok",
    );
  });
  const held = Promise.withResolvers<void>();
  let dialled = 0;
  const gateway = { host: "gateway.test", port: 80 };
  const proxy = await proxyWith({
    policy: { allow: [gateway], allowPrivate: [] },
    gateway,
    maxConnectionsPerClient: 1,
    connect: async ({ socket }) => {
      dialled += 1;
      if (dialled === 2) await held.promise;
      return Bun.connect({
        hostname: "127.0.0.1",
        port: upstream.port,
        socket,
      });
    },
  });
  const leaving = await client(proxy.port, request("/one"));
  await until(() => leaving.heard.text.endsWith("ok"));
  leaving.socket.write(request("/again"));
  await until(() => dialled === 2);
  expect(dialled).toBe(2);
  leaving.socket.terminate();
  await Bun.sleep(50);
  held.resolve();
  const next = await client(proxy.port, request("/two"));
  await until(() => next.heard.text.endsWith("ok"));
  expect(next.heard.text).toStartWith("HTTP/1.1 200 ");
  next.socket.terminate();
});
