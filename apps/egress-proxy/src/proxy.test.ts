import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  clientHello,
  EXTENSION_ENCRYPTED_CLIENT_HELLO,
} from "@werft-ai/testkit/tls-client-hello";
import type { TCPSocketListener } from "bun";
import { createProxyLogger } from "./logger.ts";
import { connectionsFor, openFileLimit, TUNNEL_BYTES } from "./open-files.ts";
import type { EgressResolver } from "./policy.ts";
import {
  type EgressProxyServer,
  startEgressProxy,
  systemResolver,
} from "./proxy.ts";

/**
 * The proxy against real sockets, with only DNS faked: the policy has to
 * believe `gateway.test` is 127.0.0.1 for a loopback upstream to stand in
 * for the daemon host.
 */
// The upstreams of these tests listen on loopback, which a proxy holds as
// its own and refuses as a destination.
const noSelf = (): string[] => [];
const BIG = "a".repeat(8 * 1024 * 1024);
const HUGE_LENGTH = 4 * BIG.length;

type EchoState = { pending: Uint8Array | null };

function echoDrain(socket: {
  data: EchoState;
  write(data: Uint8Array): number;
}): void {
  while (socket.data.pending !== null) {
    const written = Math.max(0, socket.write(socket.data.pending));
    if (written >= socket.data.pending.byteLength) {
      socket.data.pending = null;
      return;
    }
    if (written === 0) return;
    socket.data.pending = socket.data.pending.subarray(written);
  }
}

