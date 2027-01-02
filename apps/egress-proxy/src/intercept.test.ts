import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash, X509Certificate } from "node:crypto";
import net from "node:net";
import { Duplex } from "node:stream";
import tls from "node:tls";
import {
  type AgentError,
  agentError,
  agentErrorJson,
} from "@werft-ai/contracts/agent-error";
import { mint } from "@werft-ai/system/wire-values";
import type { AccessCounts, AccessKey } from "./access-report.ts";
import { createConnectionRequests } from "./connection-request.ts";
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
import { dialVerified } from "./intercept.ts";
import { createLeafCerts } from "./leaf-certs.ts";
import type { ProxyLogger } from "./logger.ts";
import { TUNNEL_BYTES } from "./open-files.ts";
import type { EgressResolver } from "./policy.ts";
import {
  type EgressProxyOptions,
  type EgressProxyServer,
  startEgressProxy,
} from "./proxy.ts";
import { startRequestEnds } from "./request-ends.ts";
import { testAuthority } from "./test-support/test-authority.ts";

/** Every line the proxy under test wrote, as one text each. */
const lines: string[] = [];
const keep =
  (level: string) => (message: string, fields?: Record<string, unknown>) => {
    lines.push(`${level} ${message} ${JSON.stringify(fields ?? {})}`);
  };
const recording: ProxyLogger = {
  debug: keep("debug"),
  error: keep("error"),
  info: keep("info"),
  warn: keep("warn"),
};
const silent: ProxyLogger = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

// The installation's egress authority, which a session's tools trust, and a
// root the upstream's certificate chains to, which the proxy trusts.
const egress = testAuthority("test egress authority");
const roots = testAuthority("test public root");
const site = roots.server("api.example.com");

const token = mint("egressTraceId");
const basic = (user: string) => `Basic ${btoa(`${user}:none`)}`;

const READ_ONLY = {
  kind: "allow",
  methods: ["GET", "HEAD", "OPTIONS"],
  path_patterns: [],
};
/** The documented entry that lets a git fetch through and no push. */
const GIT_FETCH = {
  kind: "allow",
  methods: ["GET", "POST"],
  path_patterns: ["^/[^/]+/[^/]+/(info/refs|git-upload-pack)$"],
};

const names: Record<string, string[]> = {
  "api.example.com": ["93.184.216.34"],
  // Narrowed too, but the upstream's certificate is not for it.
  "other.example.com": ["93.184.216.36"],
  // Allowed whole: no entry names a method or a path.
  "plain.example.com": ["93.184.216.35"],
};
const resolve: EgressResolver = async (host) => {
  if (/^[0-9.]+$/.test(host) || host.includes(":")) return [host];
  const found = names[host];
  if (found === undefined) throw new Error("NXDOMAIN");
  return found;
};

type Served = { status: number; body?: unknown };

/** What the fake authorizer answers, and what it was asked. */
const authority = {
  /** The entry rules of each narrowed host; a host without is allowed whole. */
  rules: {} as Record<string, unknown[]>,
  /** Hosts no entry allows any more. */
  denied: [] as string[],
  leaf: null as (() => Served) | null,
  leafAsked: [] as string[],
  ends: [] as Array<Record<string, unknown> & Record<string, number>>,
  /** The key headers of each host an API connection is on for. */
  connections: {} as Record<string, string[]>,
  /** Requests to them that no allow takes are asked about too. */
  asksBeyondRules: false,
  /** The answer to a request on such a connection, and what each asked. */
  swap: (): Served | Promise<Served> => ({ status: 503 }),
  asked: [] as Array<Record<string, unknown>>,
  exchanges: [] as Array<string | null>,
  /** The features of each question about a destination. */
  features: [] as string[][],
  /** The asking attempt only reads. */
  readsOnly: false,
  /** The network of every allowed row; a private one is judged again. */
  network: "public" as "public" | "private",
};

/** The key the fake authorizer hands out; no service's shape. */
const realKey = `not-a-real-key-${crypto.randomUUID()}`;
const upstreamHeaders: Headers[] = [];

let authorizer: ReturnType<typeof Bun.serve>;
let upstream: ReturnType<typeof Bun.serve>;
let proxy: EgressProxyServer;
const dialled: string[] = [];
/** The TLS options the proxy asked its upstream dial for, before the test adds its root. */
const dialledTls: unknown[] = [];
const reported: EgressDenial[] = [];
/** What the agent was told: by whose token, the code and what it names. */
const kept: string[][] = [];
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
/** Each request the upstream was sent: its line's method and target. */
const received: string[] = [];
const receivedHosts: string[] = [];

const startProxy = (
  more: Partial<EgressProxyOptions> = {},
  recheckIntervalMs = 60_000,
) =>
  startEgressProxy({
    selfAddresses: () => [],
    logger: recording,
    policy: { allow: [], allowPrivate: [] },
    port: 0,
    resolve,
    undecidedHold: { ms: 0 },
    connect: (options) => {
      dialled.push(options.hostname);
      dialledTls.push(options.tls);
      return Bun.connect({
        hostname: "127.0.0.1",
        port: upstream.port ?? 0,
        socket: options.socket,
        ...(options.tls === undefined
          ? {}
          : { tls: { ...options.tls, ca: roots.pem } }),
      });
    },
    reportDenial: (denial) => reported.push(denial),
    tellAgent: async (of, told) => {
      for (const { error, names } of told)
        kept.push([of, error.code, ...names]);
    },
    access,
    leaves: createLeafCerts({
      authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
      token: crypto.randomUUID(),
      logger: recording,
    }),
    connectionRequests: createConnectionRequests({
      authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
      token: crypto.randomUUID(),
      logger: recording,
    }),
    forwardAllow: createForwardAllow({
      authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
      token: crypto.randomUUID(),
      logger: silent,
      resolve,
      refusalMemoryMs: 0,
      recheckIntervalMs,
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
  authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = (await request.json().catch(() => null)) as {
        host?: string;
        public_key?: string;
        features?: string[];
      } | null;
      const host = body?.host ?? "";
      if (path === "/leaf") {
        authority.leafAsked.push(host);
        const served = authority.leaf?.();
        if (served !== undefined) {
          return Response.json(served.body ?? {}, { status: served.status });
        }
        const leaf = egress.sign(
          host,
          Buffer.from(body?.public_key ?? "", "base64"),
        );
        return Response.json({
          certificate: leaf.toString("base64"),
          not_after: new X509Certificate(leaf).validToDate.toISOString(),
        });
      }
      if (path === "/egress-request-ends") {
        authority.ends.push(
          ...(body as unknown as { ends: typeof authority.ends }).ends,
        );
        return new Response(null, { status: 204 });
      }
      if (path === "/connection-request") {
        authority.asked.push(body as Record<string, unknown>);
        authority.exchanges.push(request.headers.get("x-werft-exchange-id"));
        const served = await authority.swap();
        return Response.json(served.body ?? {}, { status: served.status });
      }
      if (path !== "/forward") return new Response(null, { status: 404 });
      if (
        !(host in names) ||
        host === "unlisted.example.com" ||
        authority.denied.includes(host)
      ) {
        return Response.json({ decision: "deny", reason: "not_listed" });
      }
      const rules = authority.rules[host];
      authority.features.push(body?.features ?? []);
      return Response.json({
        decision: "allow",
        network: authority.network,
        ...(authority.network === "private" ? { recheck: true } : {}),
        deny: ["db.internal"],
        credential_hosts: [],
        ...(rules === undefined ? {} : { rules }),
        ...(authority.readsOnly ? { reads_only: true } : {}),
        ...(authority.connections[host] !== undefined &&
        body?.features?.includes("api-connections")
          ? {
              connection: {
                headers: authority.connections[host],
                ...(authority.asksBeyondRules
                  ? { asks_beyond_rules: true }
                  : {}),
              },
            }
          : {}),
      });
    },
  });
  upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    tls: { key: site.key, cert: site.cert },
    fetch(request, server) {
      const url = new URL(request.url);
      received.push(`${request.method} ${url.pathname}${url.search}`);
      receivedHosts.push(request.headers.get("host") ?? "");
      upstreamHeaders.push(new Headers(request.headers));
      if (server.upgrade(request, { data: undefined })) return undefined;
      const sent = request.headers.get("authorization") ?? "";
      if (url.pathname === "/echo-header") {
        return new Response("ok", { headers: { "x-you-sent": sent } });
      }
      if (url.pathname === "/echo-body") {
        // The key arrives in two chunks of a chunked answer.
        const text = new TextEncoder().encode(`you sent ${sent}`);
        return new Response(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(text.slice(0, 24));
              await Bun.sleep(20);
              controller.enqueue(text.slice(24));
              controller.close();
            },
          }),
        );
      }
      if (url.pathname === "/compressed") {
        return new Response(Bun.gzipSync(sent), {
          headers: { "content-encoding": "gzip" },
        });
      }
      // Said aloud, as the proxy keeps an upstream connection only then.
      return new Response("ok", { headers: { connection: "keep-alive" } });
    },
    websocket: { message() {} },
  });
  proxy = await startProxy();
});

