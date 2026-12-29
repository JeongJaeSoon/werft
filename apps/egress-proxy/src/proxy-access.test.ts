import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mint } from "@werft-ai/system/wire-values";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import { clientHello } from "@werft-ai/testkit/tls-client-hello";
import type { Socket, TCPSocketListener } from "bun";
import {
  type AccessCounts,
  type AccessKey,
  startAccessReports,
} from "./access-report.ts";
import {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
} from "./credential.ts";
import { createForwardAllow } from "./forward-allow.ts";
import type { ProxyLogger } from "./logger.ts";
import type { EgressResolver } from "./policy.ts";
import {
  type EgressProxyOptions,
  type EgressProxyServer,
  startEgressProxy,
} from "./proxy.ts";

const silent: ProxyLogger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

const TOKEN = mint("egressTraceId");
const basic = (user: string) => `Basic ${btoa(`${user}:none`)}`;
// Without `keep-alive` the proxy does not keep the upstream connection.
const ANSWER =
  "HTTP/1.1 200 OK\r\nconnection: keep-alive\r\ncontent-length: 2\r\n\r\nok";
const PONG = "pong!";

/** Each exchange the proxy counted, with the bytes counted for it. */
const counted: Array<{ key: AccessKey; sent: number; received: number }> = [];
const access: AccessCounts = {
  open(key) {
    const entry = { key, sent: 0, received: 0 };
    counted.push(entry);
    return {
      sent(bytes) {
        entry.sent += bytes;
      },
      received(bytes) {
        entry.received += bytes;
      },
    };
  },
};

const resolve: EgressResolver = async (host) => {
  const found: Record<string, string[]> = {
    "api.example.com": ["93.184.216.34"],
    "registry.example.com": ["93.184.216.40"],
    "nas.corp": ["10.0.0.7"],
  };
  const addresses = found[host];
  if (addresses === undefined) throw new Error("NXDOMAIN");
  return addresses;
};

let forwardAnswer: (path: string) => Response | Promise<Response>;
let authorizer: ReturnType<typeof startFakeEgressAuthorizer>;
let upstream: TCPSocketListener<undefined>;
let proxy: EgressProxyServer;
let stuck: EgressProxyServer;
let gatewayed: EgressProxyServer;
let stuckReports: ReturnType<typeof startAccessReports>;
let hung: ReturnType<typeof startFakeEgressAuthorizer>;
/** What the upstream read, in bytes. */
let upstreamRead = 0;
/** What the proxy with a gateway said it did. */
const gatewayLog: string[] = [];
/** The upstream connections that have answered a request. */
const answered = new WeakSet<object>();

const startWith = (more: Partial<EgressProxyOptions>) =>
  startEgressProxy({
    selfAddresses: () => [],
    logger: silent,
    policy: {
      allow: [{ host: "registry.example.com", port: 80 }],
      allowPrivate: [],
    },
    port: 0,
    resolve,
    handshakeTimeoutMs: 60_000,
    undecidedHold: { ms: 60, backoffMs: [10] },
    connect: (options) =>
      Bun.connect({
        hostname: "127.0.0.1",
        port: upstream.port,
        socket: options.socket,
      }),
    forwardAllow: createForwardAllow({
      authorizerUrl: authorizer.url,
      token: "authorizer-secret",
      logger: silent,
      resolve,
      refusalMemoryMs: 0,
      recheckIntervalMs: 60_000,
      recheckGraceMs: 60_000,
      rules: {
        addressKeys,
        addressMemory,
        denyOf,
        installationHosts,
        installationRefusal,
        privateRefusal,
      },
    }),
    ...more,
  });

beforeAll(async () => {
  authorizer = startFakeEgressAuthorizer(({ path, body }) =>
    body.includes('"mark":true')
      ? Response.json({ decision: "allow" })
      : forwardAnswer(path),
  );
  upstream = Bun.listen<undefined>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, chunk) {
        upstreamRead += chunk.byteLength;
        const text = new TextDecoder().decode(chunk);
        // As a server that stopped listening does to a kept connection.
        if (text.startsWith("GET /again") && answered.has(socket)) {
          socket.end();
          return;
        }
        answered.add(socket);
        socket.write(text.startsWith("GET ") ? ANSWER : PONG);
      },
    },
  });
  // An authorizer that takes the counts and never answers.
  hung = startFakeEgressAuthorizer(() => new Promise<Response>(() => {}));
  stuckReports = startAccessReports({
    authorizerUrl: hung.url,
    token: "authorizer-secret",
    logger: silent,
    intervalMs: 10,
  });
  proxy = await startWith({ access });
  stuck = await startWith({ access: stuckReports });
  // Calls to the gateway are the ones sent again down a new connection.
  gatewayed = await startWith({
    access,
    logger: { ...silent, info: (message) => gatewayLog.push(message) },
    gateway: { host: "api.example.com", port: 80 },
  });
});