describe("egress proxy", () => {
  let upstream: Bun.Server<undefined>;
  let upstreamPort = 0;
  let other: Bun.Server<undefined>;
  let scripted: TCPSocketListener<{ answered: boolean }>;
  /** Everything `scripted.test` was sent, across connections. */
  let scriptedHeard = "";
  /** Connections to `scripted.test` that have closed. */
  let scriptedClosed = 0;
  let echo: TCPSocketListener<EchoState>;
  /** Every byte the sink upstream ever received, across connections. */
  let sunk = 0;
  let sink: TCPSocketListener<undefined>;
  let proxy: EgressProxyServer;
  const silent = createProxyLogger("error", () => undefined);

  const resolve: EgressResolver = async (host) => {
    switch (host) {
      case "gateway.test":
      case "other.test":
      case "scripted.test":
      case "tunnel.test":
      case "sink.test":
      // The OS resolver answers an address literal with itself.
      case "127.0.0.1":
        return ["127.0.0.1"];
      case "metadata.test":
        return ["169.254.169.254"];
      case "empty.test":
        return [];
      case "public.test":
        // Allowlisted as public, but answers with a private address.
        return ["10.0.0.7"];
      default:
        throw new Error(`no such host ${host}`);
    }
  };

  beforeAll(async () => {
    upstream = Bun.serve({
      fetch: async (request) => {
        const url = new URL(request.url);
        // A body far past a socket's write buffer, so the proxy has to queue
        // and drain rather than write it all in one go.
        if (url.pathname === "/large") return new Response(BIG);
        if (url.pathname === "/huge") return new Response(BIG.repeat(4));
        // Answered after a timer, as the API answers after its database: Bun
        // then leaves the connection open despite the `connection: close`.
        if (url.pathname === "/claim") await Bun.sleep(10);
        if (url.pathname === "/missing") {
          await Bun.sleep(10);
          return new Response("missing", { status: 404 });
        }
        if (url.pathname === "/unauthorized" || url.pathname === "/forbidden") {
          await request.text();
          await Bun.sleep(1);
          return new Response("no", {
            status: url.pathname === "/forbidden" ? 403 : 401,
          });
        }
        return new Response(`upstream ${url.pathname} ${await request.text()}`);
      },
      hostname: "127.0.0.1",
      port: 0,
    });
    upstreamPort = upstream.port ?? 0;
    // A second origin, so a request that lands on the first one shows.
    other = Bun.serve({
      fetch: async (request) =>
        new Response(`other ${new URL(request.url).pathname}`),
      hostname: "127.0.0.1",
      port: 0,
    });
    // Answers every request head with the response its path names, cut into
    // separate writes so the proxy has to put a head back together.
    scripted = Bun.listen<{ answered: boolean }>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        close() {
          scriptedClosed += 1;
        },
        open(socket) {
          socket.data = { answered: false };
        },
        data(socket, chunk) {
          const head = new TextDecoder().decode(chunk);
          scriptedHeard += head;
          // A chunk after the first is a body, or bytes that should never
          // have arrived, unless it starts a request: the proxy reuses an
          // upstream connection for its next request to the same address.
          if (socket.data.answered && !/^[A-Z]+ \/\S* HTTP\//.test(head)) {
            return;
          }
          socket.data.answered = true;
          const path = head.split(" ")[1] ?? "";
          const parts = SCRIPTS[path];
          if (parts === undefined) {
            socket.end();
            return;
          }
          void (async () => {
            for (const part of parts) {
              if (part === END) {
                socket.end();
                return;
              }
              if (part === GATE) {
                await scriptGate.passed;
                continue;
              }
              socket.write(part);
              await Bun.sleep(5);
            }
          })();
        },
      },
    });
    // An echo server that respects backpressure; one that does not would
    // drop bytes under load and make the proxy look like the culprit.
    echo = Bun.listen<EchoState>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(socket, chunk) {
          socket.data.pending = socket.data.pending
            ? concatBytes(socket.data.pending, chunk)
            : chunk;
          echoDrain(socket);
        },
        drain(socket) {
          echoDrain(socket);
        },
        open(socket) {
          socket.data = { pending: null };
        },
      },
    });
    // Counts what arrives so a test can show that nothing did.
    sink = Bun.listen<undefined>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(_socket, chunk) {
          sunk += chunk.byteLength;
        },
      },
    });
    proxy = await startEgressProxy({
      selfAddresses: noSelf,
      logger: silent,
      policy: {
        allow: [{ host: "public.test", port: 443 }],
        allowPrivate: [
          { host: "gateway.test", port: upstreamPort },
          { host: "other.test", port: other.port ?? 0 },
          { host: "scripted.test", port: scripted.port },
          { host: "tunnel.test", port: echo.port },
          { host: "sink.test", port: sink.port },
          { host: "127.0.0.1", port: echo.port },
          { host: "metadata.test", port: 80 },
          { host: "gone.test", port: 80 },
          { host: "empty.test", port: 80 },
        ],
      },
      port: 0,
      resolve,
      // Short, so a test that waits for the upstream's close sees it soon.
      upstreamIdleMs: 100,
    });
  });

  afterAll(async () => {
    proxy.stop();
    echo.stop(true);
    sink.stop(true);
    scripted.stop(true);
    await other.stop(true);
    await upstream.stop(true);
  });

  // . Bun.serve ignores the `connection: close` the proxy forwards
  // whenever its handler answers after an await, so the upstream stays open;
  // a client that reads the response as keep-alive then sends its next
  // request — to any origin — down the same socket, and the proxy used to
  // pipe it to the first upstream. The worker's S3 list after its gateway
  // claim reached the API and failed as an XML parse error.
  /** Runs `testing/pooled-client.ts` against the proxy; one line per request. */
  function pooledClient(...requests: string[]): Promise<string[]> {
    return pooledClientVia(proxy.port, ...requests);
  }

  async function pooledClientVia(
    port: number,
    ...requests: string[]
  ): Promise<string[]> {
    const via = `http://127.0.0.1:${port}`;
    const client = Bun.spawn(
      [
        process.execPath,
        new URL("./testing/pooled-client.ts", import.meta.url).pathname,
        ...requests,
      ],
      {
        env: { ...process.env, HTTP_PROXY: via, http_proxy: via },
        stderr: "pipe",
        stdout: "pipe",
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(client.stdout).text(),
      new Response(client.stderr).text(),
      client.exited,
    ]);
    expect({ code, err }).toEqual({ code: 0, err: "" });
    return out.trim().split("\n");
  }

  test("a client's pooled proxy connection never carries its next request to the last upstream", async () => {
    expect(
      await pooledClient(
        "fetch",
        "POST",
        `http://gateway.test:${upstreamPort}/claim`,
        "http",
        "GET",
        `http://other.test:${other.port}/list`,
      ),
    ).toEqual(["200 upstream /claim x", "200 other /list"]);
  });

  // Bun's node:http keeps a connection after a non-2xx answer even when the
  // head says close: the transcript mirror's PUT after a 404 GET came down
  // the same socket, was discarded, and waited for an answer that never
  // came. The proxy now ends the connection when the answer is complete.
  test("a request sent on a connection after a 404 still gets its own answer", async () => {
    expect(
      await pooledClient(
        "http",
        "GET",
        `http://gateway.test:${upstreamPort}/missing`,
        "http",
        "PUT",
        `http://other.test:${other.port}/part`,
        "http",
        "GET",
        `http://gateway.test:${upstreamPort}/missing`,
        "http",
        "PUT",
        `http://other.test:${other.port}/part`,
      ),
    ).toEqual([
      "404 missing",
      "200 other /part",
      "404 missing",
      "200 other /part",
    ]);
  });

  test("a forwarded response tells the client the connection closes", async () => {
    const talk = await connect(proxy.port);
    talk.send(
      request(
        `GET http://scripted.test:${scripted.port}/keep-alive HTTP/1.1`,
        "host: scripted.test",
      ),
    );
    const response = await talk.waitFor("\r\n\r\nok");
    const head = response.slice(0, response.indexOf("\r\n\r\n")).toLowerCase();
    expect(head).toStartWith("http/1.1 200 ok\r\n");
    expect(head).toContain("\r\nconnection: close");
    expect(head).not.toContain("keep-alive");
    // A header the upstream's own Connection named is hop-by-hop too.
    expect(head).not.toContain("x-hop");
    expect(head).toContain("\r\nx-end-to-end: kept");
    talk.close();
  });

  test("an interim 100 passes as it is and the final head is the one rewritten", async () => {
    const talk = await connect(proxy.port);
    talk.send(
      request(
        `POST http://scripted.test:${scripted.port}/continue HTTP/1.1`,
        "expect: 100-continue",
        "content-length: 0",
      ),
    );
    const response = await talk.waitFor("\r\n\r\ndone");
    expect(response).toStartWith(
      "HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 201 Created\r\n",
    );
    const final = response.slice(response.indexOf("HTTP/1.1 201"));
    expect(final.slice(0, final.indexOf("\r\n\r\n"))).toContain(
      "\r\nconnection: close",
    );
    talk.close();
  });

  test("an upstream that closes inside its response head is a 502, not a torn head", async () => {
    const talk = await connect(proxy.port);
    talk.send(
      request(`GET http://scripted.test:${scripted.port}/torn HTTP/1.1`),
    );
    const response = await talk.waitFor("502");
    expect(response).toStartWith("HTTP/1.1 502 Bad Gateway\r\n");
    expect(response).not.toContain("content-le\r\n");
    expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
  });

  test("nothing a client sends past its request reaches the upstream", async () => {
    const closed = scriptedClosed;
    const talk = await connect(proxy.port);
    // One write: the second request rides in the same segment as the first.
    talk.send(
      request(
        `POST http://scripted.test:${scripted.port}/keep-alive HTTP/1.1`,
        "content-length: 5",
      ) +
        "hello" +
        request(
          `GET http://other.test:${other.port}/stolen HTTP/1.1`,
          "authorization: meant-for-other",
        ),
    );
    await talk.waitFor("\r\n\r\nok");
    // The answer is complete, so the proxy ends both sides itself; by the
    // upstream's close everything it was ever going to be sent has arrived.
    expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
    expect(await waitFor(() => scriptedClosed > closed, 2_000)).toBe(true);
    expect(scriptedHeard).toContain("POST /keep-alive HTTP/1.1");
    expect(scriptedHeard).toContain("hello");
    expect(scriptedHeard).not.toContain("stolen");
    expect(scriptedHeard).not.toContain("meant-for-other");
  });

  test("bytes past a request do not count against the early-byte cap", async () => {
    // A lookup slow enough that everything arrives while still connecting.
    const slow = await startEgressProxy({
      selfAddresses: noSelf,
      logger: silent,
      maxBufferedBytes: 1024,
      policy: {
        allow: [],
        allowPrivate: [{ host: "gateway.test", port: upstreamPort }],
      },
      port: 0,
      resolve: async (host) => {
        await Bun.sleep(100);
        return resolve(host);
      },
    });
    try {
      const talk = await connect(slow.port);
      talk.send(
        request(`GET http://gateway.test:${upstreamPort}/early HTTP/1.1`) +
          "x".repeat(8 * 1024),
      );
      expect(await talk.waitFor("upstream /early")).toContain("HTTP/1.1 200");
      talk.close();
    } finally {
      slow.stop();
    }
  });

  test("a chunked body is forwarded whole and ends where its framing says", async () => {
    const talk = await connect(proxy.port);
    talk.send(
      request(
        `POST http://gateway.test:${upstreamPort}/chunked HTTP/1.1`,
        "transfer-encoding: chunked",
      ),
    );
    talk.send("5\r\nhello\r\n");
    await Bun.sleep(20);
    talk.send(
      "6\r\n world\r\n0\r\n\r\nGET http://other.test/ HTTP/1.1\r\n\r\n",
    );
    const response = await talk.waitFor("upstream /chunked hello world");
    expect(response).toContain("connection: close");
    expect(response).not.toContain("other /");
    talk.close();
  });

  test("an oversized response head is a 502 instead of being buffered", async () => {
    const talk = await connect(proxy.port);
    talk.send(
      request(`GET http://scripted.test:${scripted.port}/huge-head HTTP/1.1`),
    );
    expect(await talk.waitFor("502")).toContain("response head");
    expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
  });

  // Bun's fetch pools the proxy connection whatever the head says and sends
  // its next request before it sees the FIN; on that EOF it fails the
  // request instead of sending it again. So a client that asks to keep the
  // connection gets it kept: one request at a time, each read and judged as
  // if it came on a fresh connection, and each on a fresh upstream.
  describe("a kept client connection", () => {
    const kept = (line: string, ...fields: string[]) =>
      request(line, "connection: keep-alive", ...fields);
    const headOf = (text: string) =>
      text.slice(0, text.indexOf("\r\n\r\n")).toLowerCase();
    const discarded = (warnings: string[]) =>
      warnings.some((line) =>
        line.includes("Discarding bytes sent past the request"),
      );

    /** The handlers the proxy gave one upstream dial, to replay late. */
    type Handlers = {
      close(socket: unknown, error?: Error): void;
      data(socket: unknown, chunk: Uint8Array): void;
      drain(socket: unknown): void;
      error(socket: unknown, error: Error): void;
    };
    type Dial = {
      closed: boolean;
      handlers: Handlers;
      /** The first bytes the upstream sent have reached the proxy. */
      heard: Promise<void>;
      socket: { write(data: Uint8Array): number };
    };

    /**
     * A proxy whose warnings and upstream dials a test can watch. `onDial`
     * runs before the dial reports back to the proxy.
     */
    async function watched(
      allowPrivate: Array<{ host: string; port: number }>,
      {
        maxBufferedBytes,
        onDial,
      }: {
        maxBufferedBytes?: number;
        onDial?: (dial: Dial, index: number) => Promise<void> | void;
      } = {},
    ) {
      const warnings: string[] = [];
      const dials: Dial[] = [];
      const server = await startEgressProxy({
        selfAddresses: noSelf,
        connect: async (options) => {
          const handlers = options.socket;
          let heard = (): void => undefined;
          const dial = {
            closed: false,
            handlers: handlers as unknown as Handlers,
            heard: new Promise<void>((resolve) => {
              heard = resolve;
            }),
          } as Dial;
          const socket = await Bun.connect({
            ...options,
            socket: {
              ...handlers,
              close(peer, error) {
                dial.closed = true;
                handlers.close?.(peer, error);
              },
              data(peer, chunk) {
                heard();
                handlers.data?.(peer, chunk);
              },
            },
          });
          dial.socket = socket as unknown as Dial["socket"];
          await onDial?.(dial, dials.length);
          dials.push(dial);
          return socket;
        },
        logger: createProxyLogger("warn", (line) => warnings.push(line)),
        ...(maxBufferedBytes === undefined ? {} : { maxBufferedBytes }),
        policy: { allow: [], allowPrivate },
        port: 0,
        // Each dial is one exchange here: its close is when the answer ended.
        upstreamIdleMs: 0,
        resolve,
      });
      return { dials, server, warnings };
    }

    test("each request reaches its own upstream and is judged afresh", async () => {
      const talk = await connect(proxy.port);
      talk.send(
        `${kept(
          `POST http://gateway.test:${upstreamPort}/claim HTTP/1.1`,
          "content-length: 2",
        )}hi`,
      );
      expect(headOf(await talk.waitFor("upstream /claim hi"))).not.toContain(
        "connection: close",
      );
      // The next head may arrive in pieces.
      const next = kept(`GET http://other.test:${other.port}/next HTTP/1.1`);
      talk.send(next.slice(0, 20));
      await Bun.sleep(20);
      talk.send(next.slice(20));
      await talk.waitFor("other /next");
      expect(talk.isClosed()).toBe(false);
      // A destination the policy refuses is refused on a kept connection too.
      talk.send(kept("GET http://metadata.test/latest/meta-data/ HTTP/1.1"));
      expect(await talk.waitFor("403")).toContain("metadata");
      expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
    });

    test.each([
      ["both framings", "content-length: 5", "transfer-encoding: chunked"],
      ["two lengths", "content-length: 5", "content-length: 6"],
      ["the same length twice", "content-length: 5", "content-length: 5"],
    ])(
      "a next request with %s is refused and reaches nobody",
      async (_name, one, two) => {
        const talk = await connect(proxy.port);
        talk.send(kept(`GET http://other.test:${other.port}/first HTTP/1.1`));
        await talk.waitFor("other /first");
        talk.send(
          `${kept(
            `POST http://scripted.test:${scripted.port}/two-readings HTTP/1.1`,
            one as string,
            two as string,
          )}hello`,
        );
        expect(await talk.waitFor("400 Bad Request")).toContain(
          "content-length",
        );
        expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
        expect(scriptedHeard).not.toContain("/two-readings");
      },
    );

    test("bytes past the body close the connection and reach nobody", async () => {
      const closed = scriptedClosed;
      const talk = await connect(proxy.port);
      // One write: the next request rides in the same segment as the body.
      talk.send(
        `${kept(
          `POST http://scripted.test:${scripted.port}/keep-alive HTTP/1.1`,
          "content-length: 5",
        )}hello${kept(
          `GET http://scripted.test:${scripted.port}/stolen-leftover HTTP/1.1`,
          "authorization: meant-for-the-next",
        )}`,
      );
      expect(headOf(await talk.waitFor("\r\n\r\nok"))).toContain(
        "\r\nconnection: close",
      );
      expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
      expect(await waitFor(() => scriptedClosed > closed, 2_000)).toBe(true);
      expect(scriptedHeard).toContain("hello");
      expect(scriptedHeard).not.toContain("stolen-leftover");
      expect(scriptedHeard).not.toContain("meant-for-the-next");
    });

    test("a request sent before the answer came is discarded, and the connection closes", async () => {
      const { server, warnings } = await watched([
        { host: "scripted.test", port: scripted.port },
      ]);
      scriptGate = closedGate();
      try {
        const talk = await connect(server.port);
        talk.send(
          kept(`GET http://scripted.test:${scripted.port}/gated-ok HTTP/1.1`),
        );
        expect(
          await waitFor(() => scriptedHeard.includes("GET /gated-ok "), 2_000),
        ).toBe(true);
        talk.send(
          kept(
            `GET http://scripted.test:${scripted.port}/stolen-early HTTP/1.1`,
          ),
        );
        // The answer is held until the proxy has seen the early request.
        expect(await waitFor(() => discarded(warnings), 2_000)).toBe(true);
        scriptGate.open();
        expect(headOf(await talk.waitFor("\r\n\r\nok"))).toContain(
          "\r\nconnection: close",
        );
        expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
        expect(scriptedHeard).not.toContain("stolen-early");
      } finally {
        scriptGate.open();
        server.stop();
      }
    });

    test("a request sent after a kept head but before its body ended is discarded", async () => {
      const { server, warnings } = await watched([
        { host: "scripted.test", port: scripted.port },
      ]);
      scriptGate = closedGate();
      try {
        const talk = await connect(server.port);
        talk.send(
          kept(`GET http://scripted.test:${scripted.port}/gated-body HTTP/1.1`),
        );
        // The head promised to keep the connection; the client spoke too soon.
        expect(headOf(await talk.waitFor("\r\n\r\nok"))).not.toContain(
          "connection: close",
        );
        talk.send(
          kept(
            `GET http://scripted.test:${scripted.port}/stolen-mid-body HTTP/1.1`,
          ),
        );
        expect(await waitFor(() => discarded(warnings), 2_000)).toBe(true);
        scriptGate.open();
        await talk.waitFor("\r\n\r\nokok");
        expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
        expect(scriptedHeard).not.toContain("stolen-mid-body");
      } finally {
        scriptGate.open();
        server.stop();
      }
    });

    test.each([
      ["closes inside its head", "/torn", "502 Bad Gateway"],
      ["closes inside its body", "/short", "\r\n\r\nabc"],
    ])(
      "a connection whose upstream %s is not kept",
      async (_name, path, seen) => {
        const talk = await connect(proxy.port);
        talk.send(
          kept(`GET http://scripted.test:${scripted.port}${path} HTTP/1.1`),
        );
        await talk.waitFor(seen as string);
        expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
      },
    );

    test.each([
      ["has no framing", "/eof", "all of it"],
      ["is HTTP/1.0", "/http10", "\r\n\r\nok"],
    ])(
      "a connection whose answer %s is not kept",
      async (_name, path, seen) => {
        const talk = await connect(proxy.port);
        talk.send(
          kept(`GET http://scripted.test:${scripted.port}${path} HTTP/1.1`),
        );
        expect(headOf(await talk.waitFor(seen as string))).toContain(
          "\r\nconnection: close",
        );
        expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
      },
    );

    test("an answer that comes before the upload is over is not kept", async () => {
      const talk = await connect(proxy.port);
      talk.send(
        `${kept(
          `POST http://scripted.test:${scripted.port}/early-401 HTTP/1.1`,
          "content-length: 100",
        )}${"x".repeat(10)}`,
      );
      expect(headOf(await talk.waitFor("\r\n\r\nno"))).toContain(
        "\r\nconnection: close",
      );
      expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
    });

    test("an upstream that acts after its answer never touches the next exchange", async () => {
      // The second upstream takes nothing until released, so the next
      // request's head sits queued while the first upstream's handlers are
      // replayed: a late drain would write it there, a late close or error
      // would end the client, late data would reach it.
      let refused = 0;
      let release = (): void => undefined;
      const { dials, server } = await watched(
        [
          { host: "scripted.test", port: scripted.port },
          { host: "gateway.test", port: upstreamPort },
        ],
        {
          onDial: (dial, index) => {
            if (index !== 1) return;
            const write = dial.socket.write.bind(dial.socket);
            dial.socket.write = () => {
              refused += 1;
              return 0;
            };
            release = () => {
              dial.socket.write = write;
              dial.handlers.drain(dial.socket);
            };
          },
        },
      );
      try {
        const talk = await connect(server.port);
        talk.send(
          kept(`GET http://scripted.test:${scripted.port}/keep-alive HTTP/1.1`),
        );
        await talk.waitFor("\r\n\r\nok");
        const old = dials[0];
        if (old === undefined) throw new Error("no first dial");
        const writtenToOld: string[] = [];
        old.socket.write = (data) => {
          writtenToOld.push(new TextDecoder().decode(data));
          return data.byteLength;
        };
        talk.send(
          kept(`GET http://gateway.test:${upstreamPort}/after-done HTTP/1.1`),
        );
        expect(await waitFor(() => refused > 0, 2_000)).toBe(true);
        old.handlers.drain(old.socket);
        old.handlers.data(
          old.socket,
          new TextEncoder().encode(
            "HTTP/1.1 200 OK\r\ncontent-length: 6\r\n\r\nforged",
          ),
        );
        old.handlers.error(old.socket, new Error("late"));
        old.handlers.close(old.socket);
        expect(writtenToOld).toEqual([]);
        release();
        expect(await talk.waitFor("upstream /after-done ")).not.toContain(
          "forged",
        );
        expect(talk.isClosed()).toBe(false);
        talk.close();
      } finally {
        release();
        server.stop();
      }
    });

    test.each([
      ["HEAD", "/head-forged"],
      ["GET", "/no-content-forged"],
    ])(
      "bytes behind a %s answer with no body never reach the next origin",
      async (method, path) => {
        const talk = await connect(proxy.port);
        talk.send(
          kept(
            `${method} http://scripted.test:${scripted.port}${path} HTTP/1.1`,
          ),
        );
        // The forged answer came in the same write as the head.
        await talk.waitFor("\r\n\r\n");
        talk.send(kept(`GET http://other.test:${other.port}/after HTTP/1.1`));
        expect(await talk.waitFor("other /after")).not.toContain("forged");
        talk.close();
      },
    );

    test("a CONNECT on a kept connection goes through the same tunnel gate", async () => {
      const talk = await connect(proxy.port);
      talk.send(kept(`GET http://other.test:${other.port}/first HTTP/1.1`));
      await talk.waitFor("other /first");
      talk.send(request(`CONNECT tunnel.test:${echo.port} HTTP/1.1`));
      await talk.waitFor("200 Connection Established");
      talk.sendBytes(clientHello({ serverNames: ["tunnel.test"] }));
      talk.send("ping-after-a-forward");
      await talk.waitFor("ping-after-a-forward");
      talk.close();

      const before = sunk;
      const evil = await connect(proxy.port);
      evil.send(kept(`GET http://other.test:${other.port}/first HTTP/1.1`));
      await evil.waitFor("other /first");
      evil.send(request(`CONNECT sink.test:${sink.port} HTTP/1.1`));
      await evil.waitFor("200 Connection Established");
      evil.sendBytes(clientHello({ serverNames: ["evil.test"] }));
      expect(await waitFor(() => evil.isClosed(), 5_000)).toBe(true);
      expect(sunk).toBe(before);
    });

    test("an answer the upstream sent before it was asked is not kept", async () => {
      // Speaks first, so its whole answer is held until the dial reports
      // back and is delivered while the dispatch is still writing the
      // request: reusing the connection there would leave that request to
      // be written into the next exchange's queue.
      const eager = Bun.listen<undefined>({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          data() {},
          open(socket) {
            socket.write("HTTP/1.1 200 OK\r\ncontent-length: 5\r\n\r\neager");
          },
        },
      });
      // The dial reports back only once the proxy holds the eager answer.
      const { server: held } = await watched(
        [{ host: "127.0.0.1", port: eager.port }],
        { onDial: (dial) => dial.heard },
      );
      try {
        const talk = await connect(held.port);
        talk.send(
          kept(`GET http://127.0.0.1:${eager.port}/eager-ask HTTP/1.1`),
        );
        expect(headOf(await talk.waitFor("\r\n\r\neager"))).toContain(
          "\r\nconnection: close",
        );
        expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
      } finally {
        held.stop();
        eager.stop(true);
      }
    });

    test.each([
      ["a request sent while it drained closes it", true],
      ["it is kept once the answer drained", false],
    ])(
      "an answer still queued for a client that stopped reading: %s",
      async (_name, speakEarly) => {
        // Far past what loopback buffers hold, so the answer is complete
        // upstream while most of it still sits in the proxy's queue. The
        // first case is what shows the queue was not empty: had the
        // connection already been reset, its early request would have been
        // served on a second dial.
        const { dials, server, warnings } = await watched(
          [
            { host: "gateway.test", port: upstreamPort },
            { host: "other.test", port: other.port ?? 0 },
          ],
          { maxBufferedBytes: 2 * HUGE_LENGTH },
        );
        const talk = await connect(server.port);
        try {
          talk.stopReading();
          talk.send(
            kept(`GET http://gateway.test:${upstreamPort}/huge HTTP/1.1`),
          );
          // The proxy ends the upstream once the answer is complete.
          expect(await waitFor(() => dials[0]?.closed === true, 10_000)).toBe(
            true,
          );
          if (speakEarly) {
            talk.send(
              kept(`GET http://other.test:${other.port}/too-early HTTP/1.1`),
            );
            expect(await waitFor(() => discarded(warnings), 2_000)).toBe(true);
          }
          talk.resumeReading();
          await talk.waitForBody(HUGE_LENGTH, 30_000);
          if (speakEarly) {
            expect(await waitFor(() => talk.isClosed(), 2_000)).toBe(true);
            expect(dials).toHaveLength(1);
            return;
          }
          talk.send(
            kept(`GET http://other.test:${other.port}/after-huge HTTP/1.1`),
          );
          expect(
            await waitFor(
              () => talk.tail().includes("other /after-huge"),
              5_000,
            ),
          ).toBe(true);
          expect(dials).toHaveLength(2);
        } finally {
          talk.resumeReading();
          talk.close();
          server.stop();
        }
      },
      60_000,
    );

    test("an idle kept connection is closed without a 408", async () => {
      const quick = await startEgressProxy({
        selfAddresses: noSelf,
        headTimeoutMs: 200,
        logger: silent,
        policy: {
          allow: [],
          allowPrivate: [{ host: "other.test", port: other.port ?? 0 }],
        },
        port: 0,
        resolve,
      });
      try {
        const idle = await connect(quick.port);
        idle.send(kept(`GET http://other.test:${other.port}/idle HTTP/1.1`));
        await idle.waitFor("other /idle");
        expect(await waitFor(() => idle.isClosed(), 2_000)).toBe(true);
        expect(idle.text()).not.toContain("408");
        // A head left half-sent is still answered.
        const halfway = await connect(quick.port);
        halfway.send(kept(`GET http://other.test:${other.port}/idle HTTP/1.1`));
        await halfway.waitFor("other /idle");
        halfway.send("GET http://other.test");
        expect(await halfway.waitFor("408")).toContain("timed out");
      } finally {
        quick.stop();
      }
    });

    test("a kept connection holds the one slot it was given", async () => {
      const capped = await startEgressProxy({
        selfAddresses: noSelf,
        logger: silent,
        maxConnectionsPerClient: 1,
        policy: {
          allow: [],
          allowPrivate: [{ host: "other.test", port: other.port ?? 0 }],
        },
        port: 0,
        resolve,
      });
      try {
        const talk = await connect(capped.port);
        for (const path of ["/one", "/two", "/three"]) {
          talk.send(
            kept(`GET http://other.test:${other.port}${path} HTTP/1.1`),
          );
          await talk.waitFor(`other ${path}`);
        }
        // Still held between requests: the client's next connection waits.
        const second = await connect(capped.port);
        second.send(
          request(`GET http://other.test:${other.port}/next HTTP/1.1`),
        );
        await Bun.sleep(100);
        expect(second.text()).toBe("");
        talk.close();
        expect(await second.waitFor("other /next")).toContain("HTTP/1.1 200");
        second.close();
      } finally {
        capped.stop();
      }
    });

    test("Bun's fetch gets every answer after non-2xx ones, on one connection", async () => {
      // One connection per client: a fetch that opened another while the
      // first was kept would wait on it for as long as it is kept.
      const single = await startEgressProxy({
        selfAddresses: noSelf,
        logger: silent,
        maxConnectionsPerClient: 1,
        policy: {
          allow: [],
          allowPrivate: [{ host: "gateway.test", port: upstreamPort }],
        },
        port: 0,
        resolve,
      });
      const post = (path: string) => [
        "fetch",
        "POST",
        `http://gateway.test:${upstreamPort}${path}`,
      ];
      try {
        // Linux lost about one run in nine of these to the old close.
        for (let run = 0; run < 10; run += 1) {
          expect(
            await pooledClientVia(
              single.port,
              ...post("/unauthorized"),
              ...post("/unauthorized"),
              ...post("/forbidden"),
              ...post("/unauthorized"),
            ),
          ).toEqual(["401 no", "401 no", "403 no", "401 no"]);
        }
      } finally {
        single.stop();
      }
    }, 30_000);
  });

  test("an allowlisted absolute-form request reaches the upstream", async () => {
    const talk = await connect(proxy.port);
    talk.send(
      request(
        `POST http://gateway.test:${upstreamPort}/v1/turns HTTP/1.1`,
        "content-length: 5",
      ) + "hello",
    );
    const response = await talk.waitFor("upstream");
    expect(response).toContain("HTTP/1.1 200");
    expect(response).toContain("upstream /v1/turns hello");
    talk.close();
  });

  test("a host outside the allowlist gets 403 and no connection", async () => {
    const talk = await connect(proxy.port);
    talk.send(request("GET http://evil.test/ HTTP/1.1"));
    expect(await talk.waitFor("403")).toContain("not allowlisted");
    talk.close();
  });

  test("an allowlisted port is not an allowlist for every port", async () => {
    const talk = await connect(proxy.port);
    talk.send(request(`GET http://gateway.test:1/ HTTP/1.1`));
    expect(await talk.waitFor("403")).toContain("not allowlisted");
    talk.close();
  });

  test("a public entry resolving to a private address is refused", async () => {
    const talk = await connect(proxy.port);
    talk.send(request("CONNECT public.test:443 HTTP/1.1"));
    expect(await talk.waitFor("403")).toContain("10.0.0.7 is private");
    talk.close();
  });

  test("an allowlisted host that does not resolve gets 502, not 403", async () => {
    // A gateway container that is restarting drops out of Docker's DNS for a
    // few seconds; the worker has to read that as retryable.
    for (const head of [
      "GET http://gone.test/ HTTP/1.1",
      "CONNECT gone.test:80 HTTP/1.1",
      "GET http://empty.test/ HTTP/1.1",
    ]) {
      const talk = await connect(proxy.port);
      talk.send(request(head));
      const response = await talk.waitFor("does not resolve");
      expect(response).toStartWith("HTTP/1.1 502");
      talk.close();
    }
  });

  test("CONNECT to a listed numeric spelling or IPv6 literal of metadata opens no tunnel", async () => {
    const authorities: [
      authority: string,
      entry: { host: string; port: number },
    ][] = [
      ["1684301000:80", { host: "1684301000", port: 80 }],
      ["0x646464c8:80", { host: "0x646464c8", port: 80 }],
      ["0144.0144.0144.0310:80", { host: "0144.0144.0144.0310", port: 80 }],
      ["[fd00:ec2::254]:80", { host: "fd00:ec2::254", port: 80 }],
      ["[fd00:a9fe:a9fe::1]:80", { host: "fd00:a9fe:a9fe::1", port: 80 }],
      ["[fd00:100::100:200]:80", { host: "fd00:100::100:200", port: 80 }],
      [
        "[::ffff:100.100.100.200]:80",
        { host: "::ffff:100.100.100.200", port: 80 },
      ],
    ];
    const listed = await startEgressProxy({
      selfAddresses: noSelf,
      logger: silent,
      policy: {
        allow: [],
        allowPrivate: authorities.map(([, entry]) => entry),
      },
      port: 0,
      // libc itself, as in production: it reads the numeric spellings.
      resolve: systemResolver,
    });
    try {
      for (const [authority] of authorities) {
        const talk = await connect(listed.port);
        talk.send(
          `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`,
        );
        const answer = await talk.waitFor("403");
        expect(answer, authority).toContain("is metadata");
        expect(answer, authority).not.toContain(" 200 ");
        talk.close();
      }
    } finally {
      listed.stop();
    }
  });

  test("an absolute URL spelling a metadata address as one number is refused as metadata", async () => {
    const listed = await startEgressProxy({
      selfAddresses: noSelf,
      logger: silent,
      policy: {
        allow: [],
        allowPrivate: [{ host: "100.100.100.200", port: 80 }],
      },
      port: 0,
      // The OS resolver answers an address literal with itself.
      resolve: async (host) => [host],
    });
    try {
      for (const spelled of [
        "1684301000",
        "0x646464c8",
        "0144.0144.0144.0310",
      ]) {
        const talk = await connect(listed.port);
        talk.send(request(`GET http://${spelled}/latest/meta-data/ HTTP/1.1`));
        expect(await talk.waitFor("403"), spelled).toContain(
          "100.100.100.200 is metadata",
        );
        talk.close();
      }
    } finally {
      listed.stop();
    }
  });

  test("metadata is refused even though the host is allowlisted", async () => {
    const talk = await connect(proxy.port);
    talk.send(request("GET http://metadata.test/latest/meta-data/ HTTP/1.1"));
    expect(await talk.waitFor("403")).toContain("169.254.169.254 is metadata");
    talk.close();
  });

  test("CONNECT tunnels bytes once the ClientHello names the authority", async () => {
    const talk = await connect(proxy.port);
    talk.send(request(`CONNECT tunnel.test:${echo.port} HTTP/1.1`));
    expect(await talk.waitFor("200 Connection Established")).toContain(
      "HTTP/1.1 200",
    );
    const hello = clientHello({ serverNames: ["tunnel.test"] });
    talk.sendBytes(hello);
    // The echo returns the hello itself, so the tunnel is open both ways.
    await talk.waitForBytes(HEAD_200.length + hello.byteLength);
    talk.send("ping-through-the-tunnel");
    expect(await talk.waitFor("ping-through-the-tunnel")).toContain(
      "ping-through-the-tunnel",
    );
    talk.close();
  });

  test("bytes pipelined behind CONNECT go through the same gate", async () => {
    const hello = clientHello({ serverNames: ["tunnel.test"] });
    const talk = await connect(proxy.port);
    talk.sendBytes(
      concatBytes(
        new TextEncoder().encode(
          request(`CONNECT tunnel.test:${echo.port} HTTP/1.1`),
        ),
        concatBytes(hello, new TextEncoder().encode("early-bytes")),
      ),
    );
    expect(await talk.waitFor("early-bytes")).toContain(
      "200 Connection Established",
    );
    talk.close();

    // The same pipelining with the wrong name is the same refusal.
    const before = sunk;
    const evil = await connect(proxy.port);
    evil.sendBytes(
      concatBytes(
        new TextEncoder().encode(
          request(`CONNECT sink.test:${sink.port} HTTP/1.1`),
        ),
        clientHello({ serverNames: ["evil.test"] }),
      ),
    );
    expect(await waitFor(() => evil.isClosed(), 5_000)).toBe(true);
    expect(sunk).toBe(before);
  });

  test("a ClientHello for another name closes the tunnel before any byte crosses", async () => {
    const before = sunk;
    const warnings: string[] = [];
    const proxyWithLog = await startEgressProxy({
      selfAddresses: noSelf,
      logger: createProxyLogger("warn", (line) => warnings.push(line)),
      policy: {
        allow: [],
        allowPrivate: [{ host: "sink.test", port: sink.port }],
      },
      port: 0,
      resolve,
    });
    try {
      const talk = await connect(proxyWithLog.port);
      talk.send(request(`CONNECT sink.test:${sink.port} HTTP/1.1`));
      await talk.waitFor("200 Connection Established");
      talk.sendBytes(clientHello({ serverNames: ["evil.test"] }));
      expect(await waitFor(() => talk.isClosed(), 5_000)).toBe(true);
      expect(sunk).toBe(before);
      expect(warnings.join("\n")).toContain("evil.test");
    } finally {
      proxyWithLog.stop();
    }
  });

  test("a refused CONNECT authority that is no name is logged as invalid authority and its length, never its bytes", async () => {
    const lines: string[] = [];
    const proxyWithLog = await startEgressProxy({
      selfAddresses: noSelf,
      logger: createProxyLogger("info", (line) => lines.push(line)),
      policy: {
        allow: [{ host: "gateway.test", port: 443 }],
        allowPrivate: [],
      },
      port: 0,
      resolve,
    });
    try {
      for (const host of [
        "evil\ninjected",
        "evil\rinjected",
        "evil\u001binjected",
      ]) {
        lines.length = 0;
        const talk = await connect(proxyWithLog.port);
        talk.send(request(`CONNECT ${host}:443 HTTP/1.1`));
        await talk.waitFor("403");
        talk.close();
        const denied = lines
          .map((line) => JSON.parse(line))
          .find((record) => record.message === "Egress denied");
        expect(denied?.level).toBe("info");
        expect(denied?.fields).toEqual({
          host: "invalid authority",
          hostLength: 13,
          method: "connect",
          port: 443,
        });
        expect(lines.join("\n")).not.toContain("injected");
      }
    } finally {
      proxyWithLog.stop();
    }
  });

  test("the server name is compared after the same normalisation as the authority", async () => {
    const talk = await connect(proxy.port);
    talk.send(request(`CONNECT tunnel.test:${echo.port} HTTP/1.1`));
    await talk.waitFor("200 Connection Established");
    const hello = clientHello({ serverNames: ["Tunnel.TEST"] });
    talk.sendBytes(hello);
    await talk.waitForBytes(HEAD_200.length + hello.byteLength);
    talk.close();
  });

  test.each([
    ["no server name", clientHello()],
    [
      "encrypted_client_hello",
      clientHello({
        extensions: [
          {
            data: Uint8Array.from([1]),
            type: EXTENSION_ENCRYPTED_CLIENT_HELLO,
          },
        ],
        serverNames: ["sink.test"],
      }),
    ],
    [
      "a first record that is not a handshake",
      new TextEncoder().encode("GET / HTTP/1.1\r\n\r\n"),
    ],
    [
      "a ClientHello that never completes within 16 KiB",
      // A record header promising more than the cap, followed by filler.
      concatBytes(
        Uint8Array.from([22, 3, 1, 0x3f, 0xff, 1, 0x00, 0x3f, 0xfb]),
        new Uint8Array(17 * 1024),
      ),
    ],
  ])("a tunnel whose first bytes are %s is dropped", async (_label, bytes) => {
    const before = sunk;
    const talk = await connect(proxy.port);
    talk.send(request(`CONNECT sink.test:${sink.port} HTTP/1.1`));
    await talk.waitFor("200 Connection Established");
    talk.sendBytes(bytes);
    expect(await waitFor(() => talk.isClosed(), 5_000)).toBe(true);
    expect(sunk).toBe(before);
  });

  test("a ClientHello dripped one byte at a time still passes, and the cap still holds", async () => {
    const talk = await connect(proxy.port);
    talk.send(request(`CONNECT tunnel.test:${echo.port} HTTP/1.1`));
    await talk.waitFor("200 Connection Established");
    const hello = clientHello({ serverNames: ["tunnel.test"] });
    for (let at = 0; at < hello.byteLength; at += 1) {
      talk.sendBytes(hello.subarray(at, at + 1));
    }
    await talk.waitForBytes(HEAD_200.length + hello.byteLength);
    talk.close();

    // The same drip of a record that never completes is cut at the cap, so
    // the per-byte work is bounded by 16 KiB and not by the client's patience.
    const before = sunk;
    const drip = await connect(proxy.port);
    drip.send(request(`CONNECT sink.test:${sink.port} HTTP/1.1`));
    await drip.waitFor("200 Connection Established");
    const never = concatBytes(
      Uint8Array.from([22, 3, 1, 0x3f, 0xff, 1, 0x00, 0x3f, 0xfb]),
      new Uint8Array(17 * 1024),
    );
    const startedAt = Date.now();
    for (let at = 0; at < never.byteLength && !drip.isClosed(); at += 64) {
      drip.sendBytes(never.subarray(at, at + 64));
    }
    expect(await waitFor(() => drip.isClosed(), 5_000)).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(sunk).toBe(before);
  }, 20_000);

  test("early data coalesced behind a small ClientHello does not trip the cap", async () => {
    // TLS 1.3 0-RTT, or simply a fast client, can put application records
    // in the same segment as the hello. The cap is on the hello, not on the
    // segment, so all of it goes through once the hello passes.
    const talk = await connect(proxy.port);
    talk.send(request(`CONNECT tunnel.test:${echo.port} HTTP/1.1`));
    await talk.waitFor("200 Connection Established");
    const hello = clientHello({ serverNames: ["tunnel.test"] });
    const trailing = new Uint8Array(20 * 1024).fill(0x17);
    talk.sendBytes(concatBytes(hello, trailing));
    const received = await talk.waitForBytes(
      HEAD_200.length + hello.byteLength + trailing.byteLength,
      10_000,
    );
    expect(received).toBe(
      HEAD_200.length + hello.byteLength + trailing.byteLength,
    );
    talk.close();
  }, 20_000);

  test("a ClientHello split across records and segments still passes", async () => {
    const talk = await connect(proxy.port);
    talk.send(request(`CONNECT tunnel.test:${echo.port} HTTP/1.1`));
    await talk.waitFor("200 Connection Established");
    const hello = clientHello({ recordSize: 9, serverNames: ["tunnel.test"] });
    for (let at = 0; at < hello.byteLength; at += 5) {
      talk.sendBytes(hello.subarray(at, at + 5));
      await Bun.sleep(2);
    }
    await talk.waitForBytes(HEAD_200.length + hello.byteLength);
    talk.close();
  });

  test("a CONNECT to an address literal takes a hello without a name and not one with", async () => {
    const talk = await connect(proxy.port);
    talk.send(request(`CONNECT 127.0.0.1:${echo.port} HTTP/1.1`));
    await talk.waitFor("200 Connection Established");
    const hello = clientHello();
    talk.sendBytes(hello);
    await talk.waitForBytes(HEAD_200.length + hello.byteLength);
    talk.close();

    const named = await connect(proxy.port);
    named.send(request(`CONNECT 127.0.0.1:${echo.port} HTTP/1.1`));
    await named.waitFor("200 Connection Established");
    named.sendBytes(clientHello({ serverNames: ["127.0.0.1"] }));
    expect(await waitFor(() => named.isClosed(), 5_000)).toBe(true);
  });

  test("a client that takes the tunnel and never speaks is dropped", async () => {
    const strict = await startEgressProxy({
      selfAddresses: noSelf,
      handshakeTimeoutMs: 200,
      logger: silent,
      policy: {
        allow: [],
        allowPrivate: [{ host: "sink.test", port: sink.port }],
      },
      port: 0,
      resolve,
    });
    try {
      const talk = await connect(strict.port);
      talk.send(request(`CONNECT sink.test:${sink.port} HTTP/1.1`));
      await talk.waitFor("200 Connection Established");
      expect(await waitFor(() => talk.isClosed(), 5_000)).toBe(true);
    } finally {
      strict.stop();
    }
  });

  test("origin-form is only answered for /healthz", async () => {
    const health = await connect(proxy.port);
    health.send(request("GET /healthz HTTP/1.1"));
    expect(await health.waitFor("ok")).toContain("HTTP/1.1 200");
    health.close();

    const other = await connect(proxy.port);
    other.send(request("GET / HTTP/1.1"));
    expect(await other.waitFor("400")).toContain("absolute-form");
    other.close();
  });

  test("a client that outruns the upstream handshake is dropped", async () => {
    // The connecting window is bounded in time, not in bytes, unless the
    // proxy bounds it; a slow resolver makes that window observable.
    const slow = await startEgressProxy({
      selfAddresses: noSelf,
      logger: silent,
      maxBufferedBytes: 64,
      policy: {
        allow: [],
        allowPrivate: [{ host: "tunnel.test", port: echo.port }],
      },
      port: 0,
      resolve: async (host) => {
        await Bun.sleep(300);
        return resolve(host);
      },
    });
    try {
      const talk = await connect(slow.port);
      talk.send(
        `${request(`CONNECT tunnel.test:${echo.port} HTTP/1.1`)}${"x".repeat(200)}`,
      );
      await Bun.sleep(800);
      expect(talk.text()).not.toContain("200 Connection Established");
      expect(talk.isClosed()).toBe(true);
    } finally {
      slow.stop();
    }
  }, 10_000);

  test("a response far larger than a socket buffer arrives whole", async () => {
    // With the drain handlers wired to the wrong queues this stalls, and
    // with an eager close on upstream end it truncates.
    const talk = await connect(proxy.port);
    talk.send(
      request(`GET http://gateway.test:${upstreamPort}/large HTTP/1.1`),
    );
    const received = await talk.waitForBody(BIG.length, 30_000);
    expect(received).toBeGreaterThanOrEqual(BIG.length);
    talk.close();
  }, 60_000);

  test("a client slower than the upstream still gets every byte", async () => {
    // Burning 30ms inside every data callback makes this client slower than
    // a loopback upstream by far more than the cap below. The proxy used to
    // answer that by dropping the connection half way down, which reaches a
    // worker as a truncated file rather than as an error it can retry.
    //
    // The stall deadline stays at its default. Shortening it here to also
    // exercise the no-progress rearm put this test one scheduling hiccup
    // away from failing, and it did: `closed after 7704008 bytes` on the
    // arm64 runner. A test added to remove a flake must not be one.
    const tight = await startEgressProxy({
      selfAddresses: noSelf,
      logger: silent,
      maxBufferedBytes: 64 * 1024,
      policy: {
        allow: [],
        allowPrivate: [{ host: "gateway.test", port: upstreamPort }],
      },
      port: 0,
      resolve,
    });
    try {
      const talk = await connect(tight.port, 30);
      talk.send(
        request(`GET http://gateway.test:${upstreamPort}/large HTTP/1.1`),
      );
      const received = await talk.waitForBody(BIG.length, 60_000);
      expect(received).toBeGreaterThanOrEqual(BIG.length);
      talk.close();
    } finally {
      tight.stop();
    }
  }, 120_000);

  test("a client that stops reading is dropped once its queue goes stale", async () => {
    // The other half of the same rule: pausing the upstream is the answer to
    // a slow client, and this deadline is the answer to one that never reads
    // again. Nothing else reaps a connection past its request head, so
    // without it a worker could hold a slot and its buffer for good.
    const warnings: string[] = [];
    const stallMs = 300;
    const strict = await startEgressProxy({
      selfAddresses: noSelf,
      logger: createProxyLogger("warn", (line) => warnings.push(line)),
      maxBufferedBytes: 64 * 1024,
      policy: {
        allow: [],
        allowPrivate: [{ host: "gateway.test", port: upstreamPort }],
      },
      port: 0,
      resolve,
      stallTimeoutMs: stallMs,
    });
    try {
      const startedAt = Date.now();
      const talk = await connect(strict.port);
      talk.send(
        request(`GET http://gateway.test:${upstreamPort}/large HTTP/1.1`),
      );
      talk.stopReading();
      // A paused socket never reads the FIN either, so the close only shows
      // up once it starts reading again — which is why the proxy's own
      // account of giving up is what this waits on.
      const dropped = await waitFor(
        () => warnings.some((line) => line.includes("client fell behind")),
        10_000,
      );
      expect(dropped).toBe(true);
      // The old behaviour dropped the moment the cap was crossed, in tens of
      // milliseconds. Waiting out the deadline is what tells the two apart.
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(stallMs);
      talk.resumeReading();
      expect(await waitFor(() => talk.isClosed(), 10_000)).toBe(true);
      expect(talk.byteCount()).toBeLessThan(BIG.length);
      expect(fellBehindFields(warnings)).toMatchObject({ cause: "stall" });
    } finally {
      strict.stop();
    }
  }, 30_000);

  test("a connection dropped while all queues together were past their room says so, with the bytes queued", async () => {
    const warnings: string[] = [];
    const crowded = await startEgressProxy({
      selfAddresses: noSelf,
      logger: createProxyLogger("warn", (line) => warnings.push(line)),
      queueRoomBytes: 64 * 1024,
      policy: {
        allow: [],
        allowPrivate: [{ host: "gateway.test", port: upstreamPort }],
      },
      port: 0,
      resolve,
      stallTimeoutMs: 300,
    });
    try {
      const talk = await connect(crowded.port);
      talk.send(
        request(`GET http://gateway.test:${upstreamPort}/large HTTP/1.1`),
      );
      talk.stopReading();
      const dropped = await waitFor(
        () => warnings.some((line) => line.includes("client fell behind")),
        10_000,
      );
      expect(dropped).toBe(true);
      // The cause is as the wait began; the bytes are as it was dropped, by
      // when the client's own kernel may have taken some.
      const fields = fellBehindFields(warnings);
      expect(fields).toMatchObject({ cause: "room" });
      expect(Number(fields?.queuedBytes)).toBeGreaterThan(0);
      talk.resumeReading();
      expect(await waitFor(() => talk.isClosed(), 10_000)).toBe(true);
    } finally {
      crowded.stop();
    }
  }, 30_000);

  test("a large upload through a tunnel comes back whole", async () => {
    const talk = await connect(proxy.port);
    talk.send(request(`CONNECT tunnel.test:${echo.port} HTTP/1.1`));
    await talk.waitFor("200 Connection Established");
    const hello = clientHello({ serverNames: ["tunnel.test"] });
    talk.sendBytes(hello);
    const handshake = await talk.waitForBytes(
      HEAD_200.length + hello.byteLength,
    );
    const payload = "b".repeat(2 * 1024 * 1024);
    talk.send(payload);
    const received = await talk.waitForBytes(
      handshake + payload.length,
      30_000,
    );
    expect(received - handshake).toBeGreaterThanOrEqual(payload.length);
    talk.close();
  }, 60_000);

  test("an oversized head is refused even when it arrives all at once", async () => {
    const talk = await connect(proxy.port);
    talk.send(
      `GET http://gateway.test/ HTTP/1.1\r\nx-pad: ${"a".repeat(20_000)}\r\n\r\n`,
    );
    expect(await talk.waitFor("431")).toContain("too large");
    talk.close();
  });

  test("idle clients cannot hold the connection budget for good", async () => {
    const small = await startEgressProxy({
      selfAddresses: noSelf,
      headTimeoutMs: 300,
      logger: silent,
      maxConnections: 2,
      policy: {
        allow: [],
        allowPrivate: [{ host: "gateway.test", port: upstreamPort }],
      },
      port: 0,
      resolve,
    });
    try {
      const idle = [await connect(small.port), await connect(small.port)];
      // Past the count it waits rather than being refused, its request
      // already sent and held unread.
      const waiter = await connect(small.port);
      waiter.send(
        request(`GET http://gateway.test:${upstreamPort}/waited HTTP/1.1`),
      );

      // The head deadline hands the slots back without anyone intervening.
      for (const one of idle) {
        expect(await one.waitFor("408")).toContain("timed out");
      }
      expect(await waiter.waitFor("upstream /waited")).toContain(
        "HTTP/1.1 200",
      );
      waiter.close();
      const after = await connect(small.port);
      after.send(
        request(`GET http://gateway.test:${upstreamPort}/ok HTTP/1.1`),
      );
      expect(await after.waitFor("upstream /ok")).toContain("HTTP/1.1 200");
      after.close();
      for (const one of idle) one.close();
    } finally {
      small.stop();
    }
  }, 30_000);

  test("a client's connection past thirty-two is not refused: it waits and is served once one of its own ends", async () => {
    const capped = await startEgressProxy({
      selfAddresses: noSelf,
      headTimeoutMs: 20_000,
      logger: silent,
      policy: {
        allow: [],
        allowPrivate: [{ host: "gateway.test", port: upstreamPort }],
      },
      port: 0,
      resolve,
    });
    try {
      const held: Conversation[] = [];
      for (let n = 0; n < 32; n += 1) held.push(await connect(capped.port));
      const next = await connect(capped.port);
      next.send(
        request(
          `GET http://gateway.test:${upstreamPort}/thirty-third HTTP/1.1`,
        ),
      );
      await Bun.sleep(200);
      expect(next.text()).toBe("");
      expect(capped.stood().work).toEqual({ connections: 0, longestMs: 0 });
      held[0]?.close();
      expect(await next.waitFor("upstream /thirty-third")).toContain(
        "HTTP/1.1 200",
      );
      expect(capped.stood().work.connections).toBe(1);
      expect(capped.stood().work.longestMs).toBeGreaterThanOrEqual(200);
      for (const one of [...held, next]) one.close();
    } finally {
      capped.stop();
    }
  }, 20_000);

  describe("past the counts", () => {
    async function waitingProxy(
      options: Partial<Parameters<typeof startEgressProxy>[0]>,
    ): Promise<EgressProxyServer> {
      return startEgressProxy({
        selfAddresses: noSelf,
        logger: silent,
        policy: {
          allow: [],
          allowPrivate: [{ host: "gateway.test", port: upstreamPort }],
        },
        port: 0,
        resolve,
        ...options,
      });
    }
    const get = (path: string) =>
      request(`GET http://gateway.test:${upstreamPort}${path} HTTP/1.1`);

    test("a connection past its client's count waits and is served once that client's own ends", async () => {
      const server = await waitingProxy({ maxConnectionsPerClient: 1 });
      try {
        const first = await connect(server.port);
        const second = await connect(server.port);
        second.send(get("/second"));
        await Bun.sleep(100);
        expect(second.text()).toBe("");
        first.close();
        expect(await second.waitFor("upstream /second")).toContain(
          "HTTP/1.1 200",
        );
        second.close();
      } finally {
        server.stop();
      }
    });

    test("a connection that finds every slot taken is told nothing while it waits, and is served once one frees", async () => {
      const server = await waitingProxy({ maxConnections: 1 });
      try {
        const holder = await connect(server.port);
        const waiter = await connect(server.port);
        waiter.send(get("/waited"));
        await Bun.sleep(300);
        expect(waiter.text()).toBe("");
        expect(waiter.isClosed()).toBe(false);
        holder.close();
        expect(await waiter.waitFor("upstream /waited")).toContain(
          "HTTP/1.1 200",
        );
        waiter.close();
      } finally {
        server.stop();
      }
    });

    test("a connection whose tunnel's bytes the connections' memory has no room for waits, though the count has room, and is served once one ends", async () => {
      const server = await waitingProxy({
        maxConnections: 100,
        connectionRoomBytes: TUNNEL_BYTES,
      });
      try {
        const holder = await connect(server.port);
        const waiter = await connect(server.port);
        waiter.send(get("/by-bytes"));
        await Bun.sleep(300);
        expect(waiter.text()).toBe("");
        expect(waiter.isClosed()).toBe(false);
        holder.close();
        expect(await waiter.waitFor("upstream /by-bytes")).toContain(
          "HTTP/1.1 200",
        );
        waiter.close();
      } finally {
        server.stop();
      }
    });

    test("a connection refused with every slot taken and its client's too says the proxy's limit", async () => {
      const server = await waitingProxy({
        maxConnections: 1,
        maxConnectionsPerClient: 1,
      });
      try {
        const holder = await connect(server.port);
        const waiting = await connect(server.port);
        const past = await connect(server.port);
        expect(await past.waitFor("503", 2_000)).toContain("connection limit");
        expect(waiting.text()).toBe("");
        for (const one of [holder, waiting, past]) one.close();
      } finally {
        server.stop();
      }
    });

    test("as many wait as may be open and no more: every connection past that is closed with a 503, so waiting holds no descriptors without end", async () => {
      const server = await waitingProxy({ maxConnections: 2 });
      try {
        const open = [await connect(server.port), await connect(server.port)];
        const waiting = [
          await connect(server.port),
          await connect(server.port),
        ];
        const past: Conversation[] = [];
        for (let n = 0; n < 6; n += 1) past.push(await connect(server.port));
        for (const one of past) {
          expect(await one.waitFor("503", 2_000)).toContain("connection limit");
        }
        expect(
          await waitFor(() => past.every((one) => one.isClosed()), 2_000),
        ).toBe(true);
        expect(
          [...open, ...waiting].map((one) => [one.isClosed(), one.text()]),
        ).toEqual([
          [false, ""],
          [false, ""],
          [false, ""],
          [false, ""],
        ]);
        for (const one of [...open, ...waiting]) one.close();
      } finally {
        server.stop();
      }
    });

    test("a connection past the wait room is answered 503 with retry-after 1, as the credential routes answer theirs", async () => {
      const server = await waitingProxy({ maxConnections: 1 });
      try {
        const holder = await connect(server.port);
        const waiting = await connect(server.port);
        const past = await connect(server.port);
        const answer = await past.waitFor("connection limit", 2_000);
        expect(answer).toStartWith("HTTP/1.1 503 ");
        expect(answer.toLowerCase()).toContain("\r\nretry-after: 1\r\n");
        for (const one of [holder, waiting, past]) one.close();
      } finally {
        server.stop();
      }
    });

    test("connections waiting are held to the overall count too, and past it the 503 is at once", async () => {
      const server = await waitingProxy({
        maxConnections: 1,
      });
      try {
        const holder = await connect(server.port);
        const waiting = await connect(server.port);
        const past = await connect(server.port);
        expect(await past.waitFor("503", 2_000)).toContain("connection limit");
        expect(waiting.text()).toBe("");
        for (const one of [holder, waiting, past]) one.close();
      } finally {
        server.stop();
      }
    });

    test("however many of one client's connections wait past its count, none is refused: each is served once a slot of its own frees", async () => {
      const server = await waitingProxy({
        maxConnectionsPerClient: 1,
      });
      try {
        const first = await connect(server.port);
        // Past the old refusal: as many waiting as may be open, and one more.
        const second = await connect(server.port);
        second.send(get("/second"));
        await Bun.sleep(20);
        const third = await connect(server.port);
        third.send(get("/third"));
        await Bun.sleep(100);
        expect([second.text(), third.text()]).toEqual(["", ""]);
        first.close();
        expect(await second.waitFor("upstream /second")).toContain(
          "HTTP/1.1 200",
        );
        // The second's answer closed its connection, and its slot with it.
        expect(await third.waitFor("upstream /third")).toContain(
          "HTTP/1.1 200",
        );
        for (const one of [second, third]) one.close();
      } finally {
        server.stop();
      }
    });

    test("a connection that hangs up while it waits gives its place in the waiting back at once", async () => {
      // One may wait in all: were the quitter's place still held, the next
      // would be refused at once rather than wait.
      const server = await waitingProxy({ maxConnections: 1 });
      try {
        const first = await connect(server.port);
        const quitter = await connect(server.port);
        await Bun.sleep(50);
        quitter.close();
        await Bun.sleep(50);
        const next = await connect(server.port);
        next.send(get("/next"));
        await Bun.sleep(100);
        expect(next.text()).toBe("");
        first.close();
        expect(await next.waitFor("upstream /next")).toContain("HTTP/1.1 200");
        next.close();
      } finally {
        server.stop();
      }
    });

    test("a client holding its count with sixty-four more waiting does not hold back another client", async () => {
      const server = await waitingProxy({
        hostname: "::",
        maxConnectionsPerClient: 1,
      });
      try {
        const mine = await connect(server.port);
        const mineWaiting: Conversation[] = [];
        for (let n = 0; n < 64; n += 1) {
          const one = await connect(server.port);
          one.send(get(`/mine-${n}`));
          mineWaiting.push(one);
        }
        const theirs = await connect(server.port, 0, "::1");
        theirs.send(get("/theirs"));
        expect(await theirs.waitFor("upstream /theirs")).toContain(
          "HTTP/1.1 200",
        );
        expect(mineWaiting.map((one) => one.text())).toEqual(
          mineWaiting.map(() => ""),
        );
        for (const one of [mine, ...mineWaiting, theirs]) one.close();
      } finally {
        server.stop();
      }
    }, 20_000);

    test("freed slots go to the waiting clients in turn, not in arrival order alone", async () => {
      const server = await waitingProxy({
        hostname: "::",
        // As many may wait as may be open, so three slots for three waiting.
        maxConnections: 3,
        maxConnectionsPerClient: 6,
      });
      // Kept, so a served connection holds its slot until the test lets go.
      const keptGet = (path: string) =>
        request(
          `GET http://gateway.test:${upstreamPort}${path} HTTP/1.1`,
          "connection: keep-alive",
        );
      try {
        const holder = await connect(server.port);
        const other = await connect(server.port);
        const third = await connect(server.port);
        const mineFirst = await connect(server.port);
        mineFirst.send(keptGet("/mine-first"));
        const mineSecond = await connect(server.port);
        mineSecond.send(keptGet("/mine-second"));
        await Bun.sleep(50);
        const theirs = await connect(server.port, 0, "::1");
        theirs.send(keptGet("/theirs"));
        await Bun.sleep(50);

        holder.close();
        await mineFirst.waitFor("upstream /mine-first");
        // This client was just served, so the next slot is the other's,
        // though its own second connection arrived first.
        other.close();
        await theirs.waitFor("upstream /theirs");
        expect(mineSecond.text()).toBe("");
        mineFirst.close();
        await mineSecond.waitFor("upstream /mine-second");
        for (const one of [mineSecond, theirs, third]) one.close();
      } finally {
        server.stop();
      }
    });

    test("a client that hangs up while waiting gives its place to the next", async () => {
      // One slot, so one may wait: the quitter's place must come free for
      // the next to wait rather than be refused at once.
      const server = await waitingProxy({ maxConnections: 1 });
      try {
        const holder = await connect(server.port);
        const quitter = await connect(server.port);
        quitter.close();
        await Bun.sleep(50);
        const next = await connect(server.port);
        next.send(get("/next"));
        await Bun.sleep(100);
        expect(next.text()).toBe("");
        holder.close();
        expect(await next.waitFor("upstream /next")).toContain("HTTP/1.1 200");
        next.close();
        // The count came back whole: one more is served at once.
        const after = await connect(server.port);
        after.send(get("/after"));
        expect(await after.waitFor("upstream /after", 2_000)).toContain(
          "HTTP/1.1 200",
        );
        after.close();
      } finally {
        server.stop();
      }
    });

    test("a request sent whole while waiting, body past a head's worth and all, goes through once served", async () => {
      const server = await waitingProxy({ maxConnections: 1 });
      try {
        const holder = await connect(server.port);
        const waiter = await connect(server.port);
        const body = `${"b".repeat(40 * 1024)}-end`;
        waiter.send(
          request(
            `POST http://gateway.test:${upstreamPort}/upload HTTP/1.1`,
            `content-length: ${body.length}`,
          ) + body,
        );
        await Bun.sleep(100);
        expect(waiter.text()).toBe("");
        holder.close();
        expect(await waiter.waitFor("-end")).toContain("upstream /upload b");
        waiter.close();
      } finally {
        server.stop();
      }
    });

    // The same six hundred connections at once, against the count the proxy
    // had and the one a 4,096-descriptor limit gives it.
    async function refusedOfSixHundred(maxConnections: number): Promise<{
      refused: number;
      served: number;
    }> {
      const server = await waitingProxy({
        headTimeoutMs: 60_000,
        maxConnections,
        maxConnectionsPerClient: 10_000,
      });
      const all: Conversation[] = [];
      try {
        for (let n = 0; n < 600; n += 1) all.push(await connect(server.port));
        const refused = () =>
          all.filter((one) => one.text().includes(" 503 ")).length;
        // Whatever is turned away is turned away at once.
        await Bun.sleep(500);
        // In arrival order and sixty-four at a time, so the upstream's own
        // listen backlog is not what answers. One served ends, and its slot
        // goes to one that waits.
        const left = all.filter((one) => !one.isClosed());
        for (let at = 0; at < left.length; at += 64) {
          const batch = left.slice(at, at + 64);
          batch.forEach((one, n) => {
            one.send(get(`/${at + n}`));
          });
          await waitFor(
            () => batch.every((one) => one.text().includes("HTTP/1.1 ")),
            20_000,
          );
        }
        return {
          refused: refused(),
          served: all.filter((one) => one.text().includes("HTTP/1.1 200"))
            .length,
        };
      } finally {
        for (const one of all) one.close();
        server.stop();
      }
    }

    test("six hundred connections at once: 256 open and 256 waiting turned 88 away, the count from the open-file limit turns none away", async () => {
      expect(await refusedOfSixHundred(256)).toEqual({
        refused: 88,
        served: 512,
      });
      expect(await refusedOfSixHundred(connectionsFor(4_096))).toEqual({
        refused: 0,
        served: 600,
      });
    }, 60_000);

    test("unset, the count is a quarter of the descriptors this process may open", async () => {
      const lines: string[] = [];
      const server = await startEgressProxy({
        selfAddresses: noSelf,
        logger: createProxyLogger("info", (line) => lines.push(line)),
        policy: { allow: [], allowPrivate: [{ host: "a.test", port: 1 }] },
        port: 0,
        resolve,
      });
      server.stop();
      const limit = openFileLimit();
      expect(limit).not.toBeNull();
      const listening = lines
        .map((line) => JSON.parse(line))
        .find((entry) => entry.message === "Egress proxy listening");
      expect(listening?.fields).toMatchObject({
        max_connections: Math.floor((limit ?? 0) / 4),
        open_files: limit,
        queue_room_bytes: 2_147_483_648,
      });
    });

    test("a connection served after waiting is judged like any other", async () => {
      const server = await waitingProxy({ maxConnections: 1 });
      try {
        const holder = await connect(server.port);
        const waiter = await connect(server.port);
        waiter.send(request("GET http://other.test/ HTTP/1.1"));
        await Bun.sleep(100);
        expect(waiter.text()).toBe("");
        holder.close();
        expect(await waiter.waitFor("403")).toContain("not allowlisted");
        waiter.close();
      } finally {
        server.stop();
      }
    });
  });

  describe("the control line", () => {
    function gatewayProxy(
      options: Partial<Parameters<typeof startEgressProxy>[0]> = {},
      named = true,
    ): Promise<EgressProxyServer> {
      return startEgressProxy({
        selfAddresses: noSelf,
        ...(named
          ? { gateway: { host: "gateway.test", port: upstreamPort } }
          : {}),
        headTimeoutMs: 20_000,
        logger: silent,
        policy: {
          allow: [],
          allowPrivate: [
            { host: "gateway.test", port: upstreamPort },
            { host: "gateway.test", port: other.port ?? 0 },
            { host: "other.test", port: other.port ?? 0 },
          ],
        },
        port: 0,
        resolve,
        ...options,
      });
    }
    /** A worker's call to the control API. */
    const call = (path: string, ...more: string[]) =>
      request(
        `POST http://gateway.test:${upstreamPort}${path} HTTP/1.1`,
        "content-length: 0",
        ...more,
      );
    /** Any other request a worker sends. */
    const work = (path: string, ...more: string[]) =>
      request(`GET http://other.test:${other.port}${path} HTTP/1.1`, ...more);
    const NOT_STOOD = { connections: 0, longestMs: 0 };

    test("a call to the gateway is served while other work holds every slot and as much again waits", async () => {
      const server = await gatewayProxy({ maxConnections: 1 });
      try {
        const holder = await connect(server.port);
        const waiting = await connect(server.port);
        waiting.send(work("/waits"));
        await Bun.sleep(50);
        // Neither a slot nor a place to wait is left in the work line.
        const beat = await connect(server.port);
        beat.send(call("/internal/worker/heartbeat"));
        expect(
          await beat.waitFor("upstream /internal/worker/heartbeat"),
        ).toContain("HTTP/1.1 200");
        expect(waiting.text()).toBe("");
        expect(server.stood().control).toEqual(NOT_STOOD);
        holder.close();
        expect(await waiting.waitFor("other /waits")).toContain("HTTP/1.1 200");
        for (const one of [waiting, beat]) one.close();
      } finally {
        server.stop();
      }
    });

    test("a call that arrived while its connection stood in the work line leaves that line and is served", async () => {
      const server = await gatewayProxy({ maxConnections: 1 });
      try {
        const holder = await connect(server.port);
        // It waits for work's one slot until its head says what it is.
        const beat = await connect(server.port);
        await Bun.sleep(50);
        beat.send(call("/internal/worker/pending-control"));
        expect(
          await beat.waitFor("upstream /internal/worker/pending-control"),
        ).toContain("HTTP/1.1 200");
        // Its place in the work line came back: one more waits there.
        const waiting = await connect(server.port);
        waiting.send(work("/waits"));
        await Bun.sleep(100);
        expect(waiting.text()).toBe("");
        holder.close();
        expect(await waiting.waitFor("other /waits")).toContain("HTTP/1.1 200");
        for (const one of [waiting, beat]) one.close();
      } finally {
        server.stop();
      }
    });

    test("one worker holding every work slot and every place to wait does not hold back another worker's heartbeat", async () => {
      const server = await gatewayProxy({
        hostname: "::",
        maxConnections: 2,
        maxConnectionsPerClient: 2,
      });
      try {
        // The abusing worker: two open, two waiting, and still opening.
        const theirs: Conversation[] = [];
        for (let n = 0; n < 4; n += 1) theirs.push(await connect(server.port));
        const past = await connect(server.port);
        past.send(work("/past"));
        expect(await past.waitFor("503", 2_000)).toContain("connection limit");
        const beat = await connect(server.port, 0, "::1");
        beat.send(call("/internal/worker/heartbeat"));
        expect(
          await beat.waitFor("upstream /internal/worker/heartbeat"),
        ).toContain("HTTP/1.1 200");
        expect(server.stood().control).toEqual(NOT_STOOD);
        for (const one of [...theirs, past, beat]) one.close();
      } finally {
        server.stop();
      }
    });

    test("a worker's own work holding all its slots does not hold back its heartbeat", async () => {
      const server = await gatewayProxy({ maxConnectionsPerClient: 1 });
      try {
        const tunnel = await connect(server.port);
        tunnel.send(work("/kept", "connection: keep-alive"));
        await tunnel.waitFor("other /kept");
        const beat = await connect(server.port);
        beat.send(call("/internal/worker/heartbeat"));
        expect(
          await beat.waitFor("upstream /internal/worker/heartbeat"),
        ).toContain("HTTP/1.1 200");
        for (const one of [tunnel, beat]) one.close();
      } finally {
        server.stop();
      }
    });

    test("calls to the gateway are counted per client too: those past the count wait, however many, and are served in turn", async () => {
      const server = await gatewayProxy({ maxConnectionsPerClient: 1 });
      try {
        const first = await connect(server.port);
        first.send(
          call("/internal/worker/heartbeat", "connection: keep-alive"),
        );
        await first.waitFor("upstream /internal/worker/heartbeat");
        const second = await connect(server.port);
        second.send(call("/internal/worker/finalize"));
        await Bun.sleep(100);
        expect(second.text()).toBe("");
        const third = await connect(server.port);
        third.send(call("/internal/worker/release"));
        await Bun.sleep(100);
        expect(third.text()).toBe("");
        first.close();
        expect(
          await second.waitFor("upstream /internal/worker/finalize"),
        ).toContain("HTTP/1.1 200");
        expect(
          await third.waitFor("upstream /internal/worker/release"),
        ).toContain("HTTP/1.1 200");
        expect(server.stood().control.connections).toBe(2);
        for (const one of [second, third]) one.close();
      } finally {
        server.stop();
      }
    });

    test("the gateway's line lets as many wait in all as the work line may open, and one past that is refused at once", async () => {
      const server = await gatewayProxy({
        maxConnections: 1,
        maxConnectionsPerClient: 1,
      });
      try {
        const first = await connect(server.port);
        first.send(
          call("/internal/worker/heartbeat", "connection: keep-alive"),
        );
        await first.waitFor("upstream /internal/worker/heartbeat");
        const second = await connect(server.port);
        second.send(call("/internal/worker/finalize"));
        await Bun.sleep(100);
        expect(second.text()).toBe("");
        const past = await connect(server.port);
        past.send(call("/internal/worker/release"));
        expect(await past.waitFor("503", 2_000)).toContain("connection limit");
        first.close();
        expect(
          await second.waitFor("upstream /internal/worker/finalize"),
        ).toContain("HTTP/1.1 200");
        for (const one of [second, past]) one.close();
      } finally {
        server.stop();
      }
    });

    test("the gateway's line waits in the work line's wait room: with work filling it, a call past its client's count is refused at once", async () => {
      const server = await gatewayProxy({
        maxConnections: 1,
        maxConnectionsPerClient: 1,
      });
      try {
        const holder = await connect(server.port);
        const waiting = await connect(server.port);
        waiting.send(work("/waits"));
        await Bun.sleep(50);
        const first = await connect(server.port);
        first.send(
          call("/internal/worker/heartbeat", "connection: keep-alive"),
        );
        await first.waitFor("upstream /internal/worker/heartbeat");
        const past = await connect(server.port);
        past.send(call("/internal/worker/finalize"));
        expect(await past.waitFor("503", 2_000)).toContain("connection limit");
        holder.close();
        expect(await waiting.waitFor("other /waits")).toContain("HTTP/1.1 200");
        for (const one of [waiting, first, past]) one.close();
      } finally {
        server.stop();
      }
    });

    describe("other work cannot take the control line", () => {
      /** Whether what `send` writes waits behind work's one held slot. */
      async function waitsForWork(
        send: (talk: Conversation) => void,
        served: string,
      ): Promise<void> {
        const server = await gatewayProxy({ maxConnections: 1 });
        try {
          const holder = await connect(server.port);
          const talk = await connect(server.port);
          send(talk);
          await Bun.sleep(150);
          expect(talk.text()).toBe("");
          holder.close();
          expect(await talk.waitFor(served)).toContain(served);
          talk.close();
        } finally {
          server.stop();
        }
      }

      test("a request to another destination waits in the work line", async () => {
        await waitsForWork(
          (talk) => talk.send(work("/elsewhere")),
          "other /elsewhere",
        );
      });

      test("a request to the gateway's host on another port waits in the work line", async () => {
        await waitsForWork(
          (talk) =>
            talk.send(
              request(`GET http://gateway.test:${other.port}/port HTTP/1.1`),
            ),
          "other /port",
        );
      });

      test("a request that names the gateway in its host header and another destination in its request line waits in the work line", async () => {
        await waitsForWork(
          (talk) =>
            talk.send(work("/disguised", `host: gateway.test:${upstreamPort}`)),
          "other /disguised",
        );
      });

      test("a CONNECT to the gateway waits in the work line", async () => {
        await waitsForWork(
          (talk) =>
            talk.send(request(`CONNECT gateway.test:${upstreamPort} HTTP/1.1`)),
          "200 Connection Established",
        );
      });

      test("a kept connection that came in for the gateway and then asks for another destination waits in the work line for it", async () => {
        const server = await gatewayProxy({ maxConnections: 1 });
        try {
          const holder = await connect(server.port);
          const talk = await connect(server.port);
          talk.send(
            call("/internal/worker/heartbeat", "connection: keep-alive"),
          );
          await talk.waitFor("upstream /internal/worker/heartbeat");
          talk.send(work("/after-the-beat"));
          await Bun.sleep(150);
          expect(talk.text()).not.toContain("other /after-the-beat");
          holder.close();
          expect(await talk.waitFor("other /after-the-beat")).toContain(
            "other /after-the-beat",
          );
          talk.close();
        } finally {
          server.stop();
        }
      });
    });

    test("a kept connection from other work that then calls the gateway gives its work slot back", async () => {
      const server = await gatewayProxy({ maxConnections: 1 });
      try {
        const talk = await connect(server.port);
        talk.send(work("/first", "connection: keep-alive"));
        await talk.waitFor("other /first");
        talk.send(call("/internal/worker/heartbeat", "connection: keep-alive"));
        await talk.waitFor("upstream /internal/worker/heartbeat");
        // Kept, and holding nothing of the work line: its one slot is free.
        const next = await connect(server.port);
        next.send(work("/next"));
        expect(await next.waitFor("other /next", 2_000)).toContain(
          "HTTP/1.1 200",
        );
        for (const one of [talk, next]) one.close();
      } finally {
        server.stop();
      }
    });

    test("without a gateway named, a call to it stands in the one line like all other work", async () => {
      const server = await gatewayProxy({ maxConnections: 1 }, false);
      try {
        const holder = await connect(server.port);
        const beat = await connect(server.port);
        beat.send(call("/internal/worker/heartbeat"));
        await Bun.sleep(150);
        expect(beat.text()).toBe("");
        holder.close();
        expect(
          await beat.waitFor("upstream /internal/worker/heartbeat"),
        ).toContain("HTTP/1.1 200");
        beat.close();
      } finally {
        server.stop();
      }
    });
  });

  test("a client that leaves mid-connect keeps its slot until that settles", async () => {
    let letResolve: (() => void) | undefined;
    const gate = new Promise<void>((done) => {
      letResolve = done;
    });
    let resolving = 0;
    const slow = await startEgressProxy({
      selfAddresses: noSelf,
      headTimeoutMs: 20_000,
      logger: silent,
      maxConnections: 64,
      maxConnectionsPerClient: 1,
      policy: {
        allow: [],
        allowPrivate: [{ host: "gateway.test", port: upstreamPort }],
      },
      port: 0,
      resolve: async () => {
        resolving += 1;
        await gate;
        return ["127.0.0.1"];
      },
    });
    try {
      const first = await connect(slow.port);
      first.send(
        request(`GET http://gateway.test:${upstreamPort}/slow HTTP/1.1`),
      );
      while (resolving === 0) await Bun.sleep(5);

      // Gone from the client's side, but the outbound attempt it started is
      // still alive, so the slot it is spending must not come back yet.
      first.close();
      await Bun.sleep(50);
      const second = await connect(slow.port);
      second.send(
        request(`GET http://gateway.test:${upstreamPort}/ok HTTP/1.1`),
      );
      await Bun.sleep(100);
      expect(second.text()).toBe("");

      letResolve?.();
      expect(await second.waitFor("upstream /ok")).toContain("HTTP/1.1 200");
      second.close();
    } finally {
      letResolve?.();
      slow.stop();
    }
  }, 30_000);

  test("a name lookup that never answers still gives the slot back", async () => {
    const stuck = await startEgressProxy({
      selfAddresses: noSelf,
      dispatchTimeoutMs: 300,
      headTimeoutMs: 20_000,
      logger: silent,
      maxConnections: 64,
      maxConnectionsPerClient: 1,
      policy: {
        allow: [],
        allowPrivate: [{ host: "gateway.test", port: upstreamPort }],
      },
      port: 0,
      // The OS resolver can hang; nothing in this process can cancel it.
      resolve: () => new Promise<string[]>(() => undefined),
    });
    try {
      const first = await connect(stuck.port);
      first.send(
        request(`GET http://gateway.test:${upstreamPort}/hang HTTP/1.1`),
      );
      expect(await first.waitFor("504")).toContain("timed out");
      first.close();
      await Bun.sleep(50);

      // The slot is back although the lookup never answered: a second
      // request gets its own dispatch instead of the per-client 503.
      const second = await connect(stuck.port);
      second.send(
        request(`GET http://gateway.test:${upstreamPort}/hang HTTP/1.1`),
      );
      expect(await second.waitFor("504")).toContain("timed out");
      second.close();
    } finally {
      stuck.stop();
    }
  }, 20_000);

  test("an attempt that opens after we gave up does not kill the live tunnel", async () => {
    // Address A is dialled first and answers too late; by then B carries the
    // tunnel, so A's teardown must not reach the client.
    let first = true;
    const late = await startEgressProxy({
      selfAddresses: noSelf,
      connectTimeoutMs: 200,
      // The dial itself is the seam: A connects for real but reports back
      // after the deadline, which is what a slow path looks like from here.
      connect: async (opts) => {
        // Decided before the connect: a first dial slower than the deadline
        // would otherwise leave the second one delayed too.
        const delayed = first;
        first = false;
        const socket = await Bun.connect(opts);
        if (delayed) await Bun.sleep(600);
        return socket;
      },
      logger: silent,
      policy: {
        allow: [],
        allowPrivate: [{ host: "tunnel.test", port: echo.port }],
      },
      port: 0,
      resolve: async () => ["127.0.0.1", "127.0.0.1"],
    });
    try {
      const talk = await connect(late.port);
      talk.send(request(`CONNECT tunnel.test:${echo.port} HTTP/1.1`));
      expect(
        await talk.waitFor("200 Connection Established", 10_000),
      ).toContain("200");
      talk.sendBytes(clientHello({ serverNames: ["tunnel.test"] }));
      talk.send("before");
      expect(await talk.waitFor("before", 10_000)).toContain("before");

      // Past the abandoned attempt's own arrival, the tunnel is still there.
      await Bun.sleep(800);
      talk.send("after");
      expect(await talk.waitFor("after", 10_000)).toContain("after");
      talk.close();
    } finally {
      late.stop();
    }
  }, 30_000);

  test("bytes from an attempt we gave up on never reach the client", async () => {
    // A server-first upstream speaks the moment it accepts. Attempt A is
    // dialled first and reports back too late: its banner arrives while the
    // attempt is still pending, and once B carries the tunnel that banner
    // (and any pause or stall it caused) must stay with A.
    let banners = 0;
    // A's banner is far past any socket buffer, so with the client not
    // reading it can only be queued, which is what used to arm the stall
    // timer; B's fits in the kernel buffer and never queues at all.
    const banner = (n: number): string =>
      `server-first-banner-${n}`.repeat(n === 1 ? 64 * 1024 : 8);
    const talker = Bun.listen<EchoState>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(socket, chunk) {
          socket.data.pending = socket.data.pending
            ? concatBytes(socket.data.pending, chunk)
            : chunk;
          echoDrain(socket);
        },
        drain(socket) {
          echoDrain(socket);
        },
        open(socket) {
          banners += 1;
          // Queued like the echo, so a banner past the socket buffer is
          // delivered whole instead of cut at the first partial write.
          socket.data = {
            pending: new TextEncoder().encode(banner(banners)),
          };
          echoDrain(socket);
        },
      },
    });
    let first = true;
    const stallMs = 300;
    const late = await startEgressProxy({
      selfAddresses: noSelf,
      connectTimeoutMs: 200,
      connect: async (opts) => {
        // Decided before the connect: a first dial slower than the deadline
        // would otherwise leave the second one delayed too.
        const delayed = first;
        first = false;
        const socket = await Bun.connect(opts);
        if (delayed) await Bun.sleep(600);
        return socket;
      },
      logger: silent,
      // Smaller than one banner, so the pending attempt crosses the cap the
      // way a stall would; that must not arm the connection's timer.
      maxBufferedBytes: 64,
      policy: {
        allow: [],
        allowPrivate: [{ host: "tunnel.test", port: talker.port }],
      },
      port: 0,
      resolve: async () => ["127.0.0.1", "127.0.0.1"],
      stallTimeoutMs: stallMs,
    });
    try {
      const talk = await connect(late.port);
      talk.send(request(`CONNECT tunnel.test:${talker.port} HTTP/1.1`));
      // Not reading while A arrives, is abandoned, and the stall deadline
      // passes: a timer A armed against this connection would fire here.
      talk.stopReading();
      await Bun.sleep(800 + stallMs);
      talk.resumeReading();
      expect(
        await talk.waitFor("200 Connection Established", 10_000),
      ).toStartWith("HTTP/1.1 200 Connection Established");
      // The winner's banner is what the client gets, and only after the 200.
      const seen = await talk.waitFor(banner(2), 10_000);
      expect(seen.indexOf("200 Connection Established")).toBeLessThan(
        seen.indexOf(banner(2)),
      );
      talk.sendBytes(clientHello({ serverNames: ["tunnel.test"] }));
      talk.send("before");
      expect(await talk.waitFor("before", 10_000)).toContain("before");
      talk.send("after");
      expect(await talk.waitFor("after", 10_000)).toContain("after");
      // Not one fragment of A: the sentinel is short enough that a partial
      // leak could not hide behind the client's transcript cap.
      expect(talk.text()).not.toContain("server-first-banner-1");
      expect(talk.isClosed()).toBe(false);
      talk.close();
    } finally {
      late.stop();
      talker.stop(true);
    }
  }, 30_000);

  test("a dead address does not fail a destination with a live one", async () => {
    const failover = await startEgressProxy({
      selfAddresses: noSelf,
      connectTimeoutMs: 2_000,
      logger: silent,
      policy: {
        allow: [],
        allowPrivate: [{ host: "dual.test", port: upstreamPort }],
      },
      port: 0,
      // 127.0.0.2 is loopback with nothing listening; both addresses pass
      // the same policy, so the second must still be tried.
      resolve: async () => ["127.0.0.2", "127.0.0.1"],
    });
    try {
      const talk = await connect(failover.port);
      talk.send(
        request(`GET http://dual.test:${upstreamPort}/failover HTTP/1.1`),
      );
      expect(await talk.waitFor("upstream /failover", 15_000)).toContain(
        "HTTP/1.1 200",
      );
      talk.close();
    } finally {
      failover.stop();
    }
  }, 30_000);

  test("an oversized request head is refused instead of buffered", async () => {
    const talk = await connect(proxy.port);
    talk.send(
      `GET http://gateway.test/ HTTP/1.1\r\nx-pad: ${"a".repeat(20_000)}\r\n`,
    );
    expect(await talk.waitFor("431")).toContain("too large");
    talk.close();
  });
});

