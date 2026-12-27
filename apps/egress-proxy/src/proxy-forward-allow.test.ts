import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { mint } from "@werft-ai/system/wire-values";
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

/** The "Egress allowed" lines of the proxy under test. */
const allowedLines: Array<Record<string, unknown>> = [];
const recording: ProxyLogger = {
  ...silent,
  info(message, fields) {
    if (message === "Egress allowed") allowedLines.push({ ...fields });
  },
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
  mark: (): Served | Promise<Served> => ({
    status: 200,
    body: { decision: "allow" },
  }),
  /** Each mark question, with how many dials the proxy had made by then. */
  marked: [] as Array<Record<string, unknown>>,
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
  // On the operator's public list, answering a public address.
  "registry.example.com": ["93.184.216.40"],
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
/** One that holds a request the authorizer gives no answer about, as `proxy` does not. */
let startHolding: () => Promise<EgressProxyServer>;
let older: EgressProxyServer;
const dialled: string[] = [];
/** The request line of each request the upstream read. */
const received: string[] = [];
const reported: EgressDenial[] = [];

beforeAll(async () => {
  authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = path === "/forward" ? await request.json() : null;
      if (body?.mark === true) {
        authority.marked.push({ ...body, dialled: dialled.length });
      } else if (path === "/forward") authority.asked.push(body);
      const served =
        body?.mark === true
          ? await authority.mark()
          : path === "/forward"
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
        const text = new TextDecoder().decode(chunk);
        received.push(text.slice(0, text.indexOf("\r\n")));
        if (text.startsWith("GET ")) {
          socket.write("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok");
        }
      },
    },
  });
  const start = (
    recheckIntervalMs: number,
    recheckGraceMs: number,
    undecidedHold: EgressProxyOptions["undecidedHold"] = { ms: 0 },
  ) =>
    startEgressProxy({
      selfAddresses: () => [],
      logger: recording,
      policy: {
        allow: [
          { host: "floor.example.com", port: 443 },
          { host: "registry.example.com", port: 443 },
          { host: "registry.example.com", port: 80 },
        ],
        allowPrivate: [{ host: "gateway.internal", port: 8080 }],
      },
      gateway: { host: "gateway.internal", port: 8080 },
      port: 0,
      resolve,
      handshakeTimeoutMs: 60_000,
      undecidedHold,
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
  startHolding = () => start(60_000, 60_000, { ms: 500, backoffMs: [20] });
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
  authority.mark = () => ({ status: 200, body: { decision: "allow" } });
  authority.asked.length = 0;
  authority.marked.length = 0;
  dialled.length = 0;
  received.length = 0;
  reported.length = 0;
  allowedLines.length = 0;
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

const connect = (host: string, token: string = mint("egressTraceId")) =>
  `CONNECT ${host} HTTP/1.1\r\nproxy-authorization: ${basic(token)}`;

describe("a destination off the lists, asked about", () => {
  test("a destination the workspace allows opens without a restart", async () => {
    const token = mint("egressTraceId");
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
      features: ["entry-rules", "reads-only"],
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

  test("a name longer than DNS allows is asked about, and opens nothing whatever the answer", async () => {
    const long = Array.from({ length: 6 }, () => "a".repeat(60)).join(".");
    expect(long.length).toBeGreaterThan(253);
    const refused = await (await client(proxy.port)).send(
      connect(`${long}:443`),
    );
    expect(refused).toStartWith("HTTP/1.1 403");
    // An authorizer that cannot be asked answers 503 here as for any name.
    authority.forward = () => ({ status: 503 });
    const down = await (await client(proxy.port)).send(connect(`${long}:443`));
    expect(down).toStartWith("HTTP/1.1 503");
    expect(down).toContain("retry-after: 1\r\n");
    // No allowed address is that long; were one allowed, no name resolves.
    authority.forward = () => ({ status: 200, body: PUBLIC });
    const allowed = await (await client(proxy.port)).send(
      connect(`${long}:443`),
    );
    expect(allowed).toStartWith("HTTP/1.1 502");
    expect(authority.asked.map(({ host, port }) => [host, port])).toEqual([
      [long, 443],
      [long, 443],
      [long, 443],
    ]);
    expect(dialled).toEqual([]);
  });

  test("an older API is told of the refusal the old way", async () => {
    authority.forward = () => ({ status: 404 });
    const token = mint("egressTraceId");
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
      `GET http://gateway.internal:8080/v1/heartbeat HTTP/1.1\r\nhost: gateway.internal:8080\r\nproxy-authorization: ${basic(mint("egressTraceId"))}`,
    );
    expect(answer).toStartWith("HTTP/1.1 200");
    expect(authority.asked).toEqual([]);
  });

  test("a host the lists refuse by their own rule is not asked about", async () => {
    authority.forward = () => ({ status: 200, body: PRIVATE });
    const answer = await (await client(proxy.port)).send(
      connect("floor.example.com:443", mint("egressTraceId")),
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

describe("while the authorizer gives no answer", () => {
  let holding: EgressProxyServer;
  beforeEach(async () => {
    holding = await startHolding();
  });
  afterEach(() => holding.stop());
  type Question = "forward" | "mark" | "privateDeny";
  const ALLOWED = { status: 200, body: { decision: "allow" } };
  /** Each question a request to a destination waits on, and its answers. */
  const ASKED: Array<
    [string, string, Question, granted: Served, refused: Served, dials: boolean]
  > = [
    [
      "off the lists",
      "api.example.com:443",
      "forward",
      { status: 200, body: PUBLIC },
      { status: 200, body: NOT_LISTED },
      false,
    ],
    [
      "on the lists",
      "registry.example.com:443",
      "mark",
      ALLOWED,
      { status: 200, body: { decision: "deny", reason: "stale" } },
      false,
    ],
    [
      "in the internal network, connected to and not yet told so",
      "nas.corp:443",
      "privateDeny",
      { status: 200, body: { deny: ["db.internal"] } },
      { status: 200, body: { deny: ["db.internal", "10.0.0.7"] } },
      true,
    ],
  ];

  describe.each(ASKED)(
    "about a destination %s",
    (_, to, question, granted, refused, dials) => {
      let answer: Served;
      let asked: number;
      beforeEach(() => {
        authority.forward = () => ({ status: 200, body: PRIVATE });
        answer = { status: 503 };
        asked = 0;
        authority[question] = () => {
          asked += 1;
          return answer;
        };
      });
      const sent = async () => {
        const tunnel = await client(holding.port);
        const said = tunnel.send(connect(to));
        return { tunnel, said };
      };
      // One asked about once connected is dialled at each try, and no more.
      const dialledFor = (tries: number) =>
        expect(dialled).toHaveLength(dials ? tries : 0);

      test("the request waits with nothing opened, and opens once when it is allowed", async () => {
        const { tunnel, said } = await sent();
        await tunnel.until(() => asked >= 3);
        dialledFor(asked);
        answer = granted;
        expect(await said).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
        expect(dialled).toHaveLength(dials ? asked : 1);
        tunnel.socket.end();
      });

      test("it is refused as soon as it is refused, and a refusal at first is not asked again", async () => {
        const { tunnel, said } = await sent();
        await tunnel.until(() => asked >= 3);
        answer = refused;
        expect(await said).toStartWith("HTTP/1.1 403");
        dialledFor(asked);
        asked = 0;
        expect(await (await sent()).said).toStartWith("HTTP/1.1 403");
        expect(asked).toBe(1);
      });

      test("its wait ends in a 503", async () => {
        const from = performance.now();
        const { said } = await sent();
        expect(await said).toStartWith("HTTP/1.1 503");
        expect(performance.now() - from).toBeGreaterThanOrEqual(480);
        dialledFor(asked);
      });

      test("a client that hangs up is asked about no more", async () => {
        const { tunnel, said } = await sent();
        said.catch(() => {});
        await tunnel.until(() => asked >= 2);
        tunnel.socket.end();
        await Bun.sleep(100);
        const before = asked;
        answer = granted;
        await Bun.sleep(100);
        expect(asked).toBe(before);
        dialledFor(before);
      });
    },
  );

  test.each([
    ["not allowed", { status: 200, body: NOT_LISTED }, 403, ["10.0.0.7"]],
    [
      "allowed, now at a public address,",
      { status: 200, body: { ...PRIVATE, network: "public" } },
      403,
      ["10.0.0.7"],
    ],
    ["allowed", { status: 200, body: PRIVATE }, 200, ["10.0.0.7", "10.0.0.7"]],
  ] as const)(
    "a request to the internal network that waited is judged again from its start: %s after the wait",
    async (_, then, status, dials) => {
      let waited = false;
      authority.forward = () =>
        waited ? { ...then } : { status: 200, body: PRIVATE };
      authority.privateDeny = () => {
        if (waited) return { status: 200, body: { deny: ["db.internal"] } };
        waited = true;
        return { status: 503 };
      };
      received.length = 0;
      const answer = await (await client(holding.port)).send(
        `GET http://nas.corp/act HTTP/1.1\r\nhost: nas.corp\r\nproxy-authorization: ${basic(mint("egressTraceId"))}`,
      );
      expect(answer).toStartWith(`HTTP/1.1 ${status} `);
      expect(dialled).toEqual([...dials]);
      expect(received).toHaveLength(status === 200 ? 1 : 0);
      expect(authority.asked).toHaveLength(2);
    },
  );

  test("a call to the worker gateway goes through meanwhile", async () => {
    authority.forward = () => ({ status: 503 });
    authority.mark = () => ({ status: 503 });
    const waiting = (await client(holding.port)).send(
      connect("api.example.com:443"),
    );
    const from = performance.now();
    const answer = await (await client(holding.port)).send(
      "GET http://gateway.internal:8080/ HTTP/1.1\r\nhost: gateway.internal:8080",
    );
    expect(answer).toStartWith("HTTP/1.1 200");
    expect(performance.now() - from).toBeLessThan(400);
    expect(await waiting).toStartWith("HTTP/1.1 503");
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
    const token = mint("egressTraceId");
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
    const auth = `proxy-authorization: ${basic(mint("egressTraceId"))}`;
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
  const auth = () => `proxy-authorization: ${basic(mint("egressTraceId"))}`;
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

  // A redirect is followed by the tool, so its target arrives as a request
  // like these and is held to the address again.
  test("read only still refuses a name that answers a private or the installation's own address", async () => {
    authority.forward = ruled([READ_ONLY]);
    for (const head of [
      `GET http://inside.example.com/ HTTP/1.1\r\nhost: inside.example.com\r\n${auth()}`,
      connect("inside.example.com:443"),
      connect("own.example.com:443"),
    ])
      expect(await (await client(proxy.port)).send(head)).toStartWith(
        "HTTP/1.1 403",
      );
    expect(dialled).toEqual([]);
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

  test("a blocked method is refused in any case, on the request line or in an override", async () => {
    authority.forward = ruled([
      { kind: "allow", methods: null, path_patterns: [] },
      { kind: "block", methods: ["DELETE"], path_patterns: [] },
    ]);
    for (const request of [
      plain("delete", "/items/1"),
      plain(
        "POST",
        "/items/1",
        "content-length: 0",
        "x-http-method-override: delete",
      ),
      plain("POST", "/items/1", "content-length: 0", "x-http-method: Delete"),
    ]) {
      const answer = await (await client(proxy.port)).send(request);
      expect(answer).toStartWith("HTTP/1.1 403");
      expect(answer).toContain("is blocked on this path");
    }
    const notToken = await (await client(proxy.port)).send(
      plain("GET", "/", "x-http-method-override: DELETE, GET"),
    );
    expect(notToken).toStartWith("HTTP/1.1 403");
    expect(notToken).toContain("method DELETE, GET is not allowed");
    expect(dialled).toEqual([]);
  });

  test("a path is judged with unreserved characters decoded and its case kept, and sent as written", async () => {
    authority.forward = ruled([
      { kind: "allow", methods: null, path_patterns: [] },
      { kind: "block", methods: null, path_patterns: ["^/admin"] },
    ]);
    const encoded = await (await client(proxy.port)).send(
      plain("GET", "/%61dmin"),
    );
    expect(encoded).toStartWith("HTTP/1.1 403");
    expect(encoded).toContain("method GET is blocked on this path");
    expect(dialled).toEqual([]);
    for (const path of ["/ADMIN", "/%41dmin"]) {
      expect(
        await (await client(proxy.port)).send(plain("GET", path)),
      ).toStartWith("HTTP/1.1 200");
    }
    expect(received).toEqual(["GET /ADMIN HTTP/1.1", "GET /%41dmin HTTP/1.1"]);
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

  test("[보안] an attempt that only reads is let through a plain GET and no POST, though no entry narrows the address", async () => {
    authority.forward = () => ({
      status: 200,
      body: { ...PUBLIC, reads_only: true },
    });
    expect(
      await (await client(proxy.port)).send(plain("GET", "/")),
    ).toStartWith("HTTP/1.1 200");
    const written = await (await client(proxy.port)).send(
      plain("POST", "/", "content-length: 0"),
    );
    expect(written).toStartWith("HTTP/1.1 403");
    expect(written).toContain("a look-around run only reads");
    // This proxy ends no TLS, so it could not hold a tunnel to it.
    const tunnelled = await (await client(proxy.port)).send(
      connect("api.example.com:443"),
    );
    expect(tunnelled).toStartWith("HTTP/1.1 403");
    expect(tunnelled).toContain("a look-around run only reads");
    expect(dialled).toEqual(["93.184.216.34"]);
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

describe("a destination on the proxy's own lists, its attempt asked about first", () => {
  const token = mint("egressTraceId");

  test("a tunnel opens once its attempt is asked about, before any dial, by a question that marks no turn", async () => {
    // `mark: true` names the question on the wire; the API writes no mark.
    const tunnel = await client(proxy.port);
    expect(await tunnel.send(connect("registry.example.com:443", token))).toBe(
      "HTTP/1.1 200 Connection Established\r\n\r\n",
    );
    expect(authority.marked).toEqual([
      {
        token,
        host: "registry.example.com",
        port: 443,
        client: "127.0.0.1",
        mark: true,
        dialled: 0,
      },
    ]);
    expect(dialled).toEqual(["93.184.216.40"]);
    expect(authority.asked).toEqual([]);
    tunnel.socket.end();
  });

  test("a plain request is asked about as a tunnel is", async () => {
    const answer = await (await client(proxy.port)).send(
      `GET http://registry.example.com/ HTTP/1.1\r\nhost: registry.example.com\r\nproxy-authorization: ${basic(token)}`,
    );
    expect(answer).toStartWith("HTTP/1.1 200 OK");
    expect(authority.marked.map(({ host, port }) => [host, port])).toEqual([
      ["registry.example.com", 80],
    ]);
  });

  test("a question not answered, an older API's refusal of it among them, dials nothing and answers 503", async () => {
    for (const served of [
      { status: 503 },
      { status: 500 },
      { status: 401 },
      { status: 400 },
      { status: 404 },
      { status: 200, body: { decision: "deny", reason: "not_listed" } },
      { status: 200, body: {} },
    ]) {
      authority.mark = () => served;
      const answer = await (await client(proxy.port)).send(
        connect("registry.example.com:443", token),
      );
      expect([served, answer]).toEqual([
        served,
        "HTTP/1.1 503 Service Unavailable\r\ncontent-type: text/plain; charset=utf-8\r\nretry-after: 1\r\ncontent-length: 29\r\nconnection: close\r\n\r\nallow list could not be read\n",
      ]);
    }
    expect(authority.marked).toHaveLength(7);
    expect(dialled).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("an attempt fenced out of its session is refused as a destination off the lists would be", async () => {
    authority.mark = () => ({
      status: 200,
      body: { decision: "deny", reason: "stale" },
    });
    const answer = await (await client(proxy.port)).send(
      connect("registry.example.com:443", token),
    );
    expect(answer).toStartWith("HTTP/1.1 403 Forbidden");
    expect(answer).toEndWith(
      "egress denied: destination is not allowlisted (registry.example.com:443)\n",
    );
    expect(dialled).toEqual([]);
    expect(reported).toEqual([]);
  });

  test("a request without a token asks by its peer address before a listed destination is dialled", async () => {
    authority.mark = () => ({
      status: 200,
      body: { decision: "allow", marked: "address" },
    });
    const tunnel = await client(proxy.port);
    expect(await tunnel.send("CONNECT registry.example.com:443 HTTP/1.1")).toBe(
      "HTTP/1.1 200 Connection Established\r\n\r\n",
    );
    tunnel.socket.end();
    expect(authority.marked).toEqual([
      {
        host: "registry.example.com",
        port: 443,
        client: "127.0.0.1",
        mark: true,
        dialled: 0,
      },
    ]);
    expect(dialled).toEqual(["93.184.216.40"]);
    expect(allowedLines.map((line) => line.mark)).toEqual(["address"]);
  });

  test("the worker gateway is not asked about, token or none", async () => {
    authority.mark = () => ({ status: 503 });
    for (const auth of [`\r\nproxy-authorization: ${basic(token)}`, ""]) {
      const gateway = await (await client(proxy.port)).send(
        `GET http://gateway.internal:8080/v1/heartbeat HTTP/1.1\r\nhost: gateway.internal:8080${auth}`,
      );
      expect(gateway).toStartWith("HTTP/1.1 200");
    }
    expect(authority.marked).toEqual([]);
    expect(dialled).toEqual(["10.0.0.2", "10.0.0.2"]);
    expect(allowedLines.map((line) => line.mark)).toEqual(["none", "none"]);
  });

  test("an older API's refusal of the address question opens nothing: 503", async () => {
    authority.mark = () => ({ status: 400 });
    const answer = await (await client(proxy.port)).send(
      "CONNECT registry.example.com:443 HTTP/1.1",
    );
    expect(answer).toStartWith("HTTP/1.1 503 Service Unavailable");
    expect(answer).toContain("retry-after: 1\r\n");
    expect(dialled).toEqual([]);
  });

  test("an address whose one attempt lost its session is refused as a destination off the lists would be", async () => {
    authority.mark = () => ({
      status: 200,
      body: { decision: "deny", reason: "stale" },
    });
    const answer = await (await client(proxy.port)).send(
      "CONNECT registry.example.com:443 HTTP/1.1",
    );
    expect(answer).toStartWith("HTTP/1.1 403 Forbidden");
    expect(dialled).toEqual([]);
  });

  test("an address more than one attempt is bound to is refused as a destination off the lists would be", async () => {
    authority.mark = () => ({
      status: 200,
      body: { decision: "deny", reason: "shared_address" },
    });
    const answer = await (await client(proxy.port)).send(
      "CONNECT registry.example.com:443 HTTP/1.1",
    );
    expect(answer).toStartWith("HTTP/1.1 403 Forbidden");
    expect(dialled).toEqual([]);
  });

  test("connections from one address that ask at the same moment share one question", async () => {
    // The answer is a while coming, so the other two ask while it is out.
    authority.mark = async () => {
      await Bun.sleep(200);
      return { status: 200, body: { decision: "allow", marked: "address" } };
    };
    const tunnels = await Promise.all([
      client(proxy.port),
      client(proxy.port),
      client(proxy.port),
    ]);
    const answers = await Promise.all(
      tunnels.map((tunnel) =>
        tunnel.send("CONNECT registry.example.com:443 HTTP/1.1"),
      ),
    );
    for (const answer of answers) expect(answer).toStartWith("HTTP/1.1 200");
    for (const tunnel of tunnels) tunnel.socket.end();
    expect(authority.marked).toHaveLength(1);
    expect(dialled).toHaveLength(3);
  });

  test("an allow is not remembered: the next connection asks again", async () => {
    for (let i = 0; i < 2; i += 1) {
      const tunnel = await client(proxy.port);
      expect(
        await tunnel.send("CONNECT registry.example.com:443 HTTP/1.1"),
      ).toStartWith("HTTP/1.1 200");
      tunnel.socket.end();
    }
    expect(authority.marked).toHaveLength(2);
  });

  test("who marked it is carried as the API said it, and left out when it did not say", async () => {
    // A value outside token/address/none is not guessed at either.
    for (const marked of ["token", "address", "none", undefined, "admin", 7]) {
      authority.mark = () => ({
        status: 200,
        body: {
          decision: "allow",
          ...(marked === undefined ? {} : { marked }),
        },
      });
      const tunnel = await client(proxy.port);
      expect(
        await tunnel.send(connect("registry.example.com:443", token)),
      ).toStartWith("HTTP/1.1 200");
      tunnel.socket.end();
    }
    expect(allowedLines.map((line) => line.mark)).toEqual([
      "token",
      "address",
      "none",
      undefined,
      undefined,
      undefined,
    ]);
    for (const line of allowedLines.slice(3)) {
      expect("mark" in line).toBe(false);
    }
  });

  test("a proxy with no authorizer opens its lists' destinations as it did", async () => {
    const plain = await startEgressProxy({
      selfAddresses: () => [],
      logger: silent,
      policy: {
        allow: [{ host: "registry.example.com", port: 443 }],
        allowPrivate: [],
      },
      port: 0,
      resolve,
      connect: (options) =>
        Bun.connect({
          hostname: "127.0.0.1",
          port: upstream.port,
          socket: options.socket,
        }),
    });
    try {
      const tunnel = await client(plain.port);
      expect(
        await tunnel.send(connect("registry.example.com:443", token)),
      ).toStartWith("HTTP/1.1 200");
      tunnel.socket.end();
      expect(authority.marked).toEqual([]);
    } finally {
      plain.stop();
    }
  });
});

describe("an address whose entries name methods or paths", () => {
  const ruled = (rules: unknown[]) => () => ({
    status: 200,
    body: { ...PUBLIC, rules },
  });
  test("a refused request is reported with its reason and its method, a fetch over git with its hint, and never its path", async () => {
    authority.forward = ruled([
      { kind: "allow", methods: ["GET"], path_patterns: ["^/acme/"] },
    ]);
    const token = mint("egressTraceId");
    const ask = (method: string, path: string) =>
      [
        `${method} http://api.example.com${path} HTTP/1.1`,
        "host: api.example.com",
        "content-length: 0",
        `proxy-authorization: ${basic(token)}`,
      ].join("\r\n");
    for (const [method, path] of [
      ["POST", "/acme/tools.git/git-upload-pack"],
      ["GET", "/other"],
      ["GET", "/acme/../other"],
    ] as const) {
      expect(
        await (await client(proxy.port)).send(ask(method, path)),
      ).toStartWith("HTTP/1.1 403");
    }
    const to = { token, host: "api.example.com", port: 80 };
    expect(reported).toEqual([
      { ...to, reason: "method", method: "POST", hint: "git_fetch" },
      { ...to, reason: "path", method: "GET" },
      { ...to, reason: "traversal", method: "GET" },
    ]);
    expect(dialled).toEqual([]);
  });
});
