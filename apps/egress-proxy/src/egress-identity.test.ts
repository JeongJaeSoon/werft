import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import type { Socket, TCPSocketListener } from "bun";
import {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
} from "./credential.ts";
import { createEgressBind } from "./egress-bind.ts";
import {
  createAllowedLine,
  createEgressWho,
  createWorkerAddresses,
  type EgressIdentity,
  type EgressWho,
  identityOf,
  WORKER_ADDRESS_MS,
  type WorkerAddresses,
} from "./egress-identity.ts";
import {
  createForwardAllow,
  type ForwardAllow,
  type ForwardBound,
} from "./forward-allow.ts";
import { createProxyLogger, type ProxyLogger } from "./logger.ts";
import type { EgressResolver } from "./policy.ts";
import {
  type EgressProxyOptions,
  type EgressProxyServer,
  startEgressProxy,
} from "./proxy.ts";

const bearer = randomBytes(24).toString("base64url");
const reportToken = () => `wed_${randomBytes(32).toString("base64url")}`;
const basic = (password: string) => `Basic ${btoa(`werft:${password}`)}`;
const identity: EgressIdentity = {
  workspace_id: crypto.randomUUID(),
  session_id: crypto.randomUUID(),
  attempt_id: `att_${crypto.randomUUID()}`,
  turn_id: "4",
  agent_id: `agt_${crypto.randomUUID()}`,
};

type Served = { status: number; body?: unknown; afterMs?: number };
type Asked = { token: string; client: string; who?: true; host?: string };

/** The fake authorizer: what it answers each question, and what it was asked. */
const authority = {
  who: (): Served => ({ status: 200, body: { identity } }),
  forward: (): Served => ({
    status: 200,
    body: { decision: "deny", reason: "not_listed" },
  }),
  asked: [] as Asked[],
  answered: 0,
  mark: (_body: Record<string, unknown>): unknown => ({ decision: "allow" }),
  /** Each mark question, token or none. */
  marked: [] as Array<Record<string, unknown>>,
};

const silent: ProxyLogger = { debug() {}, error() {}, info() {}, warn() {} };
const lines: string[] = [];
const logger = createProxyLogger("info", (line) => void lines.push(line));
const allowedLines = () =>
  lines
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((record) => record.message === "Egress allowed");

const resolve: EgressResolver = async (host) => {
  if (host === "listed.example.com") return ["93.184.216.34"];
  if (host === "api.example.com") return ["93.184.216.35"];
  throw new Error("NXDOMAIN");
};

let authorizer: ReturnType<typeof Bun.serve>;
let upstream: TCPSocketListener<undefined>;
let proxy: EgressProxyServer;
let plain: EgressProxyServer;
/** What the proxy under test asks with; swapped per test. */
let who: EgressWho;

const whoAt = (authorizerUrl: string) =>
  createEgressWho({ authorizerUrl, token: bearer, logger, askTimeoutMs: 300 });