const HEAD_200 = "HTTP/1.1 200 Connection Established\r\n\r\n";

const END = Symbol("end");
/**
 * Holds the script until the test opens `scriptGate`: the test acts in the
 * middle of an answer, and goes on only once the proxy has seen it act.
 */
const GATE = Symbol("gate");

type Gate = { open(): void; passed: Promise<void> };

function closedGate(): Gate {
  let open = (): void => undefined;
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, passed };
}

let scriptGate = closedGate();

/** What `scripted.test` writes for each path, one write per element. */
const SCRIPTS: Record<string, Array<string | typeof END | typeof GATE>> = {
  "/continue": [
    "HTTP/1.1 100 Continue\r\n\r\n",
    "HTTP/1.1 201 Created\r\ncontent-length: 4\r\n\r\ndone",
  ],
  // A body-less answer with a forged answer in the same write behind it.
  "/head-forged": [
    "HTTP/1.1 200 OK\r\ncontent-length: 6\r\n\r\nHTTP/1.1 200 OK\r\ncontent-length: 6\r\n\r\nforged",
  ],
  "/no-content-forged": [
    "HTTP/1.1 204 No Content\r\n\r\nHTTP/1.1 200 OK\r\ncontent-length: 6\r\n\r\nforged",
  ],
  "/gated-ok": [GATE, "HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok"],
  "/gated-body": ["HTTP/1.1 200 OK\r\ncontent-length: 4\r\n\r\nok", GATE, "ok"],
  // Answers before the upload is over, as an auth failure does.
  "/early-401": ["HTTP/1.1 401 Unauthorized\r\ncontent-length: 2\r\n\r\nno"],
  "/eof": ["HTTP/1.1 200 OK\r\n\r\nall of it", END],
  "/http10": ["HTTP/1.0 200 OK\r\ncontent-length: 2\r\n\r\nok"],
  "/short": ["HTTP/1.1 200 OK\r\ncontent-length: 10\r\n\r\nabc", END],
  "/huge-head": [
    `HTTP/1.1 200 OK\r\nx-pad: ${"a".repeat(20_000)}`,
    "\r\ncontent-length: 2\r\n\r\nok",
  ],
  // Stays open after the body, as Bun.serve does after an async answer.
  "/keep-alive": [
    "HTTP/1.1 200 OK\r\nConnection: keep-alive, X-Hop\r\n",
    "Keep-Alive: timeout=5\r\nX-Hop: 1\r\nX-End-To-End: kept\r\n",
    "content-length: 2\r\n\r\nok",
  ],
  "/torn": ["HTTP/1.1 200 OK\r\ncontent-le", END],
};

