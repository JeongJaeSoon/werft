import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { Socket, TCPSocketListener } from "bun";
import {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
} from "./credential.ts";
import type { EgressDenial } from "./denial-report.ts";
import { createForwardAllow } from "./forward-allow.ts";
import type { ProxyLogger } from "./logger.ts";
import type { EgressResolver } from "./policy.ts";
import { type EgressProxyServer, startEgressProxy } from "./proxy.ts";

const silent: ProxyLogger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

const basic = (password: string) => `Basic ${btoa(`werft:${password}`)}`;

const PUBLIC = {
  decision: "allow",
  network: "public",
  deny: ["db.internal", "10.9.9.9"],
  credential_hosts: [],
};
const PRIVATE = { ...PUBLIC, network: "private", recheck: true };
const NOT_LISTED = { decision: "deny", reason: "not_listed" };

type Served = { status: number; body?: unknown };

/** What the fake authorizer answers, and what it was asked. */
const authority = {
  forward: (): Served => ({ status: 200, body: NOT_LISTED }),
  privateDeny: (): Served => ({ status: 200, body: { deny: ["db.internal"] } }),
  asked: [] as Array<{
    token: string;
    host: string;
    port: number;
    client: string;
  }>,
};

const names: Record<string, string[]> = {
  "api.example.com": ["93.184.216.34"],
  "inside.example.com": ["10.0.0.7"],
  "own.example.com": ["10.9.9.9"],
  "mixed.example.com": ["93.184.216.34", "10.0.0.7"],
  "nas.corp": ["10.0.0.7"],
  "loop.corp": ["127.0.0.1"],
  "meta.corp": ["169.254.169.254"],
  "public.corp": ["93.184.216.34"],
  "gateway.internal": ["10.0.0.2"],
  "llm.corp": ["10.0.5.20"],
  // On the operator's public list, yet answering a private address.
  "floor.example.com": ["10.0.0.8"],
};
const resolve: EgressResolver = async (host) => {
  // As the OS resolver does, an address resolves to itself.
  if (/^[0-9.]+$/.test(host) || host.includes(":")) return [host];
  const found = names[host];
  if (found === undefined) throw new Error("NXDOMAIN");
  return found;
};

let authorizer: ReturnType<typeof Bun.serve>;
let upstream: TCPSocketListener<undefined>;
let proxy: EgressProxyServer;
let older: EgressProxyServer;
const dialled: string[] = [];
const reported: EgressDenial[] = [];

beforeAll(async () => {
  authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/forward") authority.asked.push(await request.json());
      const served =
        path === "/forward"
          ? authority.forward()
          : path === "/private-deny"
            ? authority.privateDeny()
            : { status: 404 };
      return served.body === undefined
        ? new Response(null, { status: served.status })
        : Response.json(served.body, { status: served.status });
    },
  });
  // Every address the proxy dials arrives here; a request is answered and
  // the connection kept, a tunnel's bytes go nowhere.
  upstream = Bun.listen<undefined>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, chunk) {
        if (new TextDecoder().decode(chunk).startsWith("GET ")) {
          socket.write("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok");
        }
      },
    },
  });
  const start = (recheckIntervalMs: number, recheckGraceMs: number) =>
    startEgressProxy({
      selfAddresses: () => [],
      logger: silent,
      policy: {
        allow: [{ host: "floor.example.com", port: 443 }],
        allowPrivate: [{ host: "gateway.internal", port: 8080 }],
      },
      gateway: { host: "gateway.internal", port: 8080 },
      port: 0,
      resolve,
      handshakeTimeoutMs: 60_000,
      connect: (options) => {
        dialled.push(options.hostname);
        return Bun.connect({
          hostname: "127.0.0.1",
          port: upstream.port,
          socket: options.socket,
        });
      },
      reportDenial: (denial) => reported.push(denial),
      forwardAllow: createForwardAllow({
        authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
        token: "proxy-bearer",
        logger: silent,
        resolve,
        refusalMemoryMs: 0,
        recheckIntervalMs,
        recheckGraceMs,
        rules: {
          addressKeys,
          addressMemory,
          denyOf,
          installationHosts,
          installationRefusal,
          privateRefusal,
        },
      }),
    });
  proxy = await start(30, 150);
  older = await startEgressProxy({
    selfAddresses: () => [],
    logger: silent,
    policy: { allow: [], allowPrivate: [] },
    port: 0,
    resolve,
  });
});

