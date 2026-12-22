import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { createLogger } from "@werft-ai/observability";
import {
  type EgressClientAddress,
  type EgressForwardOutcome,
  type EgressForwardService,
  egressClientAddressOf,
  hashToken,
} from "@werft-ai/platform";
import {
  expectRefusal,
  recordingLogger,
} from "../../testing/listener-refusal.ts";
import {
  createEgressForwardHandler,
  EGRESS_FORWARD_PATH,
  egressTokenRevokedLine,
} from "./egress-forward.ts";

const proxyBearer = `pb-${crypto.randomUUID()}`;
const URL_OF = `http://authorizer.internal${EGRESS_FORWARD_PATH}`;

function setup(
  answer: () => Promise<EgressForwardOutcome> = async () => ({
    kind: "answer",
    answer: {
      decision: "allow",
      network: "public",
      deny: ["api.internal"],
      credential_hosts: ["llm.example.com"],
    },
  }),
  deadlineMs?: number,
  start: EgressForwardService["start"] = async () => ({ bound: true }),
) {
  const started: Array<{ tokenHash: Uint8Array; client: string }> = [];
  const asked: Array<{
    tokenHash: Uint8Array;
    host: string;
    port: number;
    client: string;
    entryRules: boolean;
    apiConnections?: boolean;
  }> = [];
  const lines: string[] = [];
  const service: EgressForwardService = {
    answer: async (question) => {
      asked.push(question);
      return answer();
    },
    mark: async () => "token",
    markAt: async () => "address",
    start: async (question) => {
      started.push(question);
      return start(question);
    },
    who: async () => ({ identity: null }),
  };
  const handler = createEgressForwardHandler({
    service,
    logger: createLogger({
      sinks: [{ write: (record) => void lines.push(JSON.stringify(record)) }],
    }),
    token: proxyBearer,
    ...(deadlineMs === undefined ? {} : { deadlineMs }),
  });
  return { asked, handler, lines, started };
}

const attemptToken = `wed_${crypto.randomUUID()}`;
const question = {
  token: attemptToken,
  host: "api.example.com",
  port: 443,
  client: "172.18.0.5",
};

