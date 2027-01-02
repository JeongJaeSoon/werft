import { afterEach, describe, expect, test } from "bun:test";
import {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
} from "./credential.ts";
import {
  createForwardAllow,
  type ForwardGrant,
  type ForwardQuestion,
  forwardAnswerOf,
} from "./forward-allow.ts";
import type { ProxyLogger } from "./logger.ts";
import type { EgressResolver } from "./policy.ts";

const rules = {
  addressKeys,
  addressMemory,
  denyOf,
  installationHosts,
  installationRefusal,
  privateRefusal,
};

function recordingLogger() {
  const lines: Array<[string, Record<string, unknown>]> = [];
  const log = (message: string, fields: Record<string, unknown> = {}) => {
    lines.push([message, fields]);
  };
  const logger: ProxyLogger = { debug: log, error: log, info: log, warn: log };
  return { lines, logger };
}

const traceId = () => `egress-trace-${crypto.randomUUID()}`;

const question = (over: Partial<ForwardQuestion> = {}): ForwardQuestion => ({
  token: traceId(),
  host: "api.example.com",
  port: 443,
  client: "172.30.4.7",
  ...over,
});

const ALLOW = {
  decision: "allow",
  network: "public",
  deny: ["db.internal", "10.9.9.9"],
  credential_hosts: [],
};

// Below the ephemeral range and never listened on. A port a stopped listener
// freed can be handed to the next listener of this process, and a connection
// it accepts is not a refusal.
const REFUSING_PORT = 1;

type Served = { status: number; body?: unknown } | "hang";

/** An authorizer whose `/forward` answers what the test says, counting asks. */
function fakeAuthorizer(answer: () => Served) {
  const asked: unknown[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (new URL(request.url).pathname !== "/forward") {
        return new Response(null, { status: 404 });
      }
      asked.push(await request.json());
      const served = answer();
      if (served === "hang") {
        await Bun.sleep(2_000);
        return new Response(null, { status: 500 });
      }
      return served.body === undefined
        ? new Response(null, { status: served.status })
        : Response.json(served.body, { status: served.status });
    },
  });
  return { asked, server, url: `http://127.0.0.1:${server.port}` };
}