function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const out = new Uint8Array(left.byteLength + right.byteLength);
  out.set(left, 0);
  out.set(right, left.byteLength);
  return out;
}

async function waitFor(
  condition: () => boolean,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await Bun.sleep(20);
  }
  return false;
}

/** The fields of the "fell behind" warning among the proxy's log lines. */
function fellBehindFields(
  lines: string[],
): Record<string, unknown> | undefined {
  const line = lines.find((text) => text.includes("fell behind"));
  return line === undefined
    ? undefined
    : (JSON.parse(line) as { fields?: Record<string, unknown> }).fields;
}

function request(...lines: string[]): string {
  return `${lines.join("\r\n")}\r\n\r\n`;
}

type Conversation = {
  byteCount(): number;
  close(): void;
  isClosed(): boolean;
  send(text: string): void;
  sendBytes(bytes: Uint8Array): void;
  waitForBody(count: number, timeoutMs?: number): Promise<number>;
  /** Stop draining without closing — a client the proxy has to give up on. */
  stopReading(): void;
  resumeReading(): void;
  /** The last bytes received, kept however long the transfer was. */
  tail(): string;
  text(): string;
  waitFor(needle: string, timeoutMs?: number): Promise<string>;
  waitForBytes(count: number, timeoutMs?: number): Promise<number>;
};