beforeAll(async () => {
  authorizer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Asked & { mark?: true };
      // A listed destination is asked about before it opens; these tests
      // are of the line written once it stands (listed-mark.test.ts).
      if (body.mark === true) {
        authority.marked.push(body);
        return Response.json(authority.mark(body));
      }
      authority.asked.push(body);
      const served = body.who === true ? authority.who() : authority.forward();
      if (served.afterMs !== undefined) await Bun.sleep(served.afterMs);
      authority.answered += 1;
      return served.body === undefined
        ? new Response(null, { status: served.status })
        : Response.json(served.body, { status: served.status });
    },
  });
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
  const options = (withWho: boolean): EgressProxyOptions => ({
    selfAddresses: () => [],
    logger: withWho ? logger : silent,
    policy: {
      allow: [
        { host: "listed.example.com", port: 443 },
        { host: "listed.example.com", port: 80 },
      ],
      allowPrivate: [],
    },
    port: 0,
    resolve,
    connect: (dial) =>
      Bun.connect({
        hostname: "127.0.0.1",
        port: upstream.port,
        socket: dial.socket,
      }),
    forwardAllow: createForwardAllow({
      authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
      token: bearer,
      logger: silent,
      resolve,
      refusalMemoryMs: 0,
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
  who = whoAt(`http://127.0.0.1:${authorizer.port}`);
  proxy = await startEgressProxy({
    ...options(true),
    who: (token, client) => who(token, client),
  });
  plain = await startEgressProxy(options(false));
});

afterAll(() => {
  proxy.stop();
  plain.stop();
  authorizer.stop(true);
  upstream.stop(true);
});

beforeEach(() => {
  authority.who = () => ({ status: 200, body: { identity } });
  authority.forward = () => ({
    status: 200,
    body: { decision: "deny", reason: "not_listed" },
  });
  authority.asked.length = 0;
  authority.answered = 0;
  authority.mark = () => ({ decision: "allow" });
  authority.marked.length = 0;
  lines.length = 0;
  // A fresh memory, so one test's answer is not another's.
  who = whoAt(`http://127.0.0.1:${authorizer.port}`);
});

const until = async (done: () => boolean, ms = 3_000) => {
  const end = Date.now() + ms;
  while (!done() && Date.now() < end) await Bun.sleep(5);
};

/** One request through `port`: the bytes answered once a head has come. */
async function through(port: number, head: string): Promise<string> {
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
  socket.write(`${head}\r\n\r\n`);
  await until(() => text.includes("\r\n\r\n"));
  if (head.startsWith("GET ")) await until(() => text.endsWith("ok"));
  socket.end();
  return text;
}

const connect = (host: string, auth?: string) =>
  `CONNECT ${host} HTTP/1.1${auth === undefined ? "" : `\r\nproxy-authorization: ${auth}`}`;
const get = (auth?: string) =>
  `GET http://listed.example.com/ HTTP/1.1\r\nhost: listed.example.com${auth === undefined ? "" : `\r\nproxy-authorization: ${auth}`}`;

const NAMED = {
  workspace_id: identity.workspace_id,
  session_id: identity.session_id,
  attempt_id: identity.attempt_id,
  turn_id: identity.turn_id,
};

describe("an allowed line names whose attempt it is", () => {
  test("on a listed destination, tunnelled or forwarded", async () => {
    const token = reportToken();
    expect(
      await through(
        proxy.port,
        connect("listed.example.com:443", basic(token)),
      ),
    ).toStartWith("HTTP/1.1 200");
    await until(() => allowedLines().length === 1);
    expect(await through(proxy.port, get(basic(token)))).toEndWith("ok");
    await until(() => allowedLines().length === 2);
    const [tunnel, forwarded] = allowedLines();
    expect(tunnel).toMatchObject({
      ...NAMED,
      fields: {
        agent_id: identity.agent_id,
        host: "listed.example.com",
        method: "connect",
        port: 443,
        scope: "public",
      },
    });
    // Nothing rides a named line beside these: a token would be one more key.
    expect(tunnel?.fields).toEqual({
      address: "93.184.216.34",
      agent_id: identity.agent_id,
      host: "listed.example.com",
      method: "connect",
      port: 443,
      scope: "public",
    });
    expect(forwarded).toMatchObject({
      ...NAMED,
      fields: { agent_id: identity.agent_id, method: "forward", port: 80 },
    });
    // Both from one attempt within the memory: asked once.
    expect(authority.asked).toEqual([
      { token, client: "127.0.0.1", who: true },
    ]);
  });

  test("on a destination its workspace allows", async () => {
    authority.forward = () => ({
      status: 200,
      body: {
        decision: "allow",
        network: "public",
        deny: ["db.internal"],
        credential_hosts: [],
      },
    });
    const token = reportToken();
    expect(
      await through(proxy.port, connect("api.example.com:443", basic(token))),
    ).toStartWith("HTTP/1.1 200");
    await until(() => allowedLines().length === 1);
    expect(allowedLines()[0]).toMatchObject({
      ...NAMED,
      fields: { agent_id: identity.agent_id, host: "api.example.com" },
    });
  });
});

const answering = (served: Served) => () => {
  authority.who = () => served;
};
/** Nothing listens on port 1: the authorizer is down. */
const down = () => {
  who = whoAt("http://127.0.0.1:1");
};

/** The one line written: no identity key on it, and why. */
const expectUnnamed = (missing: string | undefined) => {
  expect(allowedLines()).toHaveLength(1);
  const [line] = allowedLines();
  for (const key of [...Object.keys(NAMED), "agent_id"]) {
    expect(line).not.toHaveProperty(key);
    expect(line?.fields).not.toHaveProperty(key);
  }
  expect(line?.fields).toEqual({
    address: "93.184.216.34",
    host: "listed.example.com",
    method: "connect",
    port: 443,
    scope: "public",
    // Which, depends on what earlier tests named from this peer: see the
    // source's own tests below.
    ...(missing === undefined
      ? {}
      : { identity_missing: missing, source: expect.any(String) }),
  });
};

describe("an unnamed line says why", () => {
  const tokenless: Array<[string, () => string | undefined]> = [
    ["no credentials", () => undefined],
    [
      "a password that is no token",
      () => basic(`wrong_${randomBytes(16).toString("hex")}`),
    ],
    [
      "another user's credentials",
      () => `Basic ${btoa(`operator:${reportToken()}`)}`,
    ],
  ];
  for (const [name, auth] of tokenless) {
    test(`no_token: ${name}, and no one is asked`, async () => {
      await through(proxy.port, connect("listed.example.com:443", auth()));
      await until(() => allowedLines().length === 1);
      expectUnnamed("no_token");
      expect(authority.asked).toEqual([]);
    });
  }

  test("not_named: the authorizer answers that the token names no one", async () => {
    authority.who = () => ({ status: 200, body: { identity: null } });
    await through(
      proxy.port,
      connect("listed.example.com:443", basic(reportToken())),
    );
    await until(() => allowedLines().length === 1);
    expectUnnamed("not_named");
  });

  test("not_named: a peer with no address, whom a token is held to no one for", () => {
    const asked: string[] = [];
    createAllowedLine(logger, async (token) => {
      asked.push(token);
      return identity;
    })(
      {
        kind: "connect",
        host: "listed.example.com",
        port: 443,
        proxyAuthorization: () => basic(reportToken()),
      },
      "",
      "93.184.216.34",
      "public",
    );
    expectUnnamed("not_named");
    expect(asked).toEqual([]);
  });

  const unanswered: Array<[string, () => void]> = [
    ["fails", answering({ status: 500 })],
    ["is from before the question (400)", answering({ status: 400 })],
    ["is from before the question (404)", answering({ status: 404 })],
    ["answers no identity at all", answering({ status: 200, body: {} })],
    ["answers what is no JSON", answering({ status: 200 })],
    ["is down", down],
  ];
  for (const [name, arrange] of unanswered) {
    test(`unanswered: an authorizer that ${name}`, async () => {
      arrange();
      await through(
        proxy.port,
        connect("listed.example.com:443", basic(reportToken())),
      );
      await until(() => allowedLines().length === 1);
      expectUnnamed("unanswered");
    });
  }

  test("a proxy with no one to ask writes the line as before, with no reason", () => {
    createAllowedLine(logger, undefined)(
      {
        kind: "connect",
        host: "listed.example.com",
        port: 443,
        proxyAuthorization: () => basic(reportToken()),
      },
      "10.0.3.2",
      "93.184.216.34",
      "public",
    );
    expectUnnamed(undefined);
  });
});

// CI has git on the runner; a machine without it skips rather than fails.
describe.skipIf(Bun.which("git") === null && process.env.CI === undefined)(
  "real git behind the proxy, its proxy variable holding the token",
  () => {
    /**
     * `git ls-remote` of a listed host, as an engine's tool runs it. The
     * upstream speaks no TLS, so git is ended once its tunnel's line is
     * written.
     */
    async function gitThrough(
      token: string,
      environment: Record<string, string>,
    ): Promise<void> {
      const via = `http://werft:${token}@127.0.0.1:${proxy.port}`;
      const child = Bun.spawn(
        ["git", "ls-remote", "https://listed.example.com/repository.git"],
        {
          env: {
            PATH: process.env.PATH ?? "",
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_TERMINAL_PROMPT: "0",
            HTTPS_PROXY: via,
            https_proxy: via,
            ...environment,
          },
          stdout: "ignore",
          stderr: "ignore",
        },
      );
      await until(() => allowedLines().length === 1, 10_000);
      child.kill();
      await child.exited;
    }

    test("told Basic, as the engine's environment tells it: the line is named", async () => {
      const token = reportToken();
      await gitThrough(token, { GIT_HTTP_PROXY_AUTHMETHOD: "basic" });
      expect(allowedLines()).toHaveLength(1);
      expect(allowedLines()[0]).toMatchObject({
        ...NAMED,
        fields: {
          agent_id: identity.agent_id,
          host: "listed.example.com",
          method: "connect",
          port: 443,
        },
      });
      expect(allowedLines()[0]?.fields).not.toHaveProperty("identity_missing");
      expect(authority.asked).toEqual([
        { token, client: "127.0.0.1", who: true },
      ]);
    }, 20_000);

    test("git left to its default sends no token until a 407 asks, and is seen as its address's attempt's", async () => {
      authority.mark = (body) => ({
        decision: "allow",
        marked: body.token === undefined ? "address" : "token",
      });
      await gitThrough(reportToken(), {});
      expect(authority.asked).toEqual([]);
      expect(allowedLines()).toHaveLength(1);
      expect(allowedLines()[0]?.fields).toEqual({
        address: "93.184.216.34",
        host: "listed.example.com",
        method: "connect",
        port: 443,
        scope: "public",
        identity_missing: "no_token",
        source: "worker",
        mark: "address",
      });
      expect(authority.marked).toEqual([
        {
          host: "listed.example.com",
          port: 443,
          client: "127.0.0.1",
          mark: true,
        },
      ]);
    }, 20_000);
  },
);

describe("the question changes nothing about the connection", () => {
  const cases: Array<[string, () => void]> = [
    ["fails", answering({ status: 500 })],
    ["is from before the question", answering({ status: 400 })],
    ["is not known", answering({ status: 404 })],
    ["is slow", answering({ status: 200, body: { identity }, afterMs: 1_000 })],
    ["is down", down],
  ];
  for (const [name, arrange] of cases) {
    test(`an authorizer that ${name}: the same bytes, before any answer`, async () => {
      arrange();
      const token = reportToken();
      const before = await through(
        plain.port,
        connect("listed.example.com:443", basic(token)),
      );
      const tunnel = await through(
        proxy.port,
        connect("listed.example.com:443", basic(token)),
      );
      // A slow answer is still a second away: the tunnel did not wait for it.
      if (name === "is slow") expect(authority.answered).toBe(0);
      expect(tunnel).toBe(before);
      expect(tunnel).toBe("HTTP/1.1 200 Connection Established\r\n\r\n");
      expect(await through(proxy.port, get(basic(token)))).toBe(
        await through(plain.port, get(basic(token))),
      );
      // The line comes all the same, unnamed unless the slow answer came in time.
      await until(() => allowedLines().length === 2);
      expect(allowedLines()).toHaveLength(2);
    });
  }
});

describe("no token, and no digest of one, is written anywhere", () => {
  test("in any line or its inspection, the failures' among them", async () => {
    const tokens: string[] = [];
    for (const arrange of [() => {}, answering({ status: 500 }), down]) {
      arrange();
      const token = reportToken();
      tokens.push(token);
      await through(
        proxy.port,
        connect("listed.example.com:443", basic(token)),
      );
      await until(() => allowedLines().length === tokens.length);
    }
    const written = [
      lines.join("\n"),
      ...lines.map((line) => Bun.inspect(JSON.parse(line))),
    ].join("\n");
    expect(written).toContain("Egress identity could not be read");
    for (const token of tokens) {
      for (const secret of [
        token,
        token.slice(4),
        btoa(`werft:${token}`),
        createHash("sha256").update(token).digest("hex"),
        createHash("sha256").update(`${token}\n127.0.0.1`).digest("hex"),
        bearer,
      ]) {
        expect(written).not.toContain(secret);
      }
    }
  });
});

describe("the question's memory", () => {
  test("a burst asks once, an answer is kept five seconds, another peer asks its own", async () => {
    let at = 0;
    const counted = createEgressWho({
      authorizerUrl: `http://127.0.0.1:${authorizer.port}`,
      token: bearer,
      logger,
      now: () => at,
    });
    const token = reportToken();
    const burst = await Promise.all(
      Array.from({ length: 8 }, () => counted(token, "10.0.3.2")),
    );
    expect(burst).toEqual(Array.from({ length: 8 }, () => identity));
    expect(authority.asked).toHaveLength(1);
    at = 4_999;
    await counted(token, "10.0.3.2");
    expect(authority.asked).toHaveLength(1);
    await counted(token, "10.0.9.9");
    expect(authority.asked).toHaveLength(2);
    at = 5_000;
    await counted(token, "10.0.3.2");
    expect(authority.asked).toHaveLength(3);
  });

  test("an API from before the question is unanswered without a line; another failure is one line", async () => {
    for (const status of [400, 404]) {
      authority.who = () => ({ status });
      expect(
        await whoAt(`http://127.0.0.1:${authorizer.port}`)(
          reportToken(),
          "10.0.3.2",
        ),
      ).toBe("unanswered");
    }
    expect(lines).toEqual([]);
    for (const served of [{ status: 503 }, { status: 200, body: {} }]) {
      lines.length = 0;
      authority.who = () => served;
      expect(
        await whoAt(`http://127.0.0.1:${authorizer.port}`)(
          reportToken(),
          "10.0.3.2",
        ),
      ).toBe("unanswered");
      expect(lines.map((line) => JSON.parse(line).message)).toEqual([
        "Egress identity could not be read",
      ]);
    }
  });
});

describe("an unnamed line's source, by a peer address it never carries", () => {
  const peer = "10.0.3.2";
  let clock = 0;

  /** One line from `client` through `workers`; `auth` unset sends no token. */
  async function sourceFor(
    workers: WorkerAddresses,
    client: string,
    auth?: string,
    answer: Awaited<ReturnType<EgressWho>> = identity,
  ): Promise<Record<string, unknown> | undefined> {
    const written: Array<Record<string, unknown>> = [];
    createAllowedLine(
      {
        ...silent,
        info: (message, fields) => void written.push({ message, ...fields }),
      },
      async () => answer,
      1_000,
      workers,
    )(
      {
        kind: "connect",
        host: "listed.example.com",
        port: 443,
        proxyAuthorization: () => auth,
      },
      client,
      "93.184.216.34",
      "public",
    );
    await until(() => written.length === 1, 1_000);
    return written[0];
  }

  const binding = (workers: WorkerAddresses, bound: ForwardBound) =>
    createEgressBind(
      { bind: async () => bound } as unknown as ForwardAllow,
      workers.vouch,
    );

  beforeEach(() => {
    clock = 1_000_000;
  });

  test("worker only for a peer this proxy answered a bind 200 for: not one that never bound, was refused, or bound elsewhere", async () => {
    const workers = createWorkerAddresses(() => clock);
    expect((await sourceFor(workers, peer))?.source).toBe("unknown");

    for (const bound of ["refused", "elsewhere", "unread"] as const) {
      const reply = await binding(workers, bound)(
        () => basic(reportToken()),
        peer,
      );
      expect(reply.status).not.toBe(200);
      expect((await sourceFor(workers, peer))?.source).toBe("unknown");
    }

    const reply = await binding(workers, "bound")(
      () => basic(reportToken()),
      peer,
    );
    expect(reply.status).toBe(200);
    const line = await sourceFor(workers, peer);
    expect(line?.source).toBe("worker");
    expect(line?.identity_missing).toBe("no_token");
    expect(JSON.stringify(line)).not.toContain(peer);
    expect((await sourceFor(workers, "10.0.3.3"))?.source).toBe("unknown");
  });

  test("a token the authorizer names from that peer renews it; one it does not name, or merely carried, does not", async () => {
    const workers = createWorkerAddresses(() => clock);
    for (const missing of ["not_named", "unanswered"] as const) {
      const line = await sourceFor(
        workers,
        peer,
        basic(reportToken()),
        missing,
      );
      expect(line?.identity_missing).toBe(missing);
      expect(line?.source).toBe("unknown");
    }
    expect((await sourceFor(workers, peer))?.source).toBe("unknown");

    const named = await sourceFor(workers, peer, basic(reportToken()));
    expect(named?.attempt_id).toBe(identity.attempt_id);
    expect((await sourceFor(workers, peer))?.source).toBe("worker");
  });

  test("ten minutes after the last bind or naming the peer is unknown again; either renews it", async () => {
    const workers = createWorkerAddresses(() => clock);
    await binding(workers, "bound")(() => basic(reportToken()), peer);
    clock += WORKER_ADDRESS_MS - 1;
    expect((await sourceFor(workers, peer))?.source).toBe("worker");
    clock += 1;
    expect((await sourceFor(workers, peer))?.source).toBe("unknown");

    await sourceFor(workers, peer, basic(reportToken()));
    clock += WORKER_ADDRESS_MS - 1;
    expect((await sourceFor(workers, peer))?.source).toBe("worker");
    await binding(workers, "bound")(() => basic(reportToken()), peer);
    clock += WORKER_ADDRESS_MS - 1;
    expect((await sourceFor(workers, peer))?.source).toBe("worker");
    clock += 1;
    expect((await sourceFor(workers, peer))?.source).toBe("unknown");
  });

  test("the window is ten minutes", () => {
    expect(WORKER_ADDRESS_MS).toBe(600_000);
  });

  test("worker up to 599,999 ms after the bind; unknown at 600,000 ms and after", () => {
    for (const [after, source] of [
      [599_999, "worker"],
      [600_000, "unknown"],
      [660_000, "unknown"],
    ] as const) {
      clock = 0;
      const workers = createWorkerAddresses(() => clock);
      workers.vouch(peer);
      clock = after;
      expect([after, workers.sourceOf(peer)]).toEqual([after, source]);
    }
  });

  test("a bind from a second peer keeps the first a worker's", () => {
    const workers = createWorkerAddresses(() => clock);
    workers.vouch(peer);
    clock += 60_000;
    workers.vouch("10.0.3.3");
    expect(workers.sourceOf(peer)).toBe("worker");
    expect(workers.sourceOf("10.0.3.3")).toBe("worker");
  });
});

describe("the line's deadline", () => {
  test("unanswered: an answer that never comes leaves the line unnamed, written at the deadline", async () => {
    const written: Array<Record<string, unknown>> = [];
    const line = createAllowedLine(
      {
        ...silent,
        info: (message, fields) => void written.push({ message, ...fields }),
      },
      () => new Promise(() => {}),
      20,
    );
    line(
      {
        kind: "connect",
        host: "listed.example.com",
        port: 443,
        proxyAuthorization: () => basic(reportToken()),
      },
      "10.0.3.2",
      "93.184.216.34",
      "public",
    );
    expect(written).toEqual([]);
    await until(() => written.length === 1, 1_000);
    expect(written).toEqual([
      {
        message: "Egress allowed",
        address: "93.184.216.34",
        host: "listed.example.com",
        method: "connect",
        port: 443,
        scope: "public",
        identity_missing: "unanswered",
        source: "unknown",
      },
    ]);
  });
});

describe("the answer, read field by field", () => {
  test("only an identity with its session and attempt, and only its known ids", () => {
    expect(identityOf({ identity })).toEqual(identity);
    expect(
      identityOf({
        identity: { session_id: "s", attempt_id: "a", token: "x", turn_id: 4 },
      }),
    ).toEqual({ session_id: "s", attempt_id: "a" });
    for (const body of [
      null,
      { identity: null },
      { identity: [] },
      { identity: { session_id: "s" } },
      { identity: { session_id: "s", attempt_id: "" } },
      { identity: { session_id: "s".repeat(129), attempt_id: "a" } },
    ]) {
      expect(identityOf(body)).toBeNull();
    }
  });
});
