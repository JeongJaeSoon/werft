import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { startCredentialProxy } from "./credential.ts";
import {
  EGRESS_FEATURES,
  grantedFor,
  ledgered,
  parseGrant,
} from "./credential-grant.ts";
import { createProxyLogger } from "./logger.ts";
import type { EgressPolicy } from "./policy.ts";

// A grant that names who is charged by a ref the proxy hands back as given,
// with what the proxy does for it said by the grant's marks, one test each.
// The same routes under an older API's id fields are in credential.test.ts.

const AUTHORIZER_SECRET = randomBytes(24).toString("hex");
const workerSecret = () => `wst_${randomBytes(18).toString("hex")}`;
const REF = "ref-of-one-attempt";
const servers: Array<{ stop(force?: boolean): void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

/** The upstream: `answer` for each request; its paths with their queries. */
function upstream(answer: () => Response) {
  const seen: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      await request.text();
      const url = new URL(request.url);
      seen.push(`${url.pathname}${url.search}`);
      return answer();
    },
  });
  servers.push(server);
  return { port: server.port ?? 0, seen };
}

const answered = () =>
  Response.json({
    id: "msg_1",
    model: "m-call",
    usage: { input_tokens: 9, output_tokens: 3 },
  });

type Report = {
  path: string;
  status: string | null;
  errorType: string | null;
  body: Record<string, unknown>;
};

/** The authorizer: `grant` for every ask; the reports and ledger requests. */
function authorizer(
  grant: (port: number) => Record<string, unknown> | Response,
) {
  const features: Array<string | null> = [];
  const reports: Report[] = [];
  let upstreamPort = 0;
  let away = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      const body = (await request.json()) as Record<string, unknown>;
      if (path === "/usage" || path === "/exchanges") {
        reports.push({
          path,
          status: request.headers.get("x-werft-provider-status"),
          errorType: request.headers.get("x-werft-provider-error-type"),
          body,
        });
        if (path === "/usage" && away > 0) {
          away -= 1;
          return new Response("away", { status: 503 });
        }
        return path === "/usage"
          ? Response.json({})
          : Response.json({ state: "open" }, { status: 201 });
      }
      features.push(request.headers.get("x-werft-egress-features"));
      const answer = grant(upstreamPort);
      return answer instanceof Response ? answer : Response.json(answer);
    },
  });
  servers.push(server);
  return {
    url: `http://127.0.0.1:${server.port}`,
    features,
    reports,
    towards: (port: number) => {
      upstreamPort = port;
    },
    /** The next `times` usage reports are answered 503. */
    away: (times: number) => {
      away = times;
    },
  };
}

const upstreamOf = (port: number) => ({
  url: `http://upstream.test:${port}`,
  headers: [["x-api-key", "provider-key"]],
});
const ONE_REQUEST = {
  path: "/v1/messages",
  model: "m-call",
  max_tokens: 64,
  max_request_bytes: 100_000,
};

function proxy(
  auth: ReturnType<typeof authorizer>,
  up: ReturnType<typeof upstream>,
  lines: string[] = [],
) {
  auth.towards(up.port);
  const policy: EgressPolicy = {
    allow: [],
    allowPrivate: [{ host: "upstream.test", port: up.port }],
  };
  const server = startCredentialProxy({
    authorizer: { url: auth.url, token: AUTHORIZER_SECRET },
    hostname: "127.0.0.1",
    logger: createProxyLogger("info", (line) => lines.push(line)),
    policy,
    port: 0,
    usageReportBackoffMs: [1],
    resolve: async (host) => (host === "upstream.test" ? ["127.0.0.1"] : []),
  });
  servers.push(server);
  return server;
}

const BODY = '{"model":"m-call","max_tokens":64,"messages":[]}';
const post = (port: number, path: string) =>
  fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "x-api-key": workerSecret() },
    body: BODY,
  });