const servers: Array<{ stop(force?: boolean): void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

function forwardAllowAt(
  url: string,
  extra: Partial<Parameters<typeof createForwardAllow>[0]> = {},
) {
  const { lines, logger } = recordingLogger();
  const allow = createForwardAllow({
    authorizerUrl: url,
    token: "proxy-bearer",
    logger,
    rules,
    resolve: async () => [],
    ...extra,
  });
  return { allow, lines };
}

describe("forwardAnswerOf", () => {
  test("reads an allow and a deny answer", () => {
    expect(
      forwardAnswerOf({ ...ALLOW, network: "private", recheck: true }, denyOf),
    ).toEqual({
      kind: "allow",
      grant: {
        network: "private",
        deny: ["db.internal", "10.9.9.9"],
        credentialHosts: [],
        recheck: true,
      },
    });
    expect(
      forwardAnswerOf({ decision: "deny", reason: "not_listed" }, denyOf),
    ).toEqual({ kind: "deny", reason: "not_listed" });
  });

  test("reads the rules an allow carries for an address entries narrow", () => {
    expect(
      forwardAnswerOf(
        {
          ...ALLOW,
          rules: [
            { kind: "allow", methods: ["GET"], path_patterns: ["^/v1/"] },
            { kind: "block", methods: null, path_patterns: ["^/v1/admin"] },
          ],
        },
        denyOf,
      ),
    ).toEqual({
      kind: "allow",
      grant: {
        network: "public",
        deny: ["db.internal", "10.9.9.9"],
        credentialHosts: [],
        recheck: false,
        rules: [
          { kind: "allow", methods: ["GET"], pathPatterns: ["^/v1/"] },
          { kind: "block", methods: null, pathPatterns: ["^/v1/admin"] },
        ],
      },
    });
    // Rules not as told open nothing: the whole answer is unread.
    for (const rules of [[], null, [{ kind: "allow" }]]) {
      expect(forwardAnswerOf({ ...ALLOW, rules }, denyOf)).toBeNull();
    }
  });

  test("reads the key headers an allow names for an API connection", () => {
    const connection = { headers: ["authorization", "x-api-key"] };
    expect(forwardAnswerOf({ ...ALLOW, connection }, denyOf)).toMatchObject({
      kind: "allow",
      grant: { connection },
    });
    const beyond = { ...connection, asks_beyond_rules: true };
    expect(
      forwardAnswerOf({ ...ALLOW, connection: beyond }, denyOf),
    ).toMatchObject({
      grant: { connection: { ...connection, asksBeyondRules: true } },
    });
    for (const bad of [null, {}, { headers: "x" }, { headers: [1] }]) {
      expect(forwardAnswerOf({ ...ALLOW, connection: bad }, denyOf)).toBeNull();
    }
  });

  test("an answer not as told is no answer", () => {
    for (const body of [
      null,
      [],
      "allow",
      { decision: "maybe" },
      { decision: "deny" },
      { decision: "deny", reason: "other" },
      { ...ALLOW, network: "internal" },
      { ...ALLOW, deny: [] },
      { ...ALLOW, deny: "db.internal" },
      { ...ALLOW, deny: ["db.internal/x"] },
      { ...ALLOW, credential_hosts: undefined },
      { ...ALLOW, credential_hosts: ["a b"] },
      { ...ALLOW, recheck: "yes" },
      // Not read as true, nor passed over: a write could go out on it.
      { ...ALLOW, reads_only: "yes" },
      { ...ALLOW, reads_only: false },
    ]) {
      expect(forwardAnswerOf(body, denyOf)).toBeNull();
    }
  });
});

describe("asking the authorizer", () => {
  test("sends the question under the proxy's bearer", async () => {
    let seen = null as string | null;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        seen = request.headers.get("authorization");
        return Response.json(ALLOW);
      },
    });
    servers.push(server);
    const { allow } = forwardAllowAt(`http://127.0.0.1:${server.port}`);
    const asked = question();
    expect((await allow.ask(asked)).kind).toBe("allow");
    expect(seen).toBe("Bearer proxy-bearer");
  });

  test("tells the authorizer what it keeps to", async () => {
    const authorizer = fakeAuthorizer(() => ({ status: 200, body: ALLOW }));
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url);
    const asked = question();
    await allow.ask(asked);
    expect(authorizer.asked).toEqual([
      { ...asked, features: ["entry-rules", "reads-only", "preparations"] },
    ]);
  });

  test("a refusal is remembered for its seconds and an allowed answer is not", async () => {
    let answer: Served = { status: 200, body: ALLOW };
    const authorizer = fakeAuthorizer(() => answer);
    servers.push(authorizer.server);
    let clock = 0;
    const { allow } = forwardAllowAt(authorizer.url, { now: () => clock });
    const asked = question();
    await allow.ask(asked);
    await allow.ask(asked);
    expect(authorizer.asked).toHaveLength(2);
    answer = { status: 200, body: { decision: "deny", reason: "not_listed" } };
    expect(await allow.ask(asked)).toEqual({
      kind: "deny",
      reason: "not_listed",
    });
    answer = { status: 200, body: ALLOW };
    clock = 4_999;
    expect((await allow.ask(asked)).kind).toBe("deny");
    expect(authorizer.asked).toHaveLength(3);
    clock = 5_000;
    expect((await allow.ask(asked)).kind).toBe("allow");
    expect(authorizer.asked).toHaveLength(4);
  });

  test("a refusal at one port is not remembered for another", async () => {
    let answer: Served = {
      status: 200,
      body: { decision: "deny", reason: "not_listed" },
    };
    const authorizer = fakeAuthorizer(() => answer);
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url, { now: () => 0 });
    const refused = question({ port: 443 });
    expect((await allow.ask(refused)).kind).toBe("deny");
    answer = { status: 200, body: ALLOW };
    expect((await allow.ask({ ...refused, port: 8443 })).kind).toBe("allow");
    expect(authorizer.asked).toHaveLength(2);
  });

  test("an answer that could not be read is not remembered", async () => {
    let answer: Served = { status: 503 };
    const authorizer = fakeAuthorizer(() => answer);
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url, { now: () => 0 });
    const asked = question();
    expect((await allow.ask(asked)).kind).toBe("unanswered");
    answer = { status: 404 };
    expect((await allow.ask(asked)).kind).toBe("older");
    answer = { status: 200, body: ALLOW };
    expect((await allow.ask(asked)).kind).toBe("allow");
    expect(authorizer.asked).toHaveLength(3);
  });

  test("questions about one destination in flight share one ask", async () => {
    const authorizer = fakeAuthorizer(() => ({ status: 200, body: ALLOW }));
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url);
    const asked = question();
    const answers = await Promise.all([
      allow.ask(asked),
      allow.ask(asked),
      allow.ask(asked),
    ]);
    expect(answers.map((answer) => answer.kind)).toEqual([
      "allow",
      "allow",
      "allow",
    ]);
    expect(authorizer.asked).toHaveLength(1);
    await allow.ask({ ...asked, port: 8443 });
    expect(authorizer.asked).toHaveLength(2);
  });

  test("a question from another address shares no answer in flight", async () => {
    const authorizer = fakeAuthorizer(() => ({ status: 200, body: ALLOW }));
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url);
    const asked = question();
    await Promise.all([
      allow.ask(asked),
      allow.ask({ ...asked, client: "172.30.9.9" }),
    ]);
    // The API sees both addresses and judges each.
    expect(
      authorizer.asked.map((one) => (one as ForwardQuestion).client).sort(),
    ).toEqual(["172.30.4.7", "172.30.9.9"]);
  });

  test("a refusal for one address is not remembered for another", async () => {
    let answer: Served = {
      status: 200,
      body: { decision: "deny", reason: "stale" },
    };
    const authorizer = fakeAuthorizer(() => answer);
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url);
    const asked = question();
    expect((await allow.ask(asked)).kind).toBe("deny");
    answer = { status: 200, body: ALLOW };
    expect((await allow.ask({ ...asked, client: "172.30.9.9" })).kind).toBe(
      "allow",
    );
    expect(authorizer.asked).toHaveLength(2);
  });

  test("a failing API or none is unanswered, an answer that cannot be used unread, and a bad bearer is an error line", async () => {
    let answer: Served = { status: 401 };
    const authorizer = fakeAuthorizer(() => answer);
    servers.push(authorizer.server);
    const { allow, lines } = forwardAllowAt(authorizer.url, {
      askTimeoutMs: 200,
    });
    const kinds: string[] = [];
    for (const served of [
      { status: 401 },
      { status: 500 },
      { status: 200, body: { decision: "allow" } },
      { status: 200, body: "not json" },
      "hang" as const,
      { status: 404 },
    ]) {
      answer = served;
      kinds.push((await allow.ask(question())).kind);
    }
    expect(kinds).toEqual([
      "unread",
      "unanswered",
      "unread",
      "unread",
      "unanswered",
      "older",
    ]);
    expect(lines[0]?.[0]).toBe(
      "Forward allow list refused this proxy's bearer",
    );
  });

  test("an authorizer that cannot be reached is unanswered", async () => {
    const { allow } = forwardAllowAt(`http://127.0.0.1:${REFUSING_PORT}`, {
      askTimeoutMs: 2_000,
    });
    const started = performance.now();
    expect((await allow.ask(question())).kind).toBe("unanswered");
    // A refusal is at once; an ask that used up its timeout was not refused
    // (a host that drops the connection attempt).
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  test("a question that failed before any answer is asked once more", async () => {
    let connections = 0;
    const raw = Bun.listen<undefined>({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          connections += 1;
          if (connections === 1) socket.end();
        },
        data(socket) {
          if (connections === 1) return;
          const body = JSON.stringify(ALLOW);
          socket.end(
            `HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`,
          );
        },
      },
    });
    servers.push(raw);
    const { allow } = forwardAllowAt(`http://127.0.0.1:${raw.port}`);
    expect((await allow.ask(question())).kind).toBe("allow");
    expect(connections).toBe(2);
  });
});