afterAll(() => {
  proxy.stop();
  authorizer.stop(true);
  upstream.stop(true);
});

beforeEach(() => {
  authority.rules = {
    "api.example.com": [READ_ONLY],
    "other.example.com": [READ_ONLY],
  };
  authority.leaf = null;
  authority.denied = [];
  authority.readsOnly = false;
  authority.network = "public";
  authority.leafAsked.length = 0;
  authority.connections = {};
  authority.asksBeyondRules = false;
  authority.swap = () => ({
    status: 200,
    body: {
      decision: "allow",
      headers: { authorization: `Bearer ${realKey}` },
    },
  });
  authority.asked.length = 0;
  authority.exchanges.length = 0;
  authority.ends.length = 0;
  authority.features.length = 0;
  upstreamHeaders.length = 0;
  dialled.length = 0;
  dialledTls.length = 0;
  reported.length = 0;
  kept.length = 0;
  counted.length = 0;
  received.length = 0;
  receivedHosts.length = 0;
  lines.length = 0;
});

const until = async (done: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await Bun.sleep(5);
};

/** A CONNECT through `through`, and the proxy's answer to it. */
async function tunnel(
  authorityOf: string,
  through: EgressProxyServer = proxy,
  behind = "",
): Promise<{ raw: net.Socket; answer: string; closed: () => boolean }> {
  const raw = net.connect(through.port, "127.0.0.1");
  let closed = false;
  raw.once("close", () => {
    closed = true;
  });
  raw.on("error", () => undefined);
  await new Promise((done) => raw.once("connect", done));
  raw.write(
    `CONNECT ${authorityOf} HTTP/1.1\r\nhost: ${authorityOf}\r\nproxy-authorization: ${basic(token)}\r\n\r\n${behind}`,
  );
  let answer = "";
  await new Promise<void>((done) => {
    const onData = (chunk: Buffer) => {
      answer += chunk.toString("latin1");
      // A tunnel's answer has no body; a refusal's ends with the close.
      if (answer.startsWith("HTTP/1.1 200") && answer.includes("\r\n\r\n")) {
        raw.off("data", onData);
        raw.pause();
        done();
      }
    };
    raw.on("data", onData);
    raw.once("close", () => done());
  });
  return { raw, answer, closed: () => closed };
}

/** TLS over an opened tunnel, verified against `ca` unless told not to. */
function secured(
  raw: net.Socket,
  servername: string,
  options: tls.ConnectionOptions = { ca: egress.pem },
): Promise<tls.TLSSocket> {
  return new Promise((done, failed) => {
    const socket = tls.connect({ socket: raw, servername, ...options });
    socket.once("secureConnect", () => done(socket));
    socket.once("error", failed);
  });
}

/** One request written, and the whole of its answer. */
async function exchange(socket: tls.TLSSocket, request: string) {
  let text = "";
  let ended = false;
  const onData = (chunk: Buffer) => {
    text += chunk.toString("latin1");
  };
  socket.on("data", onData);
  socket.once("close", () => {
    ended = true;
  });
  socket.write(request);
  const whole = () => {
    const end = text.indexOf("\r\n\r\n");
    if (end < 0) return false;
    // A switch of protocols has a head and nothing after it to wait for.
    if (text.startsWith("HTTP/1.1 101")) return true;
    const length = /\r\ncontent-length: (\d+)/i.exec(text.slice(0, end + 2));
    return length !== null && text.length >= end + 4 + Number(length[1] ?? "0");
  };
  await until(() => ended || whole());
  socket.off("data", onData);
  return text;
}

const get = (path: string, ...headers: string[]) =>
  [`GET ${path} HTTP/1.1`, "host: api.example.com", ...headers, "", ""].join(
    "\r\n",
  );
const post = (path: string, ...headers: string[]) =>
  [
    `POST ${path} HTTP/1.1`,
    "host: api.example.com",
    "content-length: 0",
    ...headers,
    "",
    "",
  ].join("\r\n");

/** A request sent inside a fresh tunnel to api.example.com:443. */
async function ask(
  request: string,
  through?: EgressProxyServer,
): Promise<string> {
  const { raw, answer } = await tunnel("api.example.com:443", through);
  expect(answer).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
  const socket = await secured(raw, "api.example.com");
  const text = await exchange(socket, request);
  socket.destroy();
  return text;
}

const refusal = (error: AgentError) => {
  // As the sockets here read it: a character a byte.
  const body = Buffer.from(`${agentErrorJson(error)}\n`).toString("latin1");
  return `HTTP/1.1 403 Blocked by Werft\r\ncontent-type: application/json; charset=utf-8\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`;
};
const host = "api.example.com";
const notAllowed = (method: string) =>
  refusal(agentError("REQUEST_NOT_ALLOWED", { fill: { method, host } }));