const post = (body: unknown, auth = `Bearer ${proxyBearer}`) =>
  new Request(URL_OF, {
    method: "POST",
    headers: { authorization: auth, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("refusals", () => {
  test("each refusal keeps its status, in the /v1 shape, and its log line names the same request id", async () => {
    const bearer = "forward-listener-bearer";
    const asked = {
      token: "egress-report",
      host: "api.example.com",
      port: 443,
      client: "172.18.0.5",
    };
    const bound = { token: "egress-report", client: "172.18.0.5", start: true };
    const ask = (
      init: { method?: string; bearer?: string; body?: unknown } = {},
      headers: Record<string, string> = {},
    ) =>
      new Request(URL_OF, {
        method: init.method ?? "POST",
        headers: {
          authorization: `Bearer ${init.bearer ?? bearer}`,
          "content-type": "application/json",
          ...headers,
        },
        ...((init.method ?? "POST") === "POST"
          ? {
              body:
                typeof init.body === "string"
                  ? init.body
                  : JSON.stringify(init.body ?? asked),
            }
          : {}),
      });
    const fails = async (): Promise<never> => {
      throw new Error("connection refused");
    };
    // Each status is the one this listener answered before the `/v1` shape.
    const cases: Array<
      [number, string, Request, Partial<EgressForwardService>?]
    > = [
      [405, "BAD_REQUEST", ask({ method: "GET" })],
      [401, "UNAUTHORIZED", ask({ bearer: "another" })],
      [413, "PAYLOAD_TOO_LARGE", ask({}, { "content-length": "4097" })],
      [413, "PAYLOAD_TOO_LARGE", ask({ body: "x".repeat(4097) })],
      [400, "BAD_REQUEST", ask({ body: "not json" })],
      [400, "BAD_REQUEST", ask({ body: { host: "api.example.com" } })],
      [503, "BACKEND_UNAVAILABLE", ask({ body: bound }), { start: fails }],
      [
        503,
        "BACKEND_UNAVAILABLE",
        ask({ body: { token: bound.token, client: bound.client, who: true } }),
        { who: fails },
      ],
      [503, "BACKEND_UNAVAILABLE", ask(), { answer: fails }],
      [
        503,
        "BACKEND_UNAVAILABLE",
        ask(),
        {
          answer: async () => ({
            kind: "unavailable",
            reasonCode: "installation_hosts_pending",
          }),
        },
      ],
    ];
    for (const [status, code, request, service] of cases) {
      const { logger, records } = recordingLogger();
      const handler = createEgressForwardHandler({
        service: {
          answer: async () => ({
            kind: "answer",
            answer: {
              decision: "allow",
              network: "public",
              deny: [],
              credential_hosts: [],
            },
          }),
          mark: async () => "token",
          markAt: async () => "address",
          start: async () => ({ bound: true }),
          who: async () => ({ identity: null }),
          ...service,
        },
        logger,
        token: bearer,
      });
      const response = await handler(request);
      if (status === 503) {
        expect([code, response.headers.get("retry-after")]).toEqual([
          code,
          "1",
        ]);
      }
      await expectRefusal(response, records, status, code);
    }
  });
});

describe("the proxy's question whose attempt a token is", () => {
  const bearer = randomBytes(24).toString("base64url");
  const reportToken = `wed_${randomBytes(32).toString("base64url")}`;
  const identity = {
    workspace_id: crypto.randomUUID(),
    session_id: crypto.randomUUID(),
    attempt_id: `att_${crypto.randomUUID()}`,
    turn_id: "3",
    agent_id: `agt_${crypto.randomUUID()}`,
  };
  function whoHandler(who: EgressForwardService["who"], deadlineMs?: number) {
    const asked: Array<{ tokenHash: Uint8Array; client: string }> = [];
    const { logger, records } = recordingLogger();
    const never = async (): Promise<never> => {
      throw new Error("not asked");
    };
    const handler = createEgressForwardHandler({
      service: {
        answer: never,
        mark: never,
        markAt: never,
        start: never,
        who: async (question) => {
          asked.push(question);
          return who(question);
        },
      },
      logger,
      token: bearer,
      ...(deadlineMs === undefined ? {} : { deadlineMs }),
    });
    const ask = () =>
      handler(
        post(
          { token: reportToken, client: "::ffff:172.18.0.5", who: true },
          `Bearer ${bearer}`,
        ),
      );
    return { ask, asked, records };
  }

  test("is answered by the token's hash and the peer, and writes no line of its own", async () => {
    const { ask, asked, records } = whoHandler(async () => ({ identity }));
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ identity });
    expect(asked).toEqual([
      { tokenHash: hashToken(reportToken), client: "172.18.0.5" },
    ]);
    expect(records).toEqual([]);
  });

  test("a token that names no one is answered null", async () => {
    const { ask } = whoHandler(async () => ({ identity: null }));
    const response = await ask();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ identity: null });
  });

  test("one not answered in time is a 503, and its line holds no token", async () => {
    const { ask, records } = whoHandler(() => new Promise(() => {}), 5);
    const response = await ask();
    expect(response.status).toBe(503);
    await response.body?.cancel();
    expect(records.map((record) => record.message)).toContain(
      "Egress identity question not answered",
    );
    expect(JSON.stringify(records)).not.toContain(reportToken);
  });
});