/**
 * `slowReadMs` burns CPU inside the data handler so the client stops
 * draining its socket: that is what forces the proxy into a partial write
 * and makes the drain path run at all.
 */
async function connect(
  port: number,
  slowReadMs = 0,
  // Another loopback spelling is another client to a dual-stack listener.
  hostname = "127.0.0.1",
): Promise<Conversation> {
  let received = "";
  let last = "";
  let bytes = 0;
  let headerBytes: number | null = null;
  let closed = false;
  // The client has to respect backpressure too, or a megabyte-scale send
  // silently truncates and the test blames the proxy.
  let outbox: Uint8Array | null = null;
  const drainOutbox = (target: { write(data: Uint8Array): number }): void => {
    while (outbox !== null) {
      const written = Math.max(0, target.write(outbox));
      if (written >= outbox.byteLength) {
        outbox = null;
        return;
      }
      if (written === 0) return;
      outbox = outbox.subarray(written);
    }
  };
  const socket = await Bun.connect({
    hostname,
    port,
    socket: {
      close() {
        closed = true;
      },
      drain(peer) {
        drainOutbox(peer);
      },
      data(_socket, chunk) {
        if (slowReadMs > 0) {
          const until = Bun.nanoseconds() + slowReadMs * 1_000_000;
          while (Bun.nanoseconds() < until) {
            // spin
          }
        }
        bytes += chunk.byteLength;
        const decoded = new TextDecoder().decode(chunk);
        // A megabyte-scale transfer is measured, not accumulated.
        if (received.length < 64 * 1024) received += decoded;
        last = (last + decoded).slice(-4096);
        if (headerBytes === null) {
          const end = received.indexOf("\r\n\r\n");
          if (end >= 0) headerBytes = end + 4;
        }
      },
    },
  });
  const sendBytes = (encoded: Uint8Array): void => {
    outbox = outbox === null ? encoded : concatBytes(outbox, encoded);
    drainOutbox(socket);
  };
  return {
    byteCount(): number {
      return bytes;
    },
    close(): void {
      socket.end();
    },
    isClosed(): boolean {
      return closed;
    },
    send(text: string): void {
      sendBytes(new TextEncoder().encode(text));
    },
    sendBytes,
    stopReading(): void {
      // Untyped in bun-types; see the note on `reader` in proxy-sockets.ts.
      (socket as unknown as { pause(): boolean }).pause();
    },
    resumeReading(): void {
      (socket as unknown as { resume(): boolean }).resume();
    },
    tail(): string {
      return last;
    },
    text(): string {
      return received;
    },
    // Counting the response head as payload would let a transfer that is
    // short by exactly the head still satisfy `>= BIG.length`.
    async waitForBody(count: number, timeoutMs = 20_000): Promise<number> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (headerBytes !== null && bytes - headerBytes >= count) {
          return bytes - headerBytes;
        }
        if (closed) {
          throw new Error(`closed after ${bytes} bytes, head ${headerBytes}`);
        }
        await Bun.sleep(10);
      }
      throw new Error(
        `timed out after ${bytes} bytes; wanted ${count} of body`,
      );
    },
    async waitForBytes(count: number, timeoutMs = 20_000): Promise<number> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (bytes >= count) return bytes;
        // A short read and a truncated transfer are different failures, and
        // returning the byte count for both once read as "slow" what was a
        // connection the proxy had closed.
        if (closed) throw new Error(`closed after ${bytes} of ${count} bytes`);
        await Bun.sleep(10);
      }
      throw new Error(`timed out after ${bytes} of ${count} bytes`);
    },
    async waitFor(needle: string, timeoutMs = 5_000): Promise<string> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (received.includes(needle)) return received;
        await Bun.sleep(10);
      }
      throw new Error(
        `timed out waiting for ${JSON.stringify(needle)}; saw ${JSON.stringify(received)}`,
      );
    },
  };
}

describe("the system resolver", () => {
  test("asks libc on every call, so a restarted upstream is followed", async () => {
    const answers = ["10.0.0.7", "10.0.0.9"];
    const lookup = spyOn(Bun.dns, "lookup").mockImplementation(
      async () =>
        [{ address: answers.shift() ?? "", family: 4, ttl: 600 }] as never,
    );
    try {
      expect(await systemResolver("localstack")).toEqual(["10.0.0.7"]);
      // The first answer came with a TTL of 600s and still was not kept.
      expect(await systemResolver("localstack")).toEqual(["10.0.0.9"]);
      expect(lookup.mock.calls).toEqual([
        ["localstack", { backend: "libc" }],
        ["localstack", { backend: "libc" }],
      ]);
    } finally {
      lookup.mockRestore();
    }
  });
});