describe("a tunnel to an API connection's address", () => {
  beforeEach(() => {
    // No entry narrows it: the connection alone has its requests read.
    authority.rules = {};
    authority.connections = { "api.example.com": ["authorization"] };
  });

  const OTHER_CREDENTIAL_HEADERS = [
    "api-key",
    "private-token",
    "x-access-token",
    "x-auth-token",
    "x-goog-api-key",
  ];

  const withStandIn = (path: string) =>
    get(
      path,
      "authorization: Bearer werft_fake_stand_in",
      "cookie: own=1",
      ...OTHER_CREDENTIAL_HEADERS.map((name) => `${name}: own`),
      "x-api-key: own",
    );

  test("[보안] the upstream gets the answered key and none of the client's credentials", async () => {
    const answer = await ask(withStandIn("/v1/items?q=secret-word&flag"));
    expect(answer).toStartWith("HTTP/1.1 200 OK\r\n");
    expect(answer).not.toContain(realKey);
    expect(Object.fromEntries(upstreamHeaders[0] ?? [])).toMatchObject({
      authorization: `Bearer ${realKey}`,
      "accept-encoding": "identity",
    });
    expect(upstreamHeaders[0]?.has("cookie")).toBe(false);
    expect(upstreamHeaders[0]?.has("x-api-key")).toBe(false);
    for (const name of OTHER_CREDENTIAL_HEADERS) {
      expect(upstreamHeaders[0]?.has(name)).toBe(false);
    }
    expect(authority.asked).toEqual([
      {
        token,
        client: "127.0.0.1",
        host: "api.example.com",
        port: 443,
        methods: ["GET"],
        path: "/v1/items",
        raw_path: "/v1/items",
        recorded_path: "/v1/items?q=***&***",
        headers: { authorization: "Bearer werft_fake_stand_in" },
      },
    ]);
    expect(lines.join("\n")).not.toContain(realKey);
    expect(lines.join("\n")).not.toContain("secret-word");
  });

  test("[보안] an allow without a key goes out keyless, whether the client sent a credential or none", async () => {
    authority.swap = () => ({
      status: 200,
      body: { decision: "allow", headers: {} },
    });
    for (const request of [withStandIn("/user"), get("/user")]) {
      expect(await ask(request)).toStartWith("HTTP/1.1 200 OK\r\n");
    }
    expect(upstreamHeaders).toHaveLength(2);
    for (const sent of upstreamHeaders) {
      expect(sent.has("authorization")).toBe(false);
    }
    expect(authority.asked[1]).toMatchObject({ headers: {} });
  });

  test("[보안] a read-only entry on the address refuses a POST before any key is asked for", async () => {
    authority.rules = { "api.example.com": [READ_ONLY] };
    expect(
      await ask(post("/v1/items").replace("\r\n", "\r\nauthorization: x\r\n")),
    ).toBe(notAllowed("POST"));
    expect(authority.asked).toEqual([]);
    expect(dialled).toEqual([]);
  });

  test("[보안] told to ask beyond the rules, a request no allow takes is asked about as one, and a blocked one is not", async () => {
    authority.asksBeyondRules = true;
    authority.rules = { "api.example.com": [READ_ONLY] };
    expect(await ask(withStandIn("/v1/items"))).toStartWith("HTTP/1.1 200 OK");
    expect(await ask(post("/v1/items"))).toStartWith("HTTP/1.1 200 OK");
    expect(authority.asked.map((asked) => asked.beyond_rules)).toEqual([
      undefined,
      true,
    ]);
    authority.rules = {
      "api.example.com": [
        READ_ONLY,
        { kind: "block", methods: null, path_patterns: [] },
      ],
    };
    expect(await ask(post("/v1/items"))).toStartWith(
      "HTTP/1.1 403 Blocked by Werft",
    );
    expect(authority.asked).toHaveLength(2);
  });

  test("a drain waits for a kept connection's request whose key is still being asked for", async () => {
    const through = await startProxy();
    try {
      const { raw } = await tunnel("api.example.com:443", through);
      const socket = await secured(raw, "api.example.com");
      const kept = get("/", "connection: keep-alive");
      expect(await exchange(socket, kept)).toStartWith("HTTP/1.1 200 OK\r\n");
      const answered = authority.swap();
      const told = Promise.withResolvers<void>();
      authority.swap = async () => {
        await told.promise;
        return answered;
      };
      const second = exchange(socket, kept);
      await until(() => authority.asked.length === 2);
      let drained = false;
      const draining = through.drain().then(() => {
        drained = true;
      });
      await Bun.sleep(50);
      expect(drained).toBe(false);
      told.resolve();
      expect(await second).toStartWith("HTTP/1.1 200 OK\r\n");
      expect(upstreamHeaders[1]?.get("authorization")).toBe(
        `Bearer ${realKey}`,
      );
      await draining;
    } finally {
      through.stop();
    }
  });

  test("[보안] a refusal or an unread answer sends nothing upstream", async () => {
    authority.swap = () => ({
      status: 200,
      body: { decision: "deny", reason: "foreign_key" },
    });
    expect(await ask(withStandIn("/"))).toBe(
      refusal(
        agentError("CONNECTION_KEY_NOT_FOR_THIS", {
          fill: {
            host,
            why: "this address takes only the key Werft gave the session",
          },
        }),
      ),
    );
    for (const served of [
      { status: 503 },
      { status: 200, body: { decision: "allow" } },
      { status: 200, body: { decision: "deny" } },
      // A header the connection does not name is not the authorizer's to set.
      {
        status: 200,
        body: { decision: "allow", headers: { host: "elsewhere.invalid" } },
      },
    ]) {
      authority.swap = () => served;
      expect(await ask(withStandIn("/"))).toStartWith("HTTP/1.1 503 ");
    }
    expect(dialled).toEqual([]);
    expect(received).toEqual([]);
  });

  test("[보안] a request the authorizer gives no answer about waits, nothing sent, and goes once or is refused by its answer", async () => {
    const holding = await startProxy({
      undecidedHold: { ms: 3_000, backoffMs: [20] },
    });
    try {
      for (const [decided, status, sent] of [
        [
          {
            decision: "allow",
            headers: { authorization: `Bearer ${realKey}` },
          },
          200,
          1,
        ],
        [{ decision: "deny", reason: "stale" }, 403, 0],
      ] as const) {
        received.length = 0;
        let asked = 0;
        const before: number[] = [];
        authority.swap = () => {
          asked += 1;
          before.push(received.length);
          return asked < 4 ? { status: 503 } : { status: 200, body: decided };
        };
        const { raw } = await tunnel("api.example.com:443", holding);
        const socket = await secured(raw, "api.example.com");
        const answer = await exchange(socket, withStandIn("/"));
        socket.destroy();
        expect(answer).toStartWith(`HTTP/1.1 ${status} `);
        expect(before).toEqual([0, 0, 0, 0]);
        expect(received).toHaveLength(sent);
      }
    } finally {
      holding.stop();
    }
  });

  test("[보안] a request that waited is judged again as its tunnel was, address and rules", async () => {
    const holding = await startProxy({
      undecidedHold: { ms: 3_000, backoffMs: [20] },
    });
    const allowed = authority.swap;
    try {
      for (const [then, asked] of [
        [
          () => {
            authority.denied = ["api.example.com"];
          },
          1,
        ],
        [
          () => {
            authority.rules["api.example.com"] = [
              { kind: "allow", methods: ["GET"], path_patterns: ["^/v1/"] },
            ];
          },
          1,
        ],
        [
          () => {
            names["api.example.com"] = ["10.0.0.7"];
          },
          1,
        ],
      ] as const) {
        authority.asked.length = 0;
        authority.swap = () => {
          authority.swap = allowed;
          then();
          return { status: 503 };
        };
        const { raw } = await tunnel("api.example.com:443", holding);
        const socket = await secured(raw, "api.example.com");
        const answer = await exchange(socket, withStandIn("/"));
        socket.destroy();
        expect(answer).toStartWith("HTTP/1.1 403 ");
        expect(authority.asked).toHaveLength(asked);
        authority.denied = [];
        authority.rules = {};
        names["api.example.com"] = ["93.184.216.34"];
      }
      expect(dialled).toEqual([]);
      expect(received).toEqual([]);
    } finally {
      names["api.example.com"] = ["93.184.216.34"];
      holding.stop();
    }
  });

  test("only a tunnel's question offers to read its requests", async () => {
    const raw = net.connect(proxy.port, "127.0.0.1");
    raw.on("error", () => undefined);
    raw.write(
      `GET http://api.example.com/ HTTP/1.1\r\nhost: api.example.com\r\nproxy-authorization: ${basic(token)}\r\n\r\n`,
    );
    await until(() => authority.features.length > 0);
    raw.destroy();
    await ask(get("/"));
    expect(
      authority.features.map((told) => told.includes("api-connections")),
    ).toEqual([false, true]);
  });

  test("[보안] how each request ended is told under the row its allow named", async () => {
    let row = 0;
    authority.swap = () => ({
      status: 200,
      body: {
        decision: "allow",
        request_id: `row-${++row}`,
        headers: { authorization: `Bearer ${realKey}` },
      },
    });
    const ends = startRequestEnds({
      authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
      token: crypto.randomUUID(),
      logger: silent,
      intervalMs: 20,
    });
    const silentUpstream = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      tls: { key: site.key, cert: site.cert },
      socket: { data() {} },
    });
    const through = await startProxy({ ends });
    const unreachable = await startProxy({
      ends,
      connect: () => Promise.reject(new Error("no route")),
    });
    const hanging = await startProxy({
      ends,
      connect: (options) =>
        Bun.connect({
          hostname: "127.0.0.1",
          port: silentUpstream.port,
          socket: options.socket,
          ...(options.tls === undefined
            ? {}
            : { tls: { ...options.tls, ca: roots.pem } }),
        }),
    });
    const sent = async (proxied: EgressProxyServer, path: string) => {
      const { raw } = await tunnel("api.example.com:443", proxied);
      const socket = await secured(raw, "api.example.com");
      return { socket, answer: exchange(socket, withStandIn(path)) };
    };
    try {
      for (const [proxied, path] of [
        [through, "/v1/items"],
        [through, "/echo-body"],
        [unreachable, "/v1/items"],
      ] as const) {
        const { socket, answer } = await sent(proxied, path);
        await answer;
        socket.destroy();
      }
      const left = await sent(hanging, "/v1/items");
      await until(() => row === 4);
      await Bun.sleep(50);
      left.socket.destroy();
      await until(() => authority.ends.length === 4);
      expect(authority.ends).toMatchObject([
        { request_id: "row-1", status: 200, end_reason: "done" },
        { request_id: "row-2", status: 200, end_reason: "echo_cut" },
        { request_id: "row-3", status: null, end_reason: "upstream_failed" },
        { request_id: "row-4", status: null, end_reason: "client_closed" },
      ]);
      expect(authority.ends[0]?.bytes_sent).toBeGreaterThan(0);
      expect(authority.ends[0]?.bytes_received).toBeGreaterThan(0);
      expect(JSON.stringify(authority.ends)).not.toContain(realKey);
      expect(JSON.stringify(authority.ends)).not.toContain("/v1/items");
    } finally {
      through.stop();
      unreachable.stop();
      hanging.stop();
      silentUpstream.stop(true);
      await ends.stop();
    }
  });

  test("a request whose answer was lost is asked about again under its own id, which an equal one does not share", async () => {
    const answer = authority.swap;
    let lost = false;
    authority.swap = () => {
      if (lost) return answer();
      lost = true;
      return { status: 503 };
    };
    const through = await startProxy({
      undecidedHold: { ms: 3_000, backoffMs: [20] },
    });
    try {
      for (const _ of [1, 2]) {
        expect(await ask(withStandIn("/v1/items"), through)).toStartWith(
          "HTTP/1.1 200 OK",
        );
      }
      const [first, again, other] = authority.exchanges;
      expect(authority.exchanges).toHaveLength(3);
      expect(first).toMatch(/^[0-9a-f-]{36}$/);
      expect(again).toBe(first as string);
      expect(other).not.toBe(first as string);
      expect(upstreamHeaders).toHaveLength(2);
    } finally {
      through.stop();
    }
  });

  test("a request the proxy failed on is answered though its end cannot be told", async () => {
    authority.swap = () => ({
      status: 200,
      body: { decision: "allow", request_id: "row-1", headers: {} },
    });
    const told: string[] = [];
    const through = await startProxy({
      logger: {
        ...recording,
        info(message, fields) {
          if (message === "Egress allowed") throw new Error("no stdout");
          recording.info(message, fields);
        },
      },
      ends: {
        open: () => ({
          sent() {},
          received() {},
          answered() {},
          end(reason) {
            told.push(reason);
            if (reason === "upstream_failed") throw new Error("no stdout");
          },
        }),
      },
    });
    try {
      const { raw } = await tunnel("api.example.com:443", through);
      const socket = await secured(raw, "api.example.com");
      const answer = await exchange(socket, get("/v1/items"));
      expect(answer).toStartWith("HTTP/1.1 502 ");
      expect(told[0]).toBe("upstream_failed");
      socket.destroy();
    } finally {
      through.stop();
    }
  });

  test("[보안] a request cut off on either side is still told how it ended", async () => {
    let row = 0;
    let held: Promise<void> | null = null;
    const answered = () => ({
      status: 200,
      body: {
        decision: "allow",
        request_id: `row-${++row}`,
        headers: { authorization: `Bearer ${realKey}` },
      },
    });
    authority.swap = answered;
    const ends = startRequestEnds({
      authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
      token: crypto.randomUUID(),
      logger: silent,
      intervalMs: 20,
    });
    const answering = (reply: string) =>
      Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        tls: { key: site.key, cert: site.cert },
        socket: {
          data(socket) {
            socket.end(reply);
          },
        },
      });
    const headless = answering("");
    const closeEnded = answering("HTTP/1.1 200 OK\r\n\r\nwhole");
    const to = (port: number): Partial<EgressProxyOptions> => ({
      ends,
      connect: (options) =>
        Bun.connect({
          hostname: "127.0.0.1",
          port,
          socket: options.socket,
          ...(options.tls === undefined
            ? {}
            : { tls: { ...options.tls, ca: roots.pem } }),
        }),
    });
    let own: string[] = [];
    const cut = await startProxy(to(headless.port));
    const closed = await startProxy(to(closeEnded.port));
    const turned = await startProxy({ ends, selfAddresses: () => own });
    const failing = await startProxy({
      ends,
      connect: (options) =>
        Bun.connect({
          hostname: "127.0.0.1",
          port: closeEnded.port,
          socket: {
            ...options.socket,
            data(socket) {
              options.socket.error?.(socket, new Error("connection reset"));
            },
          },
          ...(options.tls === undefined
            ? {}
            : { tls: { ...options.tls, ca: roots.pem } }),
        }),
    });
    const rejudged = await startProxy({ ends });
    const publicAddresses = names["api.example.com"] ?? [];
    const sent = async (proxied: EgressProxyServer) => {
      const { raw } = await tunnel("api.example.com:443", proxied);
      const socket = await secured(raw, "api.example.com");
      return { socket, answer: exchange(socket, withStandIn("/v1/items")) };
    };
    try {
      for (const proxied of [cut, closed]) {
        const before = authority.ends.length;
        const { socket, answer } = await sent(proxied);
        await answer;
        await until(() => authority.ends.length > before);
        socket.destroy();
      }

      // The client leaves while the key is still being asked for.
      const told = Promise.withResolvers<void>();
      held = told.promise;
      authority.swap = async () => {
        const served = answered();
        await held;
        return served;
      };
      const left = await sent(closed);
      await until(() => row === 3);
      left.socket.destroy();
      await Bun.sleep(50);
      told.resolve();
      await until(() => authority.ends.length === 3);

      // The address becomes the proxy's own between the answer and the dial.
      authority.swap = () => {
        own = ["93.184.216.34"];
        return answered();
      };
      const refused = await sent(turned);
      expect(await refused.answer).toStartWith("HTTP/1.1 403 ");
      await until(() => authority.ends.length === 4);
      refused.socket.destroy();

      // The connection fails once the upstream starts to answer.
      authority.swap = answered;
      const failed = await sent(failing);
      await failed.answer;
      await until(() => authority.ends.length === 5);
      failed.socket.destroy();

      // A private address the installation's hosts cannot be told for again.
      authority.network = "private";
      names["api.example.com"] = ["10.0.0.8"];
      const unsettled = await sent(rejudged);
      expect(await unsettled.answer).toStartWith("HTTP/1.1 503 ");
      await until(() => authority.ends.length === 6);
      unsettled.socket.destroy();

      expect(authority.ends).toMatchObject([
        { request_id: "row-1", status: null, end_reason: "upstream_failed" },
        { request_id: "row-2", status: 200, end_reason: "done" },
        { request_id: "row-3", status: null, end_reason: "client_closed" },
        { request_id: "row-4", status: null, end_reason: "upstream_failed" },
        { request_id: "row-5", status: null, end_reason: "upstream_failed" },
        { request_id: "row-6", status: null, end_reason: "upstream_failed" },
      ]);
    } finally {
      names["api.example.com"] = publicAddresses;
      failing.stop();
      rejudged.stop();
      cut.stop();
      closed.stop();
      turned.stop();
      headless.stop(true);
      closeEnded.stop(true);
      await ends.stop();
    }
  });

  test("[보안] an answer closed before all the body its head promised is not told as done", async () => {
    let row = 0;
    authority.swap = () => ({
      status: 200,
      body: {
        decision: "allow",
        request_id: `row-${++row}`,
        headers: { authorization: `Bearer ${realKey}` },
      },
    });
    const ends = startRequestEnds({
      authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
      token: crypto.randomUUID(),
      logger: silent,
      intervalMs: 20,
    });
    const chunked = "HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n";
    const answers = [
      // Cut short: of a length, inside a chunk, and before the last chunk.
      ["GET", "HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\nfour"],
      ["GET", `${chunked}64\r\nfour`],
      ["GET", `${chunked}4\r\nfour\r\n`],
      // Whole: framed to the end, ended by the close, or with no body.
      ["GET", "HTTP/1.1 200 OK\r\ncontent-length: 4\r\n\r\nfour"],
      ["GET", `${chunked}4\r\nfour\r\n0\r\n\r\n`],
      ["GET", "HTTP/1.1 200 OK\r\n\r\nfour"],
      ["HEAD", "HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\n"],
      ["GET", "HTTP/1.1 204 No Content\r\n\r\n"],
      ["GET", "HTTP/1.1 304 Not Modified\r\ncontent-length: 100\r\n\r\n"],
    ] as const;
    try {
      for (const [index, [method, reply]] of answers.entries()) {
        const closing = Bun.listen({
          hostname: "127.0.0.1",
          port: 0,
          tls: { key: site.key, cert: site.cert },
          socket: {
            data(socket) {
              socket.end(reply);
            },
          },
        });
        const through = await startProxy({
          ends,
          connect: (options) =>
            Bun.connect({
              hostname: "127.0.0.1",
              port: closing.port,
              socket: options.socket,
              ...(options.tls === undefined
                ? {}
                : { tls: { ...options.tls, ca: roots.pem } }),
            }),
        });
        try {
          const { raw } = await tunnel("api.example.com:443", through);
          const socket = await secured(raw, "api.example.com");
          socket.write(withStandIn("/v1/items").replace(/^GET /, `${method} `));
          await until(() => authority.ends.length > index);
          socket.destroy();
        } finally {
          through.stop();
          closing.stop(true);
        }
      }
      expect(
        authority.ends.map((end) => `${end.status} ${end.end_reason}`),
      ).toEqual([
        "200 upstream_failed",
        "200 upstream_failed",
        "200 upstream_failed",
        "200 done",
        "200 done",
        "200 done",
        "200 done",
        "204 done",
        "304 done",
      ]);
    } finally {
      await ends.stop();
    }
  });

  test("[보안] a key the upstream sends back never reaches the client", async () => {
    const inHeader = await ask(withStandIn("/echo-header"));
    expect(inHeader).toStartWith("HTTP/1.1 200 OK\r\n");
    expect(inHeader).not.toContain("x-you-sent");
    expect(inHeader).not.toContain(realKey);
    for (const path of ["/echo-body", "/compressed"]) {
      const answer = await ask(withStandIn(path));
      expect(answer).not.toContain(realKey.slice(0, 20));
      expect(answer).not.toContain("content-encoding");
    }
    expect(lines.join("\n")).not.toContain(realKey);
    // The client may see no more than a closed connection.
    expect(kept[0]).toEqual([token, "answer_held_secret", "api.example.com"]);
    expect(JSON.stringify(kept)).not.toContain(realKey.slice(0, 20));
  });

  test("an answer the upstream's close ends arrives whole, though its tail could begin the key", async () => {
    const tail = `done: ${realKey.slice(0, 9)}`;
    const closing = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      tls: { key: site.key, cert: site.cert },
      socket: {
        data(socket) {
          socket.end(`HTTP/1.1 200 OK\r\n\r\n${tail}`);
        },
      },
    });
    const through = startProxy({
      connect: (options) =>
        Bun.connect({
          hostname: "127.0.0.1",
          port: closing.port,
          socket: options.socket,
          ...(options.tls === undefined
            ? {}
            : { tls: { ...options.tls, ca: roots.pem } }),
        }),
    });
    try {
      const { raw } = await tunnel("api.example.com:443", await through);
      const socket = await secured(raw, "api.example.com");
      const answer = await exchange(socket, withStandIn("/"));
      expect(answer).toEndWith(`\r\n\r\n${tail}`);
      socket.destroy();
    } finally {
      (await through).stop();
      closing.stop(true);
    }
  });
});