afterAll(() => {
  proxy.stop();
  older.stop();
  authorizer.stop(true);
  upstream.stop(true);
});

beforeEach(() => {
  authority.forward = () => ({ status: 200, body: NOT_LISTED });
  authority.privateDeny = () => ({
    status: 200,
    body: { deny: ["db.internal"] },
  });
  authority.asked.length = 0;
  dialled.length = 0;
  reported.length = 0;
});

/** A client connection to the proxy: what it was sent, and when it closed. */
async function client(port: number) {
  let text = "";
  let closed = false;
  const socket: Socket<undefined> = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      data(_socket, chunk) {
        text += new TextDecoder().decode(chunk);
      },
      close() {
        closed = true;
      },
    },
  });
  const until = async (done: () => boolean, ms = 3_000) => {
    const end = Date.now() + ms;
    while (!done() && Date.now() < end) await Bun.sleep(5);
  };
  return {
    socket,
    text: () => text,
    closed: () => closed,
    async send(head: string): Promise<string> {
      const from = text.length;
      socket.write(`${head}\r\n\r\n`);
      await until(() => closed || text.slice(from).includes("\r\n\r\n"));
      // A forwarded answer's body follows its head.
      await Bun.sleep(20);
      return text.slice(from);
    },
    until,
  };
}

const connect = (host: string, token = `wed_${crypto.randomUUID()}`) =>
  `CONNECT ${host} HTTP/1.1\r\nproxy-authorization: ${basic(token)}`;