describe("the proxy's question about a destination off its lists", () => {
  test("an allowed one is answered as the service judged it, by the token's hash", async () => {
    const { asked, handler, lines } = setup();
    const response = await handler(post(question));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      decision: "allow",
      network: "public",
      deny: ["api.internal"],
      credential_hosts: ["llm.example.com"],
    });
    expect(asked).toEqual([
      {
        tokenHash: hashToken(attemptToken),
        host: "api.example.com",
        port: 443,
        client: "172.18.0.5",
        entryRules: false,
        apiConnections: false,
      },
    ]);
    expect(lines.join("\n")).not.toContain(attemptToken);
    expect(lines.join("\n")).toContain('"answer_ms"');
  });

  test("only a proxy naming the entry-rules feature is judged by narrowed entries", async () => {
    const { asked, handler } = setup();
    for (const features of [
      ["entry-rules"],
      ["other", "entry-rules"],
      ["other"],
      [],
    ]) {
      expect((await handler(post({ ...question, features }))).status).toBe(200);
    }
    expect(asked.map((one) => one.entryRules)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  test("a refusal is answered with its reason", async () => {
    const { handler } = setup(async () => ({
      kind: "answer",
      answer: { decision: "deny", reason: "credential_route" },
    }));
    const response = await handler(post(question));
    expect([response.status, await response.json()]).toEqual([
      200,
      { decision: "deny", reason: "credential_route" },
    ]);
  });

  test("only the proxy's bearer reaches it", async () => {
    const { asked, handler } = setup();
    for (const auth of ["", "Bearer wrong", `Basic ${proxyBearer}`]) {
      expect((await handler(post(question, auth))).status).toBe(401);
    }
    expect(asked).toEqual([]);
  });

  test("a question of any other shape is refused", async () => {
    const { asked, handler } = setup();
    for (const body of [
      "not json",
      { ...question, host: "api.example.com/path" },
      { ...question, host: "user@api.example.com" },
      { ...question, host: "API.example.com" },
      { ...question, port: 0 },
      { ...question, port: 65_536 },
      { ...question, token: "" },
      { ...question, client: "worker" },
      { ...question, extra: true },
      { token: attemptToken, host: "api.example.com", port: 443 },
    ]) {
      expect((await handler(post(body))).status).toBe(400);
    }
    expect(asked).toEqual([]);
  });

  test("a name longer than DNS allows is no 400: it reaches the service whole, which keeps its refusal cut", async () => {
    const long = Array.from({ length: 6 }, () => "a".repeat(60)).join(".");
    expect(long.length).toBeGreaterThan(253);
    const { asked, handler } = setup(async () => ({
      kind: "answer",
      answer: { decision: "deny", reason: "not_listed" },
    }));
    const response = await handler(post({ ...question, host: long }));
    expect([response.status, await response.json()]).toEqual([
      200,
      { decision: "deny", reason: "not_listed" },
    ]);
    expect(asked.map((one) => one.host)).toEqual([long]);
  });

  test("a body over 4 KiB is refused unread", async () => {
    const { asked, handler } = setup();
    const response = await handler(
      post({ ...question, token: "t".repeat(5000) }),
    );
    expect(response.status).toBe(413);
    expect(asked).toEqual([]);
  });

  test("not judged, a store that fails, or a slow answer is 503 with retry-after", async () => {
    for (const answer of [
      async (): Promise<EgressForwardOutcome> => ({
        kind: "unavailable",
        reasonCode: "installation_hosts_pending",
      }),
      async (): Promise<EgressForwardOutcome> => {
        throw new Error("connection refused");
      },
      () => new Promise<EgressForwardOutcome>(() => {}),
    ]) {
      const { handler } = setup(answer, 20);
      const response = await handler(post(question));
      expect([response.status, response.headers.get("retry-after")]).toEqual([
        503,
        "1",
      ]);
    }
  });

  test("only POST", async () => {
    const { handler } = setup();
    const response = await handler(
      new Request(URL_OF, {
        headers: { authorization: `Bearer ${proxyBearer}` },
      }),
    );
    expect(response.status).toBe(405);
  });

  test("the peer reaches the service in one spelling, and no peer is refused", async () => {
    const { asked, handler } = setup();
    expect(
      (await handler(post({ ...question, client: "::ffff:172.18.0.5" })))
        .status,
    ).toBe(200);
    expect(asked.map((one) => one.client)).toEqual(["172.18.0.5"]);
    for (const client of ["", "fe80::1%eth0", "172.18.0.5:3128"]) {
      expect((await handler(post({ ...question, client }))).status).toBe(400);
    }
    expect(asked).toHaveLength(1);
  });
});

describe("a worker's bind of its token, sent on by the proxy", () => {
  const report = `wed_${crypto.randomUUID()}`;
  const bind = { token: report, client: "::ffff:172.18.0.5", start: true };

  test("is bound by the token's hash at the peer in one spelling", async () => {
    const { asked, handler, lines, started } = setup();
    const response = await handler(post(bind));
    expect([response.status, await response.json()]).toEqual([
      200,
      { bound: true },
    ]);
    expect(started).toEqual([
      { tokenHash: hashToken(report), client: "172.18.0.5" },
    ]);
    expect(asked).toEqual([]);
    expect(lines.join("\n")).not.toContain(report);
  });

  test("a refusal is answered as one, saying whether another address had bound it first", async () => {
    for (const elsewhere of [false, true]) {
      const { handler } = setup(undefined, undefined, async () => ({
        bound: false,
        elsewhere,
      }));
      const response = await handler(post(bind));
      expect([response.status, await response.json()]).toEqual([
        200,
        { bound: false, elsewhere },
      ]);
    }
  });

  test("a bind of any other shape is refused, and none is a question", async () => {
    const { asked, handler, started } = setup();
    for (const body of [
      { ...bind, start: false },
      { ...bind, client: "worker" },
      { ...bind, host: "api.example.com" },
      { token: report, start: true },
    ]) {
      expect((await handler(post(body))).status).toBe(400);
    }
    expect(started).toEqual([]);
    expect(asked).toEqual([]);
  });

  test("a store that fails or a slow answer is 503 with retry-after", async () => {
    for (const start of [
      async (): Promise<never> => {
        throw new Error("connection refused");
      },
      () => new Promise<never>(() => {}),
    ]) {
      const { handler } = setup(undefined, 20, start);
      const response = await handler(post(bind));
      expect([response.status, response.headers.get("retry-after")]).toEqual([
        503,
        "1",
      ]);
    }
  });
});

describe("the proxy's question about a destination on its own lists", () => {
  const bearer = randomBytes(24).toString("base64url");
  const reportToken = randomBytes(24).toString("base64url");
  const marked = {
    token: reportToken,
    host: "registry.example.com",
    port: 443,
    client: "::ffff:172.18.0.5",
    mark: true,
  };
  function markHandler(
    mark: EgressForwardService["mark"],
    deadlineMs?: number,
  ) {
    const asked: Array<Parameters<EgressForwardService["mark"]>[0]> = [];
    const { logger, records } = recordingLogger();
    const never = async (): Promise<never> => {
      throw new Error("not asked");
    };
    const handler = createEgressForwardHandler({
      service: {
        answer: never,
        mark: async (question) => {
          asked.push(question);
          return mark(question);
        },
        markAt: never,
        start: never,
        who: never,
      },
      logger,
      token: bearer,
      ...(deadlineMs === undefined ? {} : { deadlineMs }),
    });
    const ask = (body: unknown = marked) =>
      handler(post(body, `Bearer ${bearer}`));
    return { ask, asked, records };
  }

  test("is asked by the token's hash at the peer in one spelling, and answered allow with whose it was seen as", async () => {
    const { ask, asked, records } = markHandler(async () => "token");
    const response = await ask();
    expect([response.status, await response.json()]).toEqual([
      200,
      { decision: "allow", marked: "token" },
    ]);
    expect(asked).toEqual([
      {
        tokenHash: hashToken(reportToken),
        host: "registry.example.com",
        port: 443,
        client: address("172.18.0.5"),
      },
    ]);
    expect(records).toEqual([]);
  });

  test("an attempt fenced out of its session is answered stale", async () => {
    const { ask } = markHandler(async () => "stale");
    const response = await ask();
    expect([response.status, await response.json()]).toEqual([
      200,
      { decision: "deny", reason: "stale" },
    ]);
  });

  test("a mark that fails or comes late is 503 with retry-after, and its line holds no token", async () => {
    for (const mark of [
      async (): Promise<never> => {
        throw new Error("connection refused");
      },
      () => new Promise<never>(() => {}),
    ]) {
      const { ask, records } = markHandler(mark, 20);
      const response = await ask();
      expect([response.status, response.headers.get("retry-after")]).toEqual([
        503,
        "1",
      ]);
      await response.body?.cancel();
      expect(records.map((record) => record.message)).toContain(
        "Forward mark not written",
      );
      expect(JSON.stringify(records)).not.toContain(reportToken);
    }
  });

  test("a mark of any other shape is refused, and none is marked", async () => {
    const { ask, asked } = markHandler(async () => "token");
    for (const body of [
      { ...marked, mark: false },
      { ...marked, features: ["entry-rules"] },
      { ...marked, extra: true },
      { ...marked, client: "worker" },
      { token: reportToken, client: marked.client, mark: true },
    ]) {
      expect((await ask(body)).status).toBe(400);
    }
    expect(asked).toEqual([]);
  });
});

describe("the proxy's mark of a listed destination for a request without a token", () => {
  const bearer = randomBytes(24).toString("base64url");
  const unnamed = {
    host: "registry.example.com",
    port: 443,
    client: "172.18.0.5",
    mark: true,
  };
  function markAtHandler(markAt: EgressForwardService["markAt"]) {
    const asked: Array<Parameters<EgressForwardService["markAt"]>[0]> = [];
    const { logger, records } = recordingLogger();
    const never = async (): Promise<never> => {
      throw new Error("not asked");
    };
    const handler = createEgressForwardHandler({
      service: {
        answer: never,
        mark: never,
        markAt: async (question) => {
          asked.push(question);
          return markAt(question);
        },
        start: never,
        who: never,
      },
      logger,
      token: bearer,
    });
    const ask = (body: unknown = unnamed) =>
      handler(post(body, `Bearer ${bearer}`));
    return { ask, asked, records };
  }

  test("a mark question without a token is answered by its address", async () => {
    for (const marked of ["address", "none"] as const) {
      const allowed = markAtHandler(async () => marked);
      const response = await allowed.ask();
      expect([response.status, await response.json()]).toEqual([
        200,
        { decision: "allow", marked },
      ]);
      expect(allowed.asked).toEqual([{ client: address("172.18.0.5") }]);
      expect(allowed.records).toEqual([]);
    }
    const stale = await markAtHandler(async () => "stale").ask();
    expect([stale.status, await stale.json()]).toEqual([
      200,
      { decision: "deny", reason: "stale" },
    ]);
    const failed = markAtHandler(async () => {
      throw new Error("connection refused");
    });
    const unwritten = await failed.ask();
    expect([unwritten.status, unwritten.headers.get("retry-after")]).toEqual([
      503,
      "1",
    ]);
    await unwritten.body?.cancel();
    expect(failed.records.map((record) => record.message)).toContain(
      "Forward mark not written",
    );
  });

  test("a refused question is answered with one line saying why, naming no peer, attempt or token", async () => {
    for (const reason of ["shared_address", "stale"] as const) {
      const refused = markAtHandler(async () => reason);
      const response = await refused.ask();
      expect([response.status, await response.json()]).toEqual([
        200,
        { decision: "deny", reason },
      ]);
      expect(
        refused.records.map(({ level, message, fields }) => ({
          level,
          message,
          fields,
        })),
      ).toEqual([
        {
          level: "info",
          message: "Forward mark refused",
          fields: { host: "registry.example.com", port: 443, reason },
        },
      ]);
    }
  });

  test("an IPv4-mapped peer finds the token bound as IPv4", async () => {
    const { ask, asked } = markAtHandler(async () => "address");
    expect(
      (await ask({ ...unnamed, client: "::ffff:172.18.0.5" })).status,
    ).toBe(200);
    expect(asked.map((question) => String(question.client))).toEqual([
      "172.18.0.5",
    ]);
  });

  test("a mark question without a token and without a client is not a forward question", async () => {
    const { ask, asked } = markAtHandler(async () => "address");
    const { client: _client, ...clientless } = unnamed;
    for (const body of [
      clientless,
      { ...unnamed, client: "worker" },
      { ...unnamed, mark: false },
      { ...unnamed, features: ["entry-rules"] },
      { ...unnamed, extra: true },
    ]) {
      expect((await ask(body)).status).toBe(400);
    }
    expect(asked).toEqual([]);
  });
});

function address(text: string): EgressClientAddress {
  const parsed = egressClientAddressOf(text);
  if (parsed === null) throw new Error(`${text} is no address`);
  return parsed;
}

describe("the security audit's line for a revoked token", () => {
  test("names the attempt, both addresses and why", () => {
    const attemptId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const [message, fields] = egressTokenRevokedLine({
      attemptId,
      sessionId,
      firstAddress: address("10.0.3.2"),
      otherAddress: address("10.0.9.9"),
      via: "forward",
      host: "api.example.com",
      port: 443,
    });
    expect(message).toBe("Egress token revoked: its source address changed");
    expect(fields).toEqual({
      attempt_id: attemptId,
      session_id: sessionId,
      first_address: "10.0.3.2",
      other_address: "10.0.9.9",
      via: "forward",
      host: "api.example.com",
      port: 443,
      reason: "source_address_changed",
    });
  });

  test("a worker's bind that revoked it says so, and names no destination", () => {
    const attemptId = crypto.randomUUID();
    const sessionId = crypto.randomUUID();
    const [message, fields] = egressTokenRevokedLine({
      attemptId,
      sessionId,
      firstAddress: address("10.0.9.9"),
      otherAddress: address("10.0.3.2"),
      via: "start_bind",
    });
    expect(message).toBe("Egress token revoked: its source address changed");
    expect(fields).toEqual({
      attempt_id: attemptId,
      session_id: sessionId,
      first_address: "10.0.9.9",
      other_address: "10.0.3.2",
      via: "start_bind",
      reason: "source_address_changed",
    });
  });
});