describe("a tunnel to an address whose entries name methods or paths", () => {
  test("closed, it is no connection a stop waits for", async () => {
    const through = await startProxy();
    for (let i = 0; i < 20; i += 1) {
      const { raw } = await tunnel("api.example.com:443", through);
      const socket = await secured(raw, "api.example.com");
      socket.destroy();
      raw.destroy();
    }
    await until(() => through.open() === 0);
    expect(through.open()).toBe(0);
    through.stop();
  });

  test("a socket this proxy accepted is upgraded as the TLS server", async () => {
    const { raw, answer } = await tunnel("api.example.com:443");
    expect(answer).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
    const socket = await secured(raw, "api.example.com");
    expect(socket.authorized).toBe(true);
    const shown = socket.getPeerCertificate();
    expect(shown.subjectaltname).toBe("DNS:api.example.com");
    expect(shown.issuer.CN).toBe("test egress authority");
    // No ALPN is offered: the client speaks HTTP/1.1.
    expect(socket.alpnProtocol).toBe(false);
    // Nothing is dialled until a request inside is let through.
    expect(dialled).toEqual([]);
    expect(await exchange(socket, get("/"))).toStartWith("HTTP/1.1 200 OK\r\n");
    socket.destroy();
    expect(dialled).toEqual(["93.184.216.34"]);
    expect(reported).toEqual([]);
  });

  test("[보안] read only: a POST inside the TLS is answered 403 and nothing is dialled", async () => {
    expect(await ask(post("/v1/items"))).toBe(notAllowed("POST"));
    expect(dialled).toEqual([]);
    expect(received).toEqual([]);
    expect(reported).toEqual([
      {
        token,
        host: "api.example.com",
        port: 443,
        reason: "method",
        method: "POST",
      },
    ]);
  });

  test("[보안] a method override header makes a POST no GET, and a GET nothing else", async () => {
    expect(await ask(post("/", "x-http-method-override: GET"))).toBe(
      notAllowed("POST"),
    );
    expect(await ask(get("/", "x-method-override: DELETE"))).toBe(
      notAllowed("DELETE"),
    );
    expect(await ask(get("/", "x-http-method: PUT"))).toBe(notAllowed("PUT"));
    expect(dialled).toEqual([]);
  });

  test("a GET goes through to the address the CONNECT was judged at, over TLS verified for the host", async () => {
    const answer = await ask(get("/v1/items?page=2"));
    expect(answer).toStartWith("HTTP/1.1 200 OK\r\n");
    expect(answer).toEndWith("\r\n\r\nok");
    expect(received).toEqual(["GET /v1/items?page=2"]);
    expect(receivedHosts).toEqual(["api.example.com"]);
    expect(dialled).toEqual(["93.184.216.34"]);
    expect(reported).toEqual([]);
  });

  test("each request read inside the TLS is counted, on the token of the CONNECT", async () => {
    const { raw } = await tunnel("api.example.com:443");
    const socket = await secured(raw, "api.example.com");
    await exchange(socket, get("/one", "connection: keep-alive"));
    await exchange(socket, get("/two", "connection: keep-alive"));
    socket.destroy();
    const opened: AccessKey = {
      token,
      route: "forward",
      routeRef: null,
      host: "api.example.com",
      port: 443,
      network: "public",
    };
    expect(counted.map((one) => one.key)).toEqual([opened, opened]);
    for (const one of counted) {
      expect(one.sent).toBeGreaterThan(0);
      expect(one.received).toBeGreaterThan(0);
    }
  });

  test("[보안] a kept connection's second request is judged as its first was", async () => {
    const { raw } = await tunnel("api.example.com:443");
    const socket = await secured(raw, "api.example.com");
    const first = await exchange(socket, get("/", "connection: keep-alive"));
    expect(first).toStartWith("HTTP/1.1 200 OK\r\n");
    const second = await exchange(socket, get("/b", "connection: keep-alive"));
    expect(second).toStartWith("HTTP/1.1 200 OK\r\n");
    const third = await exchange(socket, post("/", "connection: keep-alive"));
    expect(third).toBe(notAllowed("POST"));
    socket.destroy();
    expect(received).toEqual(["GET /", "GET /b"]);
    // The upstream connection is kept for this client connection.
    expect(dialled).toEqual(["93.184.216.34"]);
  });

  test("the documented git fetch entry lets a fetch's two requests through and no push", async () => {
    authority.rules["api.example.com"] = [GIT_FETCH];
    expect(
      await ask(get("/acme/tools.git/info/refs?service=git-upload-pack")),
    ).toStartWith("HTTP/1.1 200 OK\r\n");
    expect(await ask(post("/acme/tools.git/git-upload-pack"))).toStartWith(
      "HTTP/1.1 200 OK\r\n",
    );
    expect(await ask(post("/acme/tools.git/git-receive-pack"))).toBe(
      notAllowed("POST"),
    );
    expect(received).toEqual([
      "GET /acme/tools.git/info/refs?service=git-upload-pack",
      "POST /acme/tools.git/git-upload-pack",
    ]);
    expect(reported).toEqual([
      {
        token,
        host: "api.example.com",
        port: 443,
        reason: "path",
        method: "POST",
      },
    ]);
  });

  test("a git fetch refused on a read only address is reported with its hint, and never its path", async () => {
    expect(await ask(post("/acme/tools.git/git-upload-pack"))).toBe(
      notAllowed("POST"),
    );
    expect(reported).toEqual([
      {
        token,
        host: "api.example.com",
        port: 443,
        reason: "method",
        method: "POST",
        hint: "git_fetch",
      },
    ]);
  });

  test("[보안] a request for another host inside the TLS is refused", async () => {
    const answer = await ask(
      "GET / HTTP/1.1\r\nhost: plain.example.com\r\n\r\n",
    );
    expect(answer).toStartWith("HTTP/1.1 403 Forbidden\r\n");
    expect(answer).toEndWith(
      "egress denied: the host field is not the CONNECT authority\n",
    );
    expect(dialled).toEqual([]);
  });

  test("[보안] a request that is no origin-form request for the authority is refused", async () => {
    for (const request of [
      "GET https://plain.example.com/ HTTP/1.1\r\nhost: api.example.com\r\n\r\n",
      "CONNECT plain.example.com:443 HTTP/1.1\r\nhost: api.example.com\r\n\r\n",
      "GET / HTTP/1.1\r\n\r\n",
    ]) {
      expect(await ask(request)).toStartWith("HTTP/1.1 400 Bad Request\r\n");
    }
    expect(dialled).toEqual([]);
  });

  test("[보안] an upstream whose certificate is not for the host is answered 502, with nothing sent to it", async () => {
    const { raw } = await tunnel("other.example.com:443");
    const socket = await secured(raw, "other.example.com");
    const answer = await exchange(
      socket,
      "GET /secret HTTP/1.1\r\nhost: other.example.com\r\n\r\n",
    );
    socket.destroy();
    expect(answer).toStartWith("HTTP/1.1 502 Could not connect\r\n");
    expect(answer).toContain('"code":"address_certificate_unverified"');
    expect(received).toEqual([]);
  });

  test("[보안] the upstream is dialled with TLS that keeps its default verification and no root of its own", async () => {
    expect(await ask(get("/"))).toStartWith("HTTP/1.1 200 OK\r\n");
    expect(dialledTls).toEqual([{ serverName: "api.example.com" }]);
  });

  test("[보안] the dial the proxy makes by default trusts the public roots: an upstream chained to no public root is refused", async () => {
    const to = {
      hostname: "127.0.0.1",
      port: upstream.port ?? 0,
      socket: { data() {} },
    };
    // The same upstream is reached when its root is trusted, so the refusal is
    // the verification's and not the address's.
    const trusted = await dialVerified(
      (options) =>
        Bun.connect({
          ...options,
          ...(options.tls === undefined
            ? {}
            : { tls: { ...options.tls, ca: roots.pem } }),
        }),
      to,
      "api.example.com",
    );
    trusted.end();
    await expect(
      dialVerified(Bun.connect, to, "api.example.com"),
    ).rejects.toThrow(/^the upstream/);
  });

  test("[보안] a path written with an unreserved character encoded is judged as the upstream reads it, inside the TLS too", async () => {
    authority.rules["api.example.com"] = [
      { kind: "block", methods: null, path_patterns: ["^/admin"] },
      { kind: "allow", methods: ["GET"], path_patterns: ["^/"] },
    ];
    expect(await ask(get("/%61dmin"))).toBe(notAllowed("GET"));
    expect(await ask(get("/admin"))).toBe(notAllowed("GET"));
    expect(received).toEqual([]);
    expect(reported.map((denial) => denial.reason)).toEqual([
      "blocked",
      "blocked",
    ]);
    expect(await ask(get("/open"))).toStartWith("HTTP/1.1 200 OK\r\n");
    expect(received).toEqual(["GET /open"]);
  });

  test("[보안] a ClientHello for another name is dropped before any certificate is shown", async () => {
    const { raw, closed } = await tunnel("api.example.com:443");
    const failed = await secured(raw, "plain.example.com").then(
      () => null,
      (error: Error) => error,
    );
    expect(failed).toBeInstanceOf(Error);
    await until(closed);
    expect(closed()).toBe(true);
    // No certificate was shown, so no handshake is reported as failed.
    expect(reported).toEqual([]);
  });

  test("[보안] bytes sent behind the CONNECT, before its 200, end the connection", async () => {
    const { answer, closed } = await tunnel(
      "api.example.com:443",
      proxy,
      "GET / HTTP/1.1\r\nhost: api.example.com\r\n\r\n",
    );
    await until(closed);
    expect(answer).toBe("");
    expect(closed()).toBe(true);
    expect(dialled).toEqual([]);
  });

  test("nothing follows a 200 until the client had its time, and what it sent meanwhile is kept", async () => {
    const time = Promise.withResolvers<void>();
    const waits = [time.promise];
    const held = await startProxy({
      tunnelTaken: () => waits.shift() ?? Promise.resolve(),
    });
    const { raw } = await tunnel("api.example.com:443", held);
    try {
      // Carried by hand, so that what comes is seen before TLS takes it.
      let answered = 0;
      const carried = new Duplex({
        read() {},
        write: (chunk, _, done) => void raw.write(chunk, done),
      });
      raw.on("data", (chunk) => {
        answered += chunk.length;
        carried.push(chunk);
      });
      raw.resume();
      const shaken = secured(
        carried as unknown as net.Socket,
        "api.example.com",
      );
      await until(() => raw.bytesWritten > 300);
      // Another connection's whole exchange is time enough for an answer.
      expect(await ask(get("/other"), held)).toContain("200 OK");
      expect(answered).toBe(0);

      time.resolve();
      expect(await exchange(await shaken, get("/kept"))).toContain("200 OK");
      expect(received).toEqual(["GET /other", "GET /kept"]);
    } finally {
      raw.destroy();
      held.stop();
    }
  });

  test("a client that leaves before its time is up holds no connection", async () => {
    const time = Promise.withResolvers<void>();
    const held = await startProxy({ tunnelTaken: () => time.promise });
    const { raw, closed } = await tunnel("api.example.com:443", held);
    raw.destroy();
    await until(closed);
    time.resolve();
    await until(() => held.open() === 0);
    expect(held.open()).toBe(0);
    expect(reported).toEqual([]);
    expect(kept).toEqual([]);
    held.stop();
  });

  test("a client that does not trust the authority is reported once as a failed handshake", async () => {
    const { raw, closed } = await tunnel("api.example.com:443");
    const failed = await secured(raw, "api.example.com", {
      ca: roots.pem,
    }).then(
      () => null,
      (error: Error) => error,
    );
    expect(failed).toBeInstanceOf(Error);
    raw.destroy();
    await until(() => closed() && reported.length > 0);
    expect(reported).toEqual([
      {
        token,
        host: "api.example.com",
        port: 443,
        reason: "tls_handshake_failed",
      },
    ]);
    expect(kept).toEqual([
      [token, "local_certificate_refused", "api.example.com"],
    ]);
  });

  test("an upgrade off HTTP is refused there and reported as a websocket", async () => {
    authority.rules["api.example.com"] = [
      { kind: "allow", methods: null, path_patterns: ["^/socket$"] },
    ];
    const answer = await ask(
      get(
        "/socket",
        "connection: Upgrade",
        "upgrade: websocket",
        "sec-websocket-version: 13",
        `sec-websocket-key: ${btoa(crypto.randomUUID().slice(0, 16))}`,
      ),
    );
    expect(answer).toBe(
      refusal(agentError("CONNECTION_UPGRADE_REFUSED", { fill: { host } })),
    );
    expect(received).toEqual([]);
    expect(reported).toEqual([
      {
        token,
        host: "api.example.com",
        port: 443,
        reason: "websocket",
        method: "GET",
      },
    ]);
  });

  test("[보안] no line and no report carries a path, a query, a header or a body", async () => {
    const mark = `m${crypto.randomUUID().replaceAll("-", "")}`;
    await ask(get(`/${mark}-path?q=${mark}-query`, `x-probe: ${mark}-header`));
    await ask(
      `POST /${mark}-path?q=${mark}-query HTTP/1.1\r\nhost: api.example.com\r\nx-probe: ${mark}-header\r\ncontent-length: ${mark.length}\r\n\r\n${mark}`,
    );
    expect(received).toEqual([`GET /${mark}-path?q=${mark}-query`]);
    expect(reported).toHaveLength(1);
    expect(lines.length).toBeGreaterThan(0);
    expect(`${lines.join("\n")}${JSON.stringify(reported)}`).not.toContain(
      mark,
    );
  });

  test("a leaf that cannot be had answers the CONNECT 503 before anything is dialled", async () => {
    const fresh = await startProxy();
    try {
      authority.leaf = () => ({ status: 503 });
      const { answer } = await tunnel("api.example.com:443", fresh);
      expect(answer).toStartWith(
        "HTTP/1.1 503 Service Unavailable\r\nretry-after: 1\r\n",
      );
      expect(answer).toContain('"code":"address_not_checked"');
      expect(dialled).toEqual([]);
      // No certificate is signed for this host at all: not to be asked again.
      authority.leaf = () => ({ status: 400 });
      const refused = await tunnel("api.example.com:443", fresh);
      expect(refused.answer).toStartWith("HTTP/1.1 403 Blocked by Werft\r\n");
      expect(refused.answer).toContain('"code":"address_not_readable"');
    } finally {
      fresh.stop();
    }
  });

  test("a leaf that cannot be had for a moment is waited for", async () => {
    const holding = await startProxy({
      undecidedHold: { ms: 3_000, backoffMs: [20] },
    });
    try {
      authority.leaf = () => {
        if (authority.leafAsked.length === 3) authority.leaf = null;
        return { status: 503 };
      };
      const opened = await tunnel("api.example.com:443", holding);
      expect(opened.answer).toStartWith("HTTP/1.1 200 ");
      expect(authority.leafAsked).toHaveLength(4);
      opened.raw.destroy();
    } finally {
      holding.stop();
    }
  });

  test("a tunnel that waited for its leaf is judged again from its start, and holds its room once", async () => {
    // Room for one connection this proxy reads.
    const holding = await startProxy({
      undecidedHold: { ms: 3_000, backoffMs: [20] },
      connectionRoomBytes: 2 * TUNNEL_BYTES,
    });
    try {
      const inTurn = async (then: () => void) => {
        authority.leafAsked.length = 0;
        authority.leaf = () => {
          if (authority.leafAsked.length === 3) {
            authority.leaf = null;
            then();
          }
          return { status: 503 };
        };
        return tunnel("api.example.com:443", holding);
      };
      const refused = await inTurn(() => {
        authority.denied = ["api.example.com"];
      });
      expect(refused.answer).toStartWith("HTTP/1.1 403 ");
      expect(authority.leafAsked).toHaveLength(3);
      authority.denied = [];
      const narrowed = await inTurn(() => {
        authority.rules["api.example.com"] = [
          { kind: "allow", methods: ["GET"], path_patterns: ["^/v1/"] },
        ];
      });
      expect(narrowed.answer).toStartWith("HTTP/1.1 200 ");
      const socket = await secured(narrowed.raw, "api.example.com");
      const answer = await exchange(socket, get("/elsewhere"));
      expect(answer).toStartWith("HTTP/1.1 403 ");
      expect(dialled).toEqual([]);
      socket.destroy();
      // All the room came back: another is read once these are gone.
      const next = await tunnel("api.example.com:443", holding);
      expect(next.answer).toStartWith("HTTP/1.1 200 ");
      next.raw.destroy();
    } finally {
      holding.stop();
    }
  });

  test("connections to one host share one leaf question, and the next asks none", async () => {
    const fresh = await startProxy({ maxConnectionsPerClient: 64 });
    try {
      const opened = await Promise.all(
        Array.from({ length: 50 }, () => tunnel("api.example.com:443", fresh)),
      );
      for (const one of opened) {
        expect(one.answer).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
        one.raw.destroy();
      }
      expect(authority.leafAsked).toEqual(["api.example.com"]);
      const again = await tunnel("api.example.com:443", fresh);
      again.raw.destroy();
      expect(authority.leafAsked).toEqual(["api.example.com"]);
    } finally {
      fresh.stop();
    }
  });

  test("[보안] rules that change while a connection is open end it", async () => {
    const watching = await startProxy({}, 30);
    try {
      const { raw } = await tunnel("api.example.com:443", watching);
      const socket = await secured(raw, "api.example.com");
      let ended = false;
      socket.once("close", () => {
        ended = true;
      });
      const first = await exchange(socket, get("/", "connection: keep-alive"));
      expect(first).toStartWith("HTTP/1.1 200 OK\r\n");
      await Bun.sleep(100);
      expect(ended).toBe(false);
      authority.rules["api.example.com"] = [
        { kind: "allow", methods: ["GET"], path_patterns: ["^/v1/"] },
      ];
      await until(() => ended);
      expect(ended).toBe(true);
    } finally {
      watching.stop();
    }
  });

  test("an inspected connection takes its bytes over a tunnel's, and the next waits for them", async () => {
    // Room for two tunnels, or for one connection this proxy reads.
    const narrow = await startProxy({
      connectionRoomBytes: 2 * TUNNEL_BYTES,
    });
    try {
      const held = await tunnel("api.example.com:443", narrow);
      expect(held.answer).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
      let answered = false;
      const next = tunnel("plain.example.com:443", narrow).then((one) => {
        answered = true;
        return one;
      });
      await Bun.sleep(150);
      expect(answered).toBe(false);
      held.raw.destroy();
      const served = await next;
      expect(served.answer).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
      served.raw.destroy();
    } finally {
      narrow.stop();
    }
  });
});