const decide = (port: number) =>
  fetch(`http://127.0.0.1:${port}/decisions/v1/decisions`, {
    method: "POST",
    headers: { authorization: `Bearer ${workerSecret()}` },
    body: '{"model":"m-call"}',
  });

async function until(done: () => boolean, ms = 5_000): Promise<void> {
  const by = performance.now() + ms;
  while (!done()) {
    if (performance.now() > by) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

const said = (reports: Report[]) =>
  reports.map(({ path, body }) =>
    path === "/usage" ? "usage" : String(body.op),
  );

describe("the log lines of a model call", () => {
  test.each([
    [200, answered],
    [429, () => Response.json({ type: "error" }, { status: 429 })],
    [500, () => Response.json({ type: "error" }, { status: 500 })],
  ] as const)(
    "one the provider answered %i has its number in each, the ledger's",
    async (status, answer) => {
      const lines: string[] = [];
      const session = crypto.randomUUID();
      const auth = authorizer((port) => ({
        billing_ref: REF,
        log_fields: { session_id: session },
        ledger: true,
        upstream: upstreamOf(port),
      }));
      const server = proxy(auth, upstream(answer), lines);

      const response = await post(server.port ?? 0, "/provider/v1/messages");
      await response.text();
      expect(response.status).toBe(status);
      await until(() => auth.reports.length >= 2);

      const opened = auth.reports.find(({ body }) => body.op === "open");
      const written = lines
        .map((line) => JSON.parse(line))
        .filter(({ session_id }) => session_id === session);
      expect(written.map(({ message }) => message)).toContain(
        "Credential route",
      );
      for (const { fields } of written) {
        expect(fields.exchange_id).toBe(opened?.body.exchange_id);
        expect(fields.exchange_id).toEqual(expect.any(String));
      }
    },
  );
});

describe("parseGrant, of a grant with a billing ref", () => {
  const upstreamTo = { url: "https://api.test", headers: [] };

  test("keeps the ref to hand back, its log fields and its marks", () => {
    expect(
      parseGrant({
        billing_ref: REF,
        log_fields: { session_id: "s", attempt_id: "a" },
        ledger: true,
        upstream: upstreamTo,
      }),
    ).toEqual({
      charged: { billing_ref: REF },
      logFields: { session_id: "s", attempt_id: "a" },
      ledger: true,
      reservedCall: false,
      purpose: null,
      upstream: new URL("https://api.test"),
      headers: [],
      target: null,
      builtin: false,
    });
    expect(
      parseGrant({
        billing_ref: REF,
        reserved_call: true,
        purpose: "provider",
        request_limits: ONE_REQUEST,
        upstream: upstreamTo,
      }),
    ).toMatchObject({
      charged: { billing_ref: REF },
      logFields: {},
      ledger: false,
      reservedCall: true,
      purpose: "provider",
    });
  });

  test("refuses a ref, a mark or a log field it cannot read, and a ref beside id fields", () => {
    const good = { billing_ref: REF, upstream: upstreamTo };
    expect(parseGrant(good)).not.toBeNull();
    for (const bad of [
      { ...good, billing_ref: "" },
      { ...good, billing_ref: 7 },
      { ...good, billing_ref: "two words" },
      { ...good, billing_ref: "r".repeat(1025) },
      { ...good, session_id: "s", attempt_id: "a" },
      { ...good, judgment_id: "j" },
      { ...good, conversation_call_id: "c" },
      { ...good, ledger: false },
      { ...good, ledger: "true" },
      { ...good, reserved_call: "true" },
      // A reserved call is held to its one request's size.
      { ...good, reserved_call: true },
      { ...good, purpose: 7 },
      { ...good, log_fields: ["session_id"] },
      { ...good, log_fields: { session_id: 7 } },
      { ...good, log_fields: { "Session-Id": "s" } },
      { ...good, log_fields: { session_id: "s".repeat(513) } },
      {
        ...good,
        log_fields: Object.fromEntries(
          Array.from({ length: 9 }, (_, index) => [`field_${index}`, "v"]),
        ),
      },
    ]) {
      expect(parseGrant(bad)).toBeNull();
    }
  });
});

describe("grantedFor and ledgered", () => {
  const grant = (marks: Record<string, unknown>) => {
    const parsed = parseGrant({
      billing_ref: REF,
      request_limits: ONE_REQUEST,
      upstream: { url: "https://api.test", headers: [] },
      ...marks,
    });
    if (parsed === null) throw new Error("grant not read");
    return parsed;
  };

  test("a grant for one route is for that route alone, and one for none is for any but the judgment route", () => {
    const routes = ["provider", "repository", "packages", "mcp", "judgment"];
    const forRoutes = (marks: Record<string, unknown>) =>
      routes.filter((purpose) => grantedFor(grant(marks), purpose));
    expect(forRoutes({})).toEqual([
      "provider",
      "repository",
      "packages",
      "mcp",
    ]);
    expect(forRoutes({ purpose: "judgment" })).toEqual(["judgment"]);
    expect(forRoutes({ purpose: "provider" })).toEqual(["provider"]);
    expect(forRoutes({ purpose: "some-later-route" })).toEqual([]);
  });

  test("only a grant marked for the ledger opens a call, and only a judgment's or a Messages call", () => {
    const routes = [
      { purpose: "provider", path: "/v1/messages" },
      { purpose: "provider", path: "/v1/messages/count_tokens" },
      { purpose: "judgment", path: "/v1/decisions" },
      { purpose: "repository", path: "/info/refs" },
    ];
    const opened = (marks: Record<string, unknown>) =>
      routes
        .filter((route) => ledgered(grant(marks), route))
        .map((route) => route.path);
    expect(opened({ ledger: true })).toEqual(["/v1/messages", "/v1/decisions"]);
    expect(opened({})).toEqual([]);
    expect(opened({ reserved_call: true })).toEqual([]);
  });
});

describe("a proxy granted by a billing ref", () => {
  test("says billing-ref on every ask", async () => {
    expect(EGRESS_FEATURES.split(",")).toContain("billing-ref");
    const up = upstream(answered);
    const auth = authorizer((port) => ({
      billing_ref: REF,
      upstream: upstreamOf(port),
    }));
    const server = proxy(auth, up);
    const response = await post(server.port, "/provider/v1/messages");
    expect(response.status).toBe(200);
    await response.text();
    expect(auth.features.map((sent) => sent?.split(",").at(-1))).toEqual([
      "billing-ref",
    ]);
  });

  test("ledger: the call is opened and its usage reported under the ref as given, and no id field goes with it", async () => {
    const up = upstream(answered);
    const auth = authorizer((port) => ({
      billing_ref: REF,
      log_fields: { session_id: "sess-ref", attempt_id: "att-ref" },
      ledger: true,
      upstream: upstreamOf(port),
    }));
    const server = proxy(auth, up);
    const response = await post(server.port, "/provider/v1/messages");
    expect(response.status).toBe(200);
    await response.text();
    await until(() => auth.reports.length === 2);
    expect(said(auth.reports)).toEqual(["open", "usage"]);
    const [open, usage] = auth.reports;
    expect(Object.keys(open?.body ?? {}).sort()).toEqual([
      "billing_ref",
      "exchange_id",
      "op",
      "reserve",
    ]);
    expect(Object.keys(usage?.body ?? {}).sort()).toEqual([
      "billing_ref",
      "exchange_id",
      "usage",
    ]);
    expect(open?.body.billing_ref).toBe("ref-of-one-attempt");
    expect(usage?.body.billing_ref).toBe("ref-of-one-attempt");
    expect(usage?.body.exchange_id).toBe(open?.body.exchange_id as string);
    expect(usage?.body.usage).toMatchObject({
      model: "m-call",
      input_tokens: 9,
      output_tokens: 3,
    });
  });

  test("ledger: a call the provider answers with an error is released under the same ref, and not reported", async () => {
    const up = upstream(() => Response.json({}, { status: 500 }));
    const auth = authorizer((port) => ({
      billing_ref: REF,
      ledger: true,
      upstream: upstreamOf(port),
    }));
    const server = proxy(auth, up);
    const response = await post(server.port, "/provider/v1/messages");
    expect(response.status).toBe(500);
    await response.text();
    await until(() => auth.reports.length === 2);
    await Bun.sleep(30);
    expect(said(auth.reports)).toEqual(["open", "release"]);
    expect(auth.reports[1]?.body).toMatchObject({
      billing_ref: "ref-of-one-attempt",
      exchange_id: auth.reports[0]?.body.exchange_id,
    });
  });

  test("ledger: a judgment's call its provider answers 403 is released with the error type the body names", async () => {
    const up = upstream(() =>
      Response.json({ error: { type: "permission_error" } }, { status: 403 }),
    );
    const auth = authorizer((port) => ({
      billing_ref: REF,
      ledger: true,
      purpose: "judgment",
      upstream: upstreamOf(port),
    }));
    const server = proxy(auth, up);
    expect((await decide(server.port)).status).toBe(403);
    await until(() => auth.reports.length === 2);
    expect(auth.reports[1]).toMatchObject({
      status: "403",
      errorType: "permission_error",
      body: { op: "release" },
    });
  });

  test("ledger: count_tokens is not opened", async () => {
    const up = upstream(() => Response.json({ input_tokens: 5 }));
    const auth = authorizer((port) => ({
      billing_ref: REF,
      ledger: true,
      upstream: upstreamOf(port),
    }));
    const server = proxy(auth, up);
    const response = await post(
      server.port,
      "/provider/v1/messages/count_tokens",
    );
    expect(response.status).toBe(200);
    await response.text();
    await Bun.sleep(30);
    expect(said(auth.reports).filter((op) => op !== "usage")).toEqual([]);
  });

  test("no ledger mark: the call goes unopened, and its usage is still reported under the ref", async () => {
    const up = upstream(answered);
    const auth = authorizer((port) => ({
      billing_ref: REF,
      upstream: upstreamOf(port),
    }));
    const server = proxy(auth, up);
    const response = await post(server.port, "/provider/v1/messages");
    expect(response.status).toBe(200);
    await response.text();
    await until(() => auth.reports.length === 1);
    await Bun.sleep(30);
    expect(said(auth.reports)).toEqual(["usage"]);
    expect(auth.reports[0]?.body.billing_ref).toBe("ref-of-one-attempt");
  });

  test("reserved_call: an error answer is reported under the ref, with the provider's status, before the caller hears", async () => {
    const up = upstream(() => Response.json({}, { status: 500 }));
    const auth = authorizer((port) => ({
      billing_ref: REF,
      reserved_call: true,
      purpose: "provider",
      request_limits: ONE_REQUEST,
      upstream: upstreamOf(port),
    }));
    const server = proxy(auth, up);
    const response = await post(server.port, "/provider/v1/messages");
    // Reported by the time the answer's status is in the caller's hands.
    expect(said(auth.reports)).toEqual(["usage"]);
    expect(response.status).toBe(500);
    await response.text();
    expect(auth.reports[0]).toMatchObject({
      path: "/usage",
      status: "500",
      body: { billing_ref: "ref-of-one-attempt" },
    });
  });

  test("reserved_call: the engine's ?beta=true is within its one request, and without the mark it is not", async () => {
    const statuses: number[] = [];
    const sent: string[][] = [];
    for (const marks of [
      { reserved_call: true, purpose: "provider" },
      { ledger: true },
    ]) {
      const up = upstream(answered);
      const auth = authorizer((port) => ({
        billing_ref: REF,
        ...marks,
        request_limits: ONE_REQUEST,
        upstream: upstreamOf(port),
      }));
      const server = proxy(auth, up);
      const response = await post(
        server.port,
        "/provider/v1/messages?beta=true",
      );
      statuses.push(response.status);
      await response.text();
      sent.push(up.seen);
    }
    expect(statuses).toEqual([200, 403]);
    expect(sent).toEqual([["/v1/messages?beta=true"], []]);
  });

  const reserved = (port: number) => ({
    billing_ref: REF,
    reserved_call: true,
    purpose: "provider",
    request_limits: ONE_REQUEST,
    upstream: upstreamOf(port),
  });
  /** One usage report saying nothing went, with nothing charged. */
  const UNSENT = {
    path: "/usage",
    status: "unsent",
    body: {
      billing_ref: REF,
      usage: { input_tokens: 0, output_tokens: 0, estimated: false },
    },
  };

  test("reserved_call: a connection the upstream refuses is reported once as unsent, before the caller hears", async () => {
    const up = upstream(answered);
    const auth = authorizer(reserved);
    const server = proxy(auth, up);
    servers[0]?.stop(true);
    const response = await post(server.port, "/provider/v1/messages");
    expect(response.status).toBe(502);
    expect(said(auth.reports)).toEqual(["usage"]);
    expect(auth.reports[0]).toMatchObject(UNSENT);
    expect(auth.reports[0]?.body.usage).toMatchObject({ model: "m-call" });
    await response.text();
  });

  test("reserved_call: a request past its limits, one on another route and an upstream that resolves to nothing are each reported once as unsent", async () => {
    const outcomes: unknown[] = [];
    for (const [marks, ask] of [
      [
        { request_limits: { ...ONE_REQUEST, model: "another" } },
        (port: number) => post(port, "/provider/v1/messages"),
      ],
      [{}, decide],
      [
        { upstream: { url: "http://nowhere.test", headers: [] } },
        (port: number) => post(port, "/provider/v1/messages"),
      ],
    ] as const) {
      const up = upstream(answered);
      const auth = authorizer((port) => ({ ...reserved(port), ...marks }));
      const server = proxy(auth, up);
      const response = await ask(server.port);
      await response.text();
      expect(auth.reports).toHaveLength(1);
      expect(auth.reports[0]).toMatchObject(UNSENT);
      outcomes.push([response.status, up.seen]);
    }
    expect(outcomes).toEqual([
      [403, []],
      [503, []],
      [403, []],
    ]);
  });

  test("reserved_call: a request the upstream took and did not answer is not reported", async () => {
    let took = 0;
    const raw = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        data(socket) {
          took += 1;
          socket.end();
        },
      },
    });
    const auth = authorizer(reserved);
    const server = proxy(auth, { port: raw.port, seen: [] });
    const response = await post(server.port, "/provider/v1/messages");
    await response.text();
    await Bun.sleep(30);
    raw.stop(true);
    expect(took).toBeGreaterThan(0);
    expect(response.status).toBe(502);
    expect(said(auth.reports)).toEqual([]);
  });

  test("reserved_call: an answer is reported once, with what it used", async () => {
    const up = upstream(answered);
    const auth = authorizer(reserved);
    const server = proxy(auth, up);
    const response = await post(server.port, "/provider/v1/messages");
    await response.text();
    await until(() => auth.reports.length === 1);
    await Bun.sleep(30);
    expect(said(auth.reports)).toEqual(["usage"]);
    expect(auth.reports[0]).toMatchObject({
      status: null,
      body: { usage: { input_tokens: 9, output_tokens: 3 } },
    });
  });

  test("reserved_call: an unsent report the API could not take is sent again, as the same exchange", async () => {
    const up = upstream(answered);
    const auth = authorizer(reserved);
    auth.away(1);
    const server = proxy(auth, up);
    servers[0]?.stop(true);
    await (await post(server.port, "/provider/v1/messages")).text();
    expect(auth.reports.map((report) => report.status)).toEqual([
      "unsent",
      "unsent",
    ]);
    expect(auth.reports[1]?.body.exchange_id).toBe(
      auth.reports[0]?.body.exchange_id as string,
    );
  });

  // A busy answer is caught and the call asked again as a new exchange, which
  // the API gives a call of its own.
  for (const [name, second, statuses] of [
    ["its connection is refused", "refused", ["429", "unsent"]],
    ["its name resolves to nothing", "nowhere", ["429", "unsent"]],
    ["the ask is refused", "no", ["429"]],
  ] as const) {
    test(`reserved_call: asked again after busy and then ${name}, each call that was made is reported once`, async () => {
      const up = upstream(() =>
        Response.json(
          { error: { type: "rate_limit_error" } },
          { status: 429, headers: { "retry-after": "0" } },
        ),
      );
      let asked = 0;
      const auth = authorizer((port) => {
        asked += 1;
        const grant = {
          ...reserved(port),
          billing_ref: `call-${asked}`,
          provider_line: "second",
        };
        if (asked === 1) return grant;
        if (second === "no") return new Response("no", { status: 403 });
        if (second === "refused") servers[0]?.stop(true);
        return second === "nowhere"
          ? { ...grant, upstream: { url: "http://nowhere.test", headers: [] } }
          : grant;
      });
      const server = proxy(auth, up);
      await (await post(server.port, "/provider/v1/messages")).text();
      expect(up.seen).toHaveLength(1);
      expect(
        auth.reports.map(({ status, body }) => [body.billing_ref, status]),
      ).toEqual(statuses.map((status, index) => [`call-${index + 1}`, status]));
      const exchanges = auth.reports.map((report) => report.body.exchange_id);
      expect(new Set(exchanges).size).toBe(statuses.length);
    });
  }

  test("ledger: a session's call that could not connect is released, with no usage report", async () => {
    const up = upstream(answered);
    const auth = authorizer((port) => ({
      billing_ref: REF,
      ledger: true,
      upstream: upstreamOf(port),
    }));
    const server = proxy(auth, up);
    servers[0]?.stop(true);
    await (await post(server.port, "/provider/v1/messages")).text();
    await until(() => auth.reports.length === 2);
    await Bun.sleep(30);
    expect(said(auth.reports)).toEqual(["open", "release"]);
  });

  test("purpose: a grant for another route is refused 503 and reaches nothing, on the provider route and on the judgment route", async () => {
    const outcomes: Array<[number, string[], string[]]> = [];
    for (const [marks, ask] of [
      [{ purpose: "judgment" }, "provider"],
      [{ purpose: "provider" }, "judgment"],
      [{}, "judgment"],
      [{ purpose: "judgment", ledger: true }, "judgment"],
    ] as const) {
      const up = upstream(answered);
      const auth = authorizer((port) => ({
        billing_ref: REF,
        ...marks,
        upstream: upstreamOf(port),
      }));
      const server = proxy(auth, up);
      const response =
        ask === "provider"
          ? await post(server.port, "/provider/v1/messages")
          : await decide(server.port);
      await response.text();
      if (response.status === 200) await until(() => auth.reports.length === 2);
      outcomes.push([response.status, up.seen, said(auth.reports)]);
    }
    expect(outcomes).toEqual([
      [503, [], []],
      [503, [], []],
      [503, [], []],
      [200, ["/v1/decisions"], ["open", "usage"]],
    ]);
  });

  test("log_fields: its log lines say them as given, and never the ref", async () => {
    const lines: string[] = [];
    const up = upstream(answered);
    const auth = authorizer((port) => ({
      billing_ref: REF,
      log_fields: { session_id: "sess-log", attempt_id: "att-log" },
      ledger: true,
      upstream: upstreamOf(port),
    }));
    const server = proxy(auth, up, lines);
    const response = await post(server.port, "/provider/v1/messages");
    expect(response.status).toBe(200);
    await response.text();
    const routed = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((record) => record.message === "Credential route");
    expect(routed).toEqual([
      expect.objectContaining({
        session_id: "sess-log",
        attempt_id: "att-log",
      }),
    ]);
    expect(lines.join("\n")).not.toContain("ref-of-one-attempt");
  });
});