afterAll(async () => {
  proxy.stop();
  stuck.stop();
  gatewayed.stop();
  await stuckReports.stop();
  authorizer.stop();
  hung.stop();
  upstream.stop(true);
});

beforeEach(() => {
  forwardAnswer = () =>
    Response.json({
      decision: "allow",
      network: "public",
      deny: ["db.internal"],
      credential_hosts: [],
    });
  counted.length = 0;
  upstreamRead = 0;
});

async function client(port: number) {
  let text = "";
  const socket: Socket<undefined> = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      data(_socket, chunk) {
        text += new TextDecoder().decode(chunk);
      },
    },
  });
  return { socket, text: () => text };
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 300 && !done(); i++) await Bun.sleep(10);
};

const request = (url: string, token = TOKEN) =>
  `GET ${url} HTTP/1.1\r\nhost: ${new URL(url).host}\r\nconnection: keep-alive\r\nproxy-authorization: ${basic(token)}\r\n\r\n`;

describe("a failure in one connection of the forward proxy", () => {
  const words = () => new TypeError("could not send held-words");

  /** A proxy whose upstream connections are counted as they close. */
  async function failingProxy(
    more: Partial<EgressProxyOptions>,
    heard: (message: string) => void = () => {},
  ) {
    const lines: Array<[string, Record<string, unknown> | undefined]> = [];
    const log = (message: string, fields?: Record<string, unknown>) => {
      heard(message);
      lines.push([message, fields]);
    };
    const upstreams = { closed: 0 };
    const server = await startWith({
      logger: { debug: log, error: log, info: log, warn: log },
      connect: ({ socket }) =>
        Bun.connect({
          hostname: "127.0.0.1",
          port: upstream.port,
          socket: {
            ...socket,
            close(...given) {
              upstreams.closed += 1;
              return socket.close?.(...given);
            },
          },
        }),
      ...more,
    });
    const failed = () =>
      lines.filter(([message]) => message.startsWith("Work in the proxy"));
    return { server, lines, upstreams, failed };
  }

  test("before it is watched: it is answered 502 and its upstream closed", async () => {
    let failing = true;
    const allow = createForwardAllow({
      authorizerUrl: authorizer.url,
      token: "[REDACTED]",
      logger: silent,
      resolve,
      rules: {
        addressKeys,
        addressMemory,
        denyOf,
        installationHosts,
        installationRefusal,
        privateRefusal,
      },
    });
    const { server, lines, upstreams, failed } = await failingProxy({
      forwardAllow: {
        ...allow,
        watch(...given) {
          if (failing) throw words();
          return allow.watch(...given);
        },
      },
    });
    const talk = await client(server.port);
    talk.socket.write(request("http://api.example.com/one"));
    await until(() => talk.text() !== "" && upstreams.closed === 1);
    expect(talk.text()).toStartWith("HTTP/1.1 502 ");
    expect(upstreams.closed).toBe(1);
    failing = false;
    const next = await client(server.port);
    next.socket.write(request("http://api.example.com/one"));
    await until(() => next.text().endsWith("ok"));
    expect(next.text()).toStartWith("HTTP/1.1 200 ");
    expect(failed()).toEqual([
      [
        "Work in the proxy failed; only what it served ends",
        {
          work: "dispatch",
          error: "TypeError",
          at: expect.stringMatching(/^proxy-access\.test\.ts:\d+:\d+$/),
        },
      ],
    ]);
    expect(JSON.stringify(failed())).not.toContain("held-words");
    expect(JSON.stringify(lines)).not.toContain("held-words");
    next.socket.end();
    server.stop();
    allow.stop();
  });

  test("while its request is sent again: only that connection ends", async () => {
    let again = false;
    const { server, failed } = await failingProxy(
      { gateway: { host: "api.example.com", port: 80 } },
      (message) => {
        if (again && message === "Egress allowed") throw words();
        if (message.startsWith("Sending a request again")) again = true;
      },
    );
    const other = await client(server.port);
    other.socket.write(request("http://api.example.com/one"));
    await until(() => other.text().endsWith("ok"));
    const talk = await client(server.port);
    talk.socket.write(request("http://api.example.com/one"));
    await until(() => talk.text().endsWith("ok"));
    talk.socket.write(request("http://api.example.com/again"));
    await until(() => talk.text().includes(" 502 "));
    expect(talk.text().split("\r\n\r\nok")[1]).toStartWith("HTTP/1.1 502 ");
    expect(failed().map(([, fields]) => fields?.work)).toEqual(["redial"]);
    again = false;
    other.socket.write(request("http://api.example.com/two"));
    await until(() => other.text().split("\r\n\r\nok").length === 3);
    expect(other.text().split("\r\n\r\nok")).toHaveLength(3);
    other.socket.end();
    server.stop();
  });
});