describe("a destination off the lists, asked about", () => {
  test("a destination the workspace allows opens without a restart", async () => {
    const token = `wed_${crypto.randomUUID()}`;
    const first = await client(proxy.port);
    expect(await first.send(connect("api.example.com:443", token))).toContain(
      "HTTP/1.1 403",
    );
    authority.forward = () => ({ status: 200, body: PUBLIC });
    const second = await client(proxy.port);
    expect(
      await second.send(connect("api.example.com:443", token)),
    ).toStartWith("HTTP/1.1 200");
    expect(dialled).toEqual(["93.184.216.34"]);
    const asked = {
      token,
      host: "api.example.com",
      port: 443,
      client: "127.0.0.1",
      features: ["entry-rules"],
    };
    expect(authority.asked).toEqual([asked, asked]);
    second.socket.end();
  });

  test("a refusal keeps the lists' words and is not reported again", async () => {
    const answer = await (await client(proxy.port)).send(
      connect("api.example.com:443"),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(answer).toContain(
      "egress denied: destination is not allowlisted (api.example.com:443)",
    );
    expect(reported).toEqual([]);
    expect(dialled).toEqual([]);
  });

  test("an authorizer that cannot be asked opens nothing and answers 503", async () => {
    for (const served of [
      { status: 500 },
      { status: 401 },
      { status: 503 },
      { status: 200, body: { decision: "allow" } },
    ]) {
      authority.forward = () => served;
      const answer = await (await client(proxy.port)).send(
        connect("api.example.com:443"),
      );
      expect(answer).toStartWith("HTTP/1.1 503");
      expect(answer).toContain("retry-after: 1\r\n");
      expect(answer).toContain("allow list could not be read");
    }
    expect(dialled).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("an older API is told of the refusal the old way", async () => {
    authority.forward = () => ({ status: 404 });
    const token = `wed_${crypto.randomUUID()}`;
    const answer = await (await client(proxy.port)).send(
      connect("api.example.com:443", token),
    );
    expect(answer).toContain(
      "egress denied: destination is not allowlisted (api.example.com:443)",
    );
    expect(reported).toEqual([{ token, host: "api.example.com", port: 443 }]);
  });

  test("the worker gateway is never asked about", async () => {
    authority.forward = () => ({ status: 500 });
    const answer = await (await client(proxy.port)).send(
      `GET http://gateway.internal:8080/v1/heartbeat HTTP/1.1\r\nhost: gateway.internal:8080\r\nproxy-authorization: ${basic(`wed_${crypto.randomUUID()}`)}`,
    );
    expect(answer).toStartWith("HTTP/1.1 200");
    expect(authority.asked).toEqual([]);
  });

  test("a host the lists refuse by their own rule is not asked about", async () => {
    authority.forward = () => ({ status: 200, body: PRIVATE });
    const answer = await (await client(proxy.port)).send(
      connect("floor.example.com:443", `wed_${crypto.randomUUID()}`),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(answer).toContain("10.0.0.8 is private, not public");
    expect(authority.asked).toEqual([]);
    expect(dialled).toEqual([]);
  });

  test("a request without a token is not asked about", async () => {
    authority.forward = () => ({ status: 200, body: PUBLIC });
    const answer = await (await client(proxy.port)).send(
      "CONNECT api.example.com:443 HTTP/1.1",
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(authority.asked).toEqual([]);
  });

  test("a proxy with no authorizer decides by its lists alone", async () => {
    const answer = await (await client(older.port)).send(
      connect("api.example.com:443"),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(authority.asked).toEqual([]);
  });
});

describe("an allowed row is held to its network", () => {
  test("a public row whose name answers a private address is refused", async () => {
    authority.forward = () => ({ status: 200, body: PUBLIC });
    for (const host of ["inside.example.com:443", "mixed.example.com:443"]) {
      const answer = await (await client(proxy.port)).send(connect(host));
      expect(answer).toStartWith("HTTP/1.1 403");
      expect(answer).toContain("10.0.0.7 is private, not public");
    }
    expect(dialled).toEqual([]);
  });

  test("a public row whose name answers the installation's own address is refused", async () => {
    authority.forward = () => ({ status: 200, body: PUBLIC });
    authority.forward = () => ({
      status: 200,
      body: { ...PUBLIC, deny: ["db.internal", "93.184.216.34"] },
    });
    const answer = await (await client(proxy.port)).send(
      connect("api.example.com:443"),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(answer).toContain(
      "egress denied: the destination is not reachable directly (api.example.com:443)",
    );
    expect(answer).not.toContain("93.184.216.34");
    expect(dialled).toEqual([]);
  });

  test("a private row whose name answers a public address is refused", async () => {
    authority.forward = () => ({ status: 200, body: PRIVATE });
    const answer = await (await client(proxy.port)).send(
      connect("public.corp:443"),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(dialled).toEqual([]);
  });

  test("a private row is not dialled at a loopback address", async () => {
    authority.forward = () => ({ status: 200, body: PRIVATE });
    const answer = await (await client(proxy.port)).send(
      connect("loop.corp:443"),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(dialled).toEqual([]);
  });

  test("a private row is not dialled at one of the installation's own", async () => {
    authority.forward = () => ({
      status: 200,
      body: { ...PRIVATE, deny: ["db.internal", "10.0.0.7"] },
    });
    const answer = await (await client(proxy.port)).send(
      connect("nas.corp:443"),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(dialled).toEqual([]);
  });

  test("a metadata address is refused whatever the row says", async () => {
    authority.forward = () => ({ status: 200, body: PRIVATE });
    const answer = await (await client(proxy.port)).send(
      connect("meta.corp:80"),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(answer).toContain("169.254.169.254");
    expect(dialled).toEqual([]);
  });

  test("the address of a credential route's host, as a literal, is refused", async () => {
    authority.forward = () => ({
      status: 200,
      body: { ...PRIVATE, credential_hosts: ["llm.corp"] },
    });
    const answer = await (await client(proxy.port)).send(
      connect("10.0.5.20:8443"),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(dialled).toEqual([]);
  });

  test("a private row is dialled once the hosts are told again", async () => {
    authority.forward = () => ({ status: 200, body: PRIVATE });
    const tunnel = await client(proxy.port);
    expect(await tunnel.send(connect("nas.corp:443"))).toStartWith(
      "HTTP/1.1 200",
    );
    expect(dialled).toEqual(["10.0.0.7"]);
    tunnel.socket.end();
  });

  test("a private row writes nothing when the hosts cannot be told at connection", async () => {
    authority.forward = () => ({ status: 200, body: PRIVATE });
    authority.privateDeny = () => ({ status: 503 });
    const answer = await (await client(proxy.port)).send(
      connect("nas.corp:443"),
    );
    expect(answer).toStartWith("HTTP/1.1 503");
    expect(answer).not.toContain("200 Connection Established");
    expect(dialled).toEqual(["10.0.0.7"]);
  });

  test("a private row whose address the installation took since is refused at connection", async () => {
    authority.forward = () => ({ status: 200, body: PRIVATE });
    authority.privateDeny = () => ({
      status: 200,
      body: { deny: ["db.internal", "10.0.0.7"] },
    });
    const answer = await (await client(proxy.port)).send(
      connect("nas.corp:443"),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(answer).not.toContain("200 Connection Established");
  });
});

describe("an open connection on an allowed row", () => {
  test("a removed row closes its open tunnel at the next ask", async () => {
    authority.forward = () => ({ status: 200, body: PUBLIC });
    const tunnel = await client(proxy.port);
    expect(await tunnel.send(connect("api.example.com:443"))).toStartWith(
      "HTTP/1.1 200",
    );
    await Bun.sleep(100);
    expect(tunnel.closed()).toBe(false);
    authority.forward = () => ({ status: 200, body: NOT_LISTED });
    await tunnel.until(tunnel.closed);
    expect(tunnel.closed()).toBe(true);
  });

  test("an open tunnel outlives the authorizer by the grace and no longer", async () => {
    authority.forward = () => ({ status: 200, body: PUBLIC });
    const tunnel = await client(proxy.port);
    expect(await tunnel.send(connect("api.example.com:443"))).toStartWith(
      "HTTP/1.1 200",
    );
    authority.forward = () => ({ status: 503 });
    const outage = Date.now();
    await Bun.sleep(90);
    expect(tunnel.closed()).toBe(false);
    await tunnel.until(tunnel.closed);
    expect(tunnel.closed()).toBe(true);
    // The grace is 150 ms from the last allowed answer in this proxy.
    expect(Date.now() - outage).toBeGreaterThanOrEqual(90);
  });

  test("the next request is refused though its upstream connection is kept", async () => {
    authority.forward = () => ({ status: 200, body: PUBLIC });
    const token = `wed_${crypto.randomUUID()}`;
    const kept = await client(proxy.port);
    const request = `GET http://api.example.com/ HTTP/1.1\r\nhost: api.example.com\r\nconnection: keep-alive\r\nproxy-authorization: ${basic(token)}`;
    const first = await kept.send(request);
    expect(first).toStartWith("HTTP/1.1 200");
    expect(kept.closed()).toBe(false);
    authority.forward = () => ({ status: 200, body: NOT_LISTED });
    const again = await kept.send(request);
    expect(again).toStartWith("HTTP/1.1 403");
    expect(dialled).toEqual(["93.184.216.34"]);
  });

  test("a kept connection's next exchange elsewhere is not cut with the row", async () => {
    authority.forward = () => ({ status: 200, body: PUBLIC });
    const auth = `proxy-authorization: ${basic(`wed_${crypto.randomUUID()}`)}`;
    const kept = await client(proxy.port);
    const first = await kept.send(
      `GET http://api.example.com/ HTTP/1.1\r\nhost: api.example.com\r\nconnection: keep-alive\r\n${auth}`,
    );
    expect(first).toStartWith("HTTP/1.1 200");
    const second = await kept.send(
      `GET http://gateway.internal:8080/ HTTP/1.1\r\nhost: gateway.internal:8080\r\nconnection: keep-alive\r\n${auth}`,
    );
    expect(second).toStartWith("HTTP/1.1 200");
    authority.forward = () => ({ status: 200, body: NOT_LISTED });
    await Bun.sleep(150);
    expect(kept.closed()).toBe(false);
    expect(authority.asked.map((asked) => asked.host)).toEqual([
      "api.example.com",
    ]);
    expect(dialled).toEqual(["93.184.216.34", "10.0.0.2"]);
  });
});

describe("an address whose entries name methods or paths", () => {
  const ruled = (rules: unknown[]) => () => ({
    status: 200,
    body: { ...PUBLIC, rules },
  });
  const READ_ONLY = {
    kind: "allow",
    methods: ["GET", "HEAD", "OPTIONS"],
    path_patterns: [],
  };
  const auth = () =>
    `proxy-authorization: ${basic(`wed_${crypto.randomUUID().replaceAll("-", "")}`)}`;
  const plain = (method: string, path: string, ...headers: string[]) =>
    [
      `${method} http://api.example.com${path} HTTP/1.1`,
      "host: api.example.com",
      ...headers,
      auth(),
    ].join("\r\n");

  test("read only lets a plain GET through and refuses a POST before dialling", async () => {
    authority.forward = ruled([READ_ONLY]);
    expect(
      await (await client(proxy.port)).send(plain("GET", "/")),
    ).toStartWith("HTTP/1.1 200");
    expect(dialled).toEqual(["93.184.216.34"]);
    const post = await (await client(proxy.port)).send(
      plain("POST", "/", "content-length: 0"),
    );
    expect(post).toStartWith("HTTP/1.1 403");
    expect(post).toContain(
      "egress denied: method POST is not allowed (api.example.com:80)",
    );
    expect(dialled).toEqual(["93.184.216.34"]);
    expect(authority.asked.map((asked) => asked.host)).toEqual([
      "api.example.com",
      "api.example.com",
    ]);
  });

  test("a method override header is judged as a method too", async () => {
    authority.forward = ruled([READ_ONLY]);
    const overridden = await (await client(proxy.port)).send(
      plain("POST", "/", "content-length: 0", "x-http-method-override: GET"),
    );
    expect(overridden).toStartWith("HTTP/1.1 403");
    expect(overridden).toContain("method POST is not allowed");
    const tunnelled = await (await client(proxy.port)).send(
      plain("GET", "/", "x-method-override: DELETE"),
    );
    expect(tunnelled).toStartWith("HTTP/1.1 403");
    expect(tunnelled).toContain("method DELETE is not allowed");
    expect(dialled).toEqual([]);
  });

  test("a path off the patterns, or one read otherwise, is refused", async () => {
    authority.forward = ruled([
      { kind: "allow", methods: null, path_patterns: ["^/v1/"] },
    ]);
    expect(
      await (await client(proxy.port)).send(plain("GET", "/v1/items")),
    ).toStartWith("HTTP/1.1 200");
    const off = await (await client(proxy.port)).send(plain("GET", "/admin"));
    expect(off).toStartWith("HTTP/1.1 403");
    expect(off).toContain("egress denied: the path is not allowed");
    // The URL parser would send `/admin`; the path as written is refused.
    const back = await (await client(proxy.port)).send(
      plain("GET", "/v1/../admin"),
    );
    expect(back).toStartWith("HTTP/1.1 403");
    expect(back).toContain("dot or empty segment");
    expect(dialled).toEqual(["93.184.216.34"]);
  });

  test("a backtracking block pattern refuses its path", async () => {
    authority.forward = ruled([
      { kind: "allow", methods: null, path_patterns: [] },
      { kind: "block", methods: null, path_patterns: ["^/((a+)+$|a+!$)"] },
    ]);
    const blocked = await (await client(proxy.port)).send(
      plain("GET", `/${"a".repeat(28)}!`),
    );
    expect(blocked).toStartWith("HTTP/1.1 403");
    expect(blocked).toContain("method GET is blocked on this path");
    expect(dialled).toEqual([]);
  });

  test("a rule that cannot be read refuses, block or allow", async () => {
    for (const kind of ["block", "allow"]) {
      authority.forward = ruled([
        ...(kind === "block" ? [READ_ONLY] : []),
        { kind, methods: null, path_patterns: ["(a"] },
      ]);
      const answer = await (await client(proxy.port)).send(plain("GET", "/a"));
      expect(answer).toStartWith("HTTP/1.1 403");
      expect(answer).toContain("an entry's rule could not be read");
    }
    expect(dialled).toEqual([]);
  });

  test("a tunnel to such an address is refused: nothing inside it is read", async () => {
    authority.forward = ruled([READ_ONLY]);
    const answer = await (await client(proxy.port)).send(
      connect("api.example.com:443"),
    );
    expect(answer).toStartWith("HTTP/1.1 403");
    expect(answer).toContain("which a tunnel does not carry");
    expect(dialled).toEqual([]);
  });

  test("a kept connection's next request is judged by the rules told then", async () => {
    authority.forward = ruled([READ_ONLY]);
    const kept = await client(proxy.port);
    const request = plain("GET", "/", "connection: keep-alive");
    expect(await kept.send(request)).toStartWith("HTTP/1.1 200");
    authority.forward = ruled([
      { kind: "allow", methods: ["POST"], path_patterns: [] },
    ]);
    const again = await kept.send(request);
    expect(again).toStartWith("HTTP/1.1 403");
    expect(again).toContain("method GET is not allowed");
  });

  test("rules the proxy cannot read open nothing", async () => {
    authority.forward = ruled([
      { kind: "allow", methods: [], path_patterns: [] },
    ]);
    expect(
      await (await client(proxy.port)).send(plain("GET", "/")),
    ).toStartWith("HTTP/1.1 503");
    expect(dialled).toEqual([]);
  });
});