describe("a tunnel of an attempt that only reads", () => {
  const send = (method: string, path = "/v1/items", ...headers: string[]) =>
    ask(post(path, ...headers).replace("POST", method));
  const readsOnly = refusal(
    agentError("ADDRESS_LOOK_AROUND", { fill: { host } }),
  );

  test("[보안] passes a request that reads to an address allowed whole, and refuses each that writes with one report", async () => {
    delete authority.rules["api.example.com"];
    authority.readsOnly = true;
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(await send(method)).toStartWith("HTTP/1.1 200 OK\r\n");
    }
    expect(received).toHaveLength(3);
    expect(reported).toEqual([]);

    const writes = ["POST", "PUT", "PATCH", "DELETE", "PROPFIND"];
    for (const method of writes) {
      expect(await send(method)).toBe(readsOnly);
    }
    expect(received).toHaveLength(3);
    expect(reported).toEqual(
      writes.map((method) => ({
        token,
        host: "api.example.com",
        port: 443,
        reason: "look_around",
        method,
      })),
    );

    // The person's turn that follows is asked about as its own attempt's.
    authority.readsOnly = false;
    const { raw } = await tunnel("api.example.com:443");
    const socket = await secured(raw, "api.example.com", {
      rejectUnauthorized: false,
    });
    expect(await exchange(socket, post("/v1/items"))).toStartWith(
      "HTTP/1.1 200 OK\r\n",
    );
    socket.destroy();
    expect(received.at(-1)).toBe("POST /v1/items");
    expect(reported).toHaveLength(writes.length);
  });

  test("[보안] an override header's method is held to reading too", async () => {
    delete authority.rules["api.example.com"];
    authority.readsOnly = true;
    expect(await send("GET", "/", "x-http-method-override: DELETE")).toBe(
      readsOnly,
    );
    expect(
      await send("POST", "/a/b/git-upload-pack", "x-http-method: PUT"),
    ).toBe(readsOnly);
    expect(dialled).toEqual([]);
  });

  test("[보안] a POST is refused whatever its path, its content type and the entries that open POST, a git read's too", async () => {
    authority.readsOnly = true;
    const opens = { kind: "allow", methods: ["GET", "POST"] };
    for (const rules of [
      undefined,
      [{ ...opens, path_patterns: [] }],
      [GIT_FETCH],
    ]) {
      if (rules === undefined) delete authority.rules["api.example.com"];
      else authority.rules["api.example.com"] = rules;
      for (const path of [
        "/acme/tools.git/git-upload-pack",
        ...(rules?.[0] === GIT_FETCH
          ? []
          : [
              "/acme/tools.git/git-receive-pack",
              "/acme/tools.git/git-upload-pack/x",
              "/graphql",
              "/",
            ]),
      ]) {
        expect(
          await send(
            "POST",
            path,
            "content-type: application/x-git-upload-pack-request",
          ),
        ).toBe(readsOnly);
      }
    }
    expect(dialled).toEqual([]);
  });

  test("[보안] an address an API connection has a key for is read, and each method that writes is refused before the key is asked for", async () => {
    delete authority.rules["api.example.com"];
    authority.connections = { "api.example.com": ["authorization"] };
    authority.readsOnly = true;
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(await send(method)).toStartWith("HTTP/1.1 200 OK\r\n");
    }
    expect(authority.asked).toHaveLength(3);
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(await send(method)).toBe(readsOnly);
    }
    expect(authority.asked).toHaveLength(3);
    expect(received).toHaveLength(3);
  });

  test("[보안] a connection opened before the attempt only reads is ended", async () => {
    const watching = await startProxy({}, 30);
    try {
      delete authority.rules["api.example.com"];
      const { raw, closed } = await tunnel("api.example.com:443", watching);
      const socket = await secured(raw, "api.example.com", {
        rejectUnauthorized: false,
      });
      await exchange(socket, get("/", "connection: keep-alive"));
      await Bun.sleep(100);
      expect(closed()).toBe(false);
      authority.readsOnly = true;
      await until(closed);
      expect(closed()).toBe(true);
    } finally {
      watching.stop();
    }
  });
});