describe("judging an allowed address", () => {
  const grant = (over: Partial<ForwardGrant> = {}): ForwardGrant => ({
    network: "public",
    deny: ["db.internal", "10.9.9.9"],
    credentialHosts: [],
    recheck: false,
    ...over,
  });
  const resolveFrom =
    (table: Record<string, string[]>): EgressResolver =>
    async (host) => {
      const found = table[host];
      if (found === undefined) throw new Error("NXDOMAIN");
      return found;
    };

  async function judged(
    asked: Partial<ForwardQuestion>,
    given: Partial<ForwardGrant>,
    table: Record<string, string[]> = {},
  ) {
    const { allow, lines } = forwardAllowAt("http://authorizer.internal:1", {
      resolve: resolveFrom({ "authorizer.internal": ["10.1.1.1"], ...table }),
    });
    const judge = await allow.judge(question(asked), grant(given));
    if (judge === null) throw new Error("no judge");
    return { judge, lines };
  }

  test("public web read dials no cloud-internal address; a named allow does", async () => {
    const asked = { host: "names.example", port: 443 };
    for (const address of ["161.26.0.10", "::ffff:166.8.1.1", "199.36.153.8"]) {
      const webRead = await judged(asked, { webRead: true });
      expect(webRead.judge(address)).toBe(
        `${address} answers only inside a cloud`,
      );
      const named = await judged(asked, {});
      expect(named.judge(address)).toBeNull();
    }
    expect(
      (await judged(asked, { webRead: true })).judge("8.8.8.8"),
    ).toBeNull();
    expect(forwardAnswerOf({ ...ALLOW, web_read: true }, denyOf)).toMatchObject(
      {
        grant: { webRead: true },
      },
    );
    expect(forwardAnswerOf({ ...ALLOW, web_read: "yes" }, denyOf)).toBeNull();
  });

  test("a credential route host's address, asked as a literal at its port, is refused", async () => {
    const { judge } = await judged(
      { host: "10.0.5.20", port: 8443 },
      { network: "private", credentialHosts: ["llm.corp"] },
      { "llm.corp": ["10.0.5.20"] },
    );
    expect(judge("10.0.5.20")).toBe(
      "10.0.5.20 is a credential route's address",
    );
  });

  test("the same address with no credential host at that port is allowed", async () => {
    // The API sends the credential hosts at the asked port alone.
    const { judge } = await judged(
      { host: "10.0.5.20", port: 9000 },
      { network: "private", credentialHosts: [] },
    );
    expect(judge("10.0.5.20")).toBeNull();
  });

  test("another name on the same private address is refused", async () => {
    const { judge } = await judged(
      { host: "alias.corp", port: 8443 },
      { network: "private", credentialHosts: ["llm.corp"] },
      { "llm.corp": ["10.0.5.20"] },
    );
    expect(judge("10.0.5.20")).toBe(
      "10.0.5.20 is a credential route's address",
    );
  });

  test("another name on the same public address is left to the TLS gate", async () => {
    const { judge } = await judged(
      { host: "cdn-alias.example" },
      { credentialHosts: ["registry.example"] },
      { "registry.example": ["93.184.216.34"] },
    );
    expect(judge("93.184.216.34")).toBeNull();
  });

  test("IPv4 inside IPv6, and NAT64, are the same address", async () => {
    const { judge } = await judged(
      { host: "::ffff:10.0.5.20", port: 8443 },
      { network: "private", credentialHosts: ["10.0.5.20"] },
    );
    expect(judge("::ffff:10.0.5.20")).not.toBeNull();
    const nat64 = await judged(
      { host: "64:ff9b::a00:514", port: 8443 },
      { credentialHosts: ["10.0.5.20"] },
    );
    expect(nat64.judge("64:ff9b::a00:514")).toBe(
      "64:ff9b::a00:514 is a credential route's address",
    );
  });

  test("a credential host answering in NAT64 form holds off the IPv4 address it carries", async () => {
    const { judge } = await judged(
      { host: "alias.corp", port: 8443 },
      { network: "private", credentialHosts: ["llm.corp"] },
      { "llm.corp": ["64:ff9b::a00:514"] },
    );
    expect(judge("10.0.5.20")).toBe(
      "10.0.5.20 is a credential route's address",
    );
    expect(judge("10.0.5.21")).toBeNull();
    const literal = await judged(
      { host: "10.0.5.20", port: 8443 },
      { network: "private", credentialHosts: ["64:ff9b::a00:514"] },
    );
    expect(literal.judge("10.0.5.20")).toBe(
      "10.0.5.20 is a credential route's address",
    );
  });

  test("one credential address among several answers is refused", async () => {
    const { judge } = await judged(
      { host: "alias.corp", port: 8443 },
      { network: "private", credentialHosts: ["llm.corp"] },
      { "llm.corp": ["10.0.5.21", "10.0.5.20"] },
    );
    expect(judge("10.0.5.30")).toBeNull();
    expect(judge("10.0.5.20")).not.toBeNull();
  });

  test("a credential host that does not resolve drops out, with a line", async () => {
    const { judge, lines } = await judged(
      { host: "alias.corp", port: 8443 },
      { network: "private", credentialHosts: ["gone.corp"] },
    );
    expect(judge("10.0.5.20")).toBeNull();
    expect(lines.map(([message]) => message)).toEqual([
      "A credential route host did not resolve",
    ]);
  });

  test("the credential host itself is refused by name", async () => {
    const { judge } = await judged(
      { host: "llm.corp", port: 8443 },
      { network: "private", credentialHosts: ["llm.corp"] },
      { "llm.corp": ["10.0.5.20"] },
    );
    expect(judge("10.0.5.20")).toBe("llm.corp is a credential route's host");
  });

  test("a public row is held off the installation's own hosts", async () => {
    const { judge } = await judged({}, {});
    expect(judge("10.9.9.9")).toBe("10.9.9.9 is the installation's own");
    const named = await judged({ host: "db.internal" }, {});
    expect(named.judge("93.184.216.34")).toBe(
      "db.internal is the installation's own",
    );
  });

  test("a private row is held to private addresses as written", async () => {
    const { judge } = await judged(
      { host: "nas.corp" },
      { network: "private" },
    );
    expect(judge("10.0.0.7")).toBeNull();
    expect(judge("127.0.0.1")).toBe("127.0.0.1 is loopback, not private");
    expect(judge("10.9.9.9")).toBe("10.9.9.9 is the installation's own");
    expect(judge("::ffff:10.0.0.7")).toBe(
      "::ffff:10.0.0.7 carries an IPv4 address, and is not private as written",
    );
  });

  test("the authorizer's own address is the installation's", async () => {
    const { judge } = await judged(
      { host: "nas.corp" },
      { network: "private" },
    );
    expect(judge("10.1.1.1")).toBe("10.1.1.1 is the installation's own");
    const publicRow = await judged({}, {});
    expect(publicRow.judge("10.1.1.1")).toBe(
      "10.1.1.1 is the installation's own",
    );
  });

  test("a private row is not judged while the authorizer's addresses are unknown", async () => {
    const { allow } = forwardAllowAt("http://authorizer.internal:1", {
      resolve: async () => {
        throw new Error("SERVFAIL");
      },
      // Past what it can hold: the memory then has a hole.
      rules: {
        ...rules,
        addressMemory: () => () => null,
      },
    });
    expect(
      await allow.judge(question(), {
        network: "private",
        deny: ["db.internal"],
        credentialHosts: [],
        recheck: true,
      }),
    ).toBeNull();
  });
});