describe("what the forward proxy counts", () => {
  test("a tunnel to an address the workspace allows is one connection, its bytes counted both ways", async () => {
    const talk = await client(proxy.port);
    talk.socket.write(
      `CONNECT api.example.com:443 HTTP/1.1\r\nproxy-authorization: ${basic(TOKEN)}\r\n\r\n`,
    );
    await until(() => talk.text().includes("200 Connection Established"));
    const hello = clientHello({ serverNames: ["api.example.com"] });
    talk.socket.write(hello);
    await until(() => counted[0]?.received === PONG.length);
    talk.socket.end();
    expect(counted).toEqual([
      {
        key: {
          token: TOKEN,
          route: "forward",
          routeRef: null,
          host: "api.example.com",
          port: 443,
          network: "public",
        },
        sent: hello.byteLength,
        received: PONG.length,
      },
    ]);
  });

  test("a plain request is one connection, and the next on the same connection another", async () => {
    const talk = await client(proxy.port);
    talk.socket.write(request("http://api.example.com/one"));
    await until(() => talk.text().endsWith("ok"));
    expect(talk.text()).toStartWith("HTTP/1.1 200");
    talk.socket.write(request("http://api.example.com/two"));
    await until(
      () => counted.length === 2 && counted[1]?.received === ANSWER.length,
    );
    talk.socket.end();
    expect(counted.map((one) => one.key.host)).toEqual([
      "api.example.com",
      "api.example.com",
    ]);
    expect(counted.map((one) => one.received)).toEqual([
      ANSWER.length,
      ANSWER.length,
    ]);
    // What each request put on the wire to the upstream, and no more.
    expect(counted[0]?.sent).toBeGreaterThan(0);
    expect((counted[0]?.sent ?? 0) + (counted[1]?.sent ?? 0)).toBe(
      upstreamRead,
    );
  });

  test("a private address is counted as private", async () => {
    forwardAnswer = () =>
      Response.json({
        decision: "allow",
        network: "private",
        deny: ["db.internal"],
        credential_hosts: [],
        recheck: true,
      });
    const talk = await client(proxy.port);
    talk.socket.write(request("http://nas.corp/x"));
    await until(() => talk.text().endsWith("ok"));
    talk.socket.end();
    expect(counted.map((one) => one.key.network)).toEqual(["private"]);
  });

  test("a connection refused once it is dialled is not counted", async () => {
    forwardAnswer = (path) =>
      path === "/private-deny"
        ? new Response(null, { status: 503 })
        : Response.json({
            decision: "allow",
            network: "private",
            deny: ["db.internal"],
            credential_hosts: [],
            recheck: true,
          });
    const talk = await client(proxy.port);
    talk.socket.write(request("http://nas.corp/x"));
    await until(() => talk.text().includes("503"));
    talk.socket.end();
    expect(talk.text()).toStartWith("HTTP/1.1 503");
    expect(counted).toEqual([]);
  });

  test("a request sent again down a new connection is counted once", async () => {
    const talk = await client(gatewayed.port);
    talk.socket.write(request("http://api.example.com/one"));
    await until(() => talk.text().endsWith("ok"));
    counted.length = 0;
    talk.socket.write(request("http://api.example.com/again"));
    await until(() => talk.text().split("\r\n\r\nok").length === 3);
    talk.socket.end();
    expect(talk.text().split("\r\n\r\nok")).toHaveLength(3);
    expect(gatewayLog).toContain(
      "Sending a request again: its kept connection had closed",
    );
    expect(counted).toHaveLength(1);
  });

  test("an address on the proxy's own lists is not counted, not even to the exchange before it", async () => {
    const talk = await client(proxy.port);
    talk.socket.write(request("http://api.example.com/one"));
    await until(() => talk.text().endsWith("ok"));
    talk.socket.write(request("http://registry.example.com/x"));
    await until(() => talk.text().split("\r\n\r\nok").length === 3);
    talk.socket.end();
    expect(counted.map((one) => [one.key.host, one.received])).toEqual([
      ["api.example.com", ANSWER.length],
    ]);
  });

  test("a request the workspace does not allow is refused and not counted", async () => {
    forwardAnswer = () =>
      Response.json({ decision: "deny", reason: "not_listed" });
    const talk = await client(proxy.port);
    talk.socket.write(request("http://api.example.com/x"));
    await until(() => talk.text().includes("403"));
    talk.socket.end();
    expect(talk.text()).toStartWith("HTTP/1.1 403");
    expect(counted).toEqual([]);
  });

  test("a counter that cannot report holds no connection: the tunnel opens and carries bytes", async () => {
    const talk = await client(stuck.port);
    talk.socket.write(
      `CONNECT api.example.com:443 HTTP/1.1\r\nproxy-authorization: ${basic(TOKEN)}\r\n\r\n`,
    );
    await until(() => talk.text().includes("200 Connection Established"));
    talk.socket.write(clientHello({ serverNames: ["api.example.com"] }));
    await until(() => talk.text().endsWith(PONG));
    // Let the reports try, and fail to be answered, while the tunnel stands.
    await Bun.sleep(100);
    talk.socket.end();
    expect(talk.text()).toEndWith(PONG);
  });
});