describe("a tunnel to an address no entry narrows", () => {
  test("[보안] is carried as before: the client sees the upstream's own certificate and no leaf is asked for", async () => {
    const { raw, answer } = await tunnel("plain.example.com:443");
    expect(answer).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
    const socket = await secured(raw, "plain.example.com", {
      rejectUnauthorized: false,
    });
    expect(socket.getPeerCertificate().fingerprint256).toBe(
      new X509Certificate(site.der).fingerprint256,
    );
    expect(
      createHash("sha256").update(socket.getPeerCertificate().raw).digest(),
    ).toEqual(createHash("sha256").update(site.der).digest());
    socket.destroy();
    expect(authority.leafAsked).toEqual([]);
    expect(dialled).toEqual(["93.184.216.35"]);
  });

  test("a websocket's upgrade passes inside the tunnel, unread", async () => {
    const { raw } = await tunnel("plain.example.com:443");
    const socket = await secured(raw, "plain.example.com", {
      rejectUnauthorized: false,
    });
    const answer = await exchange(
      socket,
      [
        "GET /socket HTTP/1.1",
        "host: plain.example.com",
        "connection: Upgrade",
        "upgrade: websocket",
        "sec-websocket-version: 13",
        `sec-websocket-key: ${btoa(crypto.randomUUID().slice(0, 16))}`,
        "content-length: 0",
        "",
        "",
      ].join("\r\n"),
    );
    socket.destroy();
    expect(answer).toStartWith("HTTP/1.1 101 Switching Protocols\r\n");
    expect(received).toEqual(["GET /socket"]);
  });

  test("a destination off the lists is refused at the CONNECT, in the same shape", async () => {
    const { answer } = await tunnel("unlisted.example.org:443");
    expect(answer).toBe(
      refusal(
        agentError("ADDRESS_NOT_ALLOWED", {
          fill: { host: "unlisted.example.org" },
        }),
      ),
    );
    expect(authority.leafAsked).toEqual([]);
    expect(dialled).toEqual([]);
  });
});