describe("asking again about an open connection", () => {
  test("a removed row ends every connection of the key after one ask", async () => {
    let answer: Served = { status: 200, body: ALLOW };
    const authorizer = fakeAuthorizer(() => answer);
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url, {
      recheckIntervalMs: 20,
    });
    const asked = question();
    const grant = forwardAnswerOf(ALLOW, denyOf);
    if (grant?.kind !== "allow") throw new Error("no grant");
    const ended: string[] = [];
    allow.watch(asked, grant.grant, "93.184.216.34", (r) => ended.push(r));
    allow.watch(asked, grant.grant, "93.184.216.35", (r) => ended.push(r));
    await Bun.sleep(70);
    expect(ended).toEqual([]);
    const before = authorizer.asked.length;
    expect(before).toBeGreaterThan(0);
    answer = { status: 200, body: { decision: "deny", reason: "not_listed" } };
    const until = Date.now() + 2_000;
    while (ended.length < 2 && Date.now() < until) await Bun.sleep(5);
    expect(ended).toEqual(["its row is gone", "its row is gone"]);
    const after = authorizer.asked.length;
    await Bun.sleep(60);
    expect(authorizer.asked.length).toBe(after);
    allow.stop();
  });

  test("asking again that fails ends every connection of the key, and no other key's", async () => {
    const authorizer = fakeAuthorizer(() => ({ status: 200, body: ALLOW }));
    servers.push(authorizer.server);
    const { lines, logger } = recordingLogger();
    const asked = question();
    let failing = true;
    const { allow } = forwardAllowAt(authorizer.url, {
      recheckIntervalMs: 20,
      logger: {
        ...logger,
        info(message, fields) {
          if (failing && fields?.host === "api.example.com") {
            throw new TypeError(`could not write ${asked.token}`);
          }
          logger.info(message, fields);
        },
      },
    });
    const grant = forwardAnswerOf(ALLOW, denyOf);
    if (grant?.kind !== "allow") throw new Error("no grant");
    const ended: string[] = [];
    const others: string[] = [];
    allow.watch(asked, grant.grant, "93.184.216.34", () => {
      ended.push("first");
      throw new TypeError(`could not end ${asked.token}`);
    });
    allow.watch(asked, grant.grant, "93.184.216.35", (r) => ended.push(r));
    allow.watch(
      { ...asked, host: "other.example.com" },
      grant.grant,
      "93.184.216.36",
      (r) => others.push(r),
    );
    const until = Date.now() + 2_000;
    while (ended.length < 2 && Date.now() < until) await Bun.sleep(5);
    expect(ended).toEqual(["first", "it could not be judged again"]);
    failing = false;
    const before = authorizer.asked.length;
    while (authorizer.asked.length < before + 2 && Date.now() < until) {
      await Bun.sleep(5);
    }
    expect(authorizer.asked.length).toBeGreaterThanOrEqual(before + 2);
    expect(others).toEqual([]);
    const failed = lines.filter(([message]) =>
      message.startsWith("Work in the proxy failed"),
    );
    expect(failed.map(([, fields]) => fields.work).sort()).toEqual([
      "recheck",
      "recheck end",
    ]);
    expect(JSON.stringify(lines)).not.toContain(asked.token);
    allow.stop();
  });

  test("connections from two addresses are asked about each with its own", async () => {
    const authorizer = fakeAuthorizer(() => ({ status: 200, body: ALLOW }));
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url, {
      recheckIntervalMs: 20,
    });
    const asked = question();
    const grant = forwardAnswerOf(ALLOW, denyOf);
    if (grant?.kind !== "allow") throw new Error("no grant");
    allow.watch(asked, grant.grant, "93.184.216.34", () => {});
    allow.watch(
      { ...asked, client: "172.30.9.9" },
      grant.grant,
      "93.184.216.34",
      () => {},
    );
    const until = Date.now() + 2_000;
    const clients = () =>
      new Set(authorizer.asked.map((one) => (one as ForwardQuestion).client));
    while (clients().size < 2 && Date.now() < until) await Bun.sleep(5);
    expect([...clients()].sort()).toEqual(["172.30.4.7", "172.30.9.9"]);
    allow.stop();
  });

  test("no answer is borne for the grace and no longer", async () => {
    const authorizer = fakeAuthorizer(() => ({ status: 503 }));
    servers.push(authorizer.server);
    let clock = 0;
    const { allow } = forwardAllowAt(authorizer.url, {
      recheckIntervalMs: 10,
      recheckGraceMs: 90_000,
      now: () => clock,
    });
    const grant = forwardAnswerOf(ALLOW, denyOf);
    if (grant?.kind !== "allow") throw new Error("no grant");
    const ended: string[] = [];
    allow.watch(question(), grant.grant, "93.184.216.34", (r) => ended.push(r));
    clock = 89_999;
    await Bun.sleep(60);
    expect(ended).toEqual([]);
    clock = 90_000;
    const until = Date.now() + 2_000;
    while (ended.length === 0 && Date.now() < until) await Bun.sleep(5);
    expect(ended).toEqual(["no answer from the authorizer within the grace"]);
    allow.stop();
  });

  test("a row whose network changed, or whose address became the installation's, ends", async () => {
    let answer: Served = { status: 200, body: ALLOW };
    const authorizer = fakeAuthorizer(() => answer);
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url, {
      recheckIntervalMs: 10,
    });
    const grant = forwardAnswerOf(ALLOW, denyOf);
    if (grant?.kind !== "allow") throw new Error("no grant");
    const ended: string[] = [];
    const asked = question();
    allow.watch(asked, grant.grant, "93.184.216.34", (r) => ended.push(r));
    allow.watch({ ...asked, port: 8443 }, grant.grant, "93.184.216.34", (r) =>
      ended.push(r),
    );
    answer = {
      status: 200,
      body: { ...ALLOW, deny: ["db.internal", "93.184.216.34"] },
    };
    let until = Date.now() + 2_000;
    while (ended.length < 2 && Date.now() < until) await Bun.sleep(5);
    expect(ended).toEqual([
      "93.184.216.34 is the installation's own",
      "93.184.216.34 is the installation's own",
    ]);
    ended.length = 0;
    answer = { status: 200, body: { ...ALLOW, network: "private" } };
    allow.watch(asked, grant.grant, "93.184.216.34", (r) => ended.push(r));
    until = Date.now() + 2_000;
    while (ended.length === 0 && Date.now() < until) await Bun.sleep(5);
    expect(ended).toEqual(["its row's network changed"]);
    allow.stop();
  });

  test("a connection no longer watched is not asked about", async () => {
    const authorizer = fakeAuthorizer(() => ({ status: 200, body: ALLOW }));
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url, {
      recheckIntervalMs: 10,
    });
    const grant = forwardAnswerOf(ALLOW, denyOf);
    if (grant?.kind !== "allow") throw new Error("no grant");
    const stop = allow.watch(
      question(),
      grant.grant,
      "93.184.216.34",
      () => {},
    );
    stop();
    await Bun.sleep(50);
    expect(authorizer.asked).toEqual([]);
  });

  test("an exchange that is over leaves unasked and is never ended", async () => {
    let answer: Served = { status: 200, body: ALLOW };
    const authorizer = fakeAuthorizer(() => answer);
    servers.push(authorizer.server);
    const { allow } = forwardAllowAt(authorizer.url, {
      recheckIntervalMs: 10,
    });
    const grant = forwardAnswerOf(ALLOW, denyOf);
    if (grant?.kind !== "allow") throw new Error("no grant");
    const ended: string[] = [];
    allow.watch(
      { ...question(), port: 8443 },
      grant.grant,
      "93.184.216.34",
      (r) => ended.push(`gone ${r}`),
      () => false,
    );
    await Bun.sleep(50);
    expect(authorizer.asked).toEqual([]);
    let over = false;
    const asked = question();
    allow.watch(
      asked,
      grant.grant,
      "93.184.216.34",
      (r) => ended.push(`over ${r}`),
      () => !over,
    );
    allow.watch(asked, grant.grant, "93.184.216.35", (r) =>
      ended.push(`open ${r}`),
    );
    over = true;
    answer = { status: 200, body: { decision: "deny", reason: "not_listed" } };
    const until = Date.now() + 2_000;
    while (ended.length === 0 && Date.now() < until) await Bun.sleep(5);
    await Bun.sleep(30);
    expect(ended).toEqual(["open its row is gone"]);
    allow.stop();
  });
});
