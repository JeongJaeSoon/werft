import { beforeEach, describe, expect, test } from "bun:test";
import { createLogger } from "@werft-ai/observability";
import {
  GRANT_BILLING_REF,
  withBillingRef,
  withChargedIds,
} from "./billing-ref.ts";
import {
  createEgressAuthorizer,
  EGRESS_AUTHORIZER_PATH,
  EGRESS_EXCHANGES_PATH,
  EGRESS_FEATURES_HEADER,
  EGRESS_USAGE_PATH,
  type EgressAuthorizerDeps,
} from "./egress-authorizer.ts";

// Built here so no literal reads as a credential.
const BEARER = ["billing", "ref", "authorizer", "bearer"].join("-");
const WORKER_TOKEN = ["billing", "ref", "worker"].join("-");
const UPSTREAM = { url: "https://upstream.invalid", headers: [] };
const SAYS_REF = {
  [EGRESS_FEATURES_HEADER]: "registered-upstream,billing-ref",
};
const USAGE = {
  model: "claude-haiku-4-5",
  input_tokens: 7,
  output_tokens: 3,
  cache_creation_input_tokens: 0,
  cache_creation_1h_input_tokens: 0,
  cache_read_input_tokens: 0,
  estimated: false,
};
const PRICED = { costUsd: 0.5, pricedBy: "catalog" };

let sessionId: string;
let judgmentId: string;
let callId: string;
// A conversation call's token is tried first on the provider route.
let metered: boolean;
let recorded: Array<[string, unknown]>;
let deps: EgressAuthorizerDeps;
let authorize: (request: Request) => Promise<Response>;
// As this release ships: GRANT_BILLING_REF off.
let shipped: (request: Request) => Promise<Response>;
// The last answer's body as sent, byte for byte.
let answeredText: string;

beforeEach(() => {
  sessionId = crypto.randomUUID();
  judgmentId = crypto.randomUUID();
  callId = crypto.randomUUID();
  metered = false;
  recorded = [];
  const session = async () => ({
    session_id: sessionId,
    attempt_id: "att-1",
    upstream: UPSTREAM,
  });
  const record = (name: string) => async (input: unknown) => {
    recorded.push([name, input]);
    return PRICED;
  };
  const ledger = (name: string, answer: string) => async (input: unknown) => {
    recorded.push([name, input]);
    return answer;
  };
  const gateway = {
    authorizeEgress: session,
    authorizeMcpEgress: session,
    authorizePackagesEgress: session,
    authorizeJudgmentEgress: async () => ({
      judgment_id: judgmentId,
      upstream: UPSTREAM,
    }),
    authorizeMeteredCallEgress: async () =>
      metered
        ? {
            call_id: callId,
            upstream: UPSTREAM,
            request_limits: { path: "/v1/messages" },
          }
        : null,
    recordProviderUsage: record("session usage"),
    recordJudgmentUsage: record("judgment usage"),
    recordMeteredCallUsage: record("call usage"),
  };
  deps = {
    gateway: gateway as unknown as EgressAuthorizerDeps["gateway"],
    logger: createLogger({ sinks: [] }),
    exchanges: {
      open: ledger("session open", "created"),
      release: ledger("session release", "released"),
      cut: ledger("session cut", "estimated"),
      renew: ledger("session renew", "open"),
    } as unknown as NonNullable<EgressAuthorizerDeps["exchanges"]>,
    judgmentExchanges: {
      open: ledger("judgment open", "created"),
      release: ledger("judgment release", "released"),
      cut: async (input: unknown) => {
        recorded.push(["judgment cut", input]);
        return { outcome: "released" };
      },
    } as unknown as NonNullable<EgressAuthorizerDeps["judgmentExchanges"]>,
    token: BEARER,
  };
  // The tests below that say billing-ref take the grant path turned on.
  authorize = createEgressAuthorizer({ ...deps, grantBillingRef: true });
  shipped = createEgressAuthorizer(deps);
});

async function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
  answer: (request: Request) => Promise<Response> = authorize,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await answer(
    new Request(`http://authorizer.invalid${path}`, {
      method: "POST",
      headers: {
        ...headers,
        "content-type": "application/json",
        authorization: `Bearer ${BEARER}`,
      },
      body: JSON.stringify(body),
    }),
  );
  answeredText = await response.text();
  return {
    status: response.status,
    body: JSON.parse(answeredText) as Record<string, unknown>,
  };
}

const ask = (body: object, headers?: Record<string, string>) =>
  post(EGRESS_AUTHORIZER_PATH, { token: WORKER_TOKEN, ...body }, headers);

const MCP = {
  purpose: "mcp",
  server: "wiki",
  rpc: { method: "tools/list", tool: null },
};

describe("a proxy that does not say billing-ref", () => {
  test("is granted in the id fields, on every route", async () => {
    for (const body of [
      { purpose: "provider" },
      { purpose: "repository" },
      { purpose: "packages", registry: "npm" },
      MCP,
    ]) {
      expect(await ask(body)).toEqual({
        status: 200,
        body: {
          session_id: sessionId,
          attempt_id: "att-1",
          upstream: UPSTREAM,
        },
      });
    }
    expect(await ask({ purpose: "judgment" })).toEqual({
      status: 200,
      body: { judgment_id: judgmentId, upstream: UPSTREAM },
    });
    metered = true;
    expect(await ask({ purpose: "provider" })).toEqual({
      status: 200,
      body: {
        conversation_call_id: callId,
        upstream: UPSTREAM,
        request_limits: { path: "/v1/messages" },
      },
    });
  });

  test("reports in the id fields, as before", async () => {
    const exchangeId = crypto.randomUUID();
    expect(
      await post(EGRESS_USAGE_PATH, {
        exchange_id: exchangeId,
        session_id: sessionId,
        attempt_id: "att-1",
        usage: USAGE,
      }),
    ).toEqual({ status: 200, body: { cost_usd: 0.5, priced_by: "catalog" } });
    expect(recorded.map(([name]) => name)).toEqual(["session usage"]);
    expect(recorded[0]?.[1]).toMatchObject({
      exchangeId,
      sessionId,
      attemptId: "att-1",
    });
  });
});

describe("as this release ships, with GRANT_BILLING_REF off", () => {
  test("a proxy that says billing-ref is granted byte for byte what one that does not is, on every route", async () => {
    expect(GRANT_BILLING_REF).toBe(false);
    authorize = shipped;
    const upstream = `"upstream":{"url":"https://upstream.invalid","headers":[]}`;
    const answered = async (body: object, headers?: Record<string, string>) =>
      [(await ask(body, headers)).status, answeredText] as const;
    for (const headers of [undefined, SAYS_REF]) {
      for (const body of [
        { purpose: "provider" },
        { purpose: "repository" },
        { purpose: "packages", registry: "npm" },
        MCP,
      ]) {
        expect(await answered(body, headers)).toEqual([
          200,
          `{"session_id":"${sessionId}","attempt_id":"att-1",${upstream}}`,
        ]);
      }
      expect(await answered({ purpose: "judgment" }, headers)).toEqual([
        200,
        `{"judgment_id":"${judgmentId}",${upstream}}`,
      ]);
    }
    metered = true;
    for (const headers of [undefined, SAYS_REF]) {
      expect(await answered({ purpose: "provider" }, headers)).toEqual([
        200,
        `{"conversation_call_id":"${callId}",${upstream},"request_limits":{"path":"/v1/messages"}}`,
      ]);
    }
  });

  test("hears what an API that grants refs handed out: a grant from that pod, then its report and ledger open to this one, charge the same session, judgment and call", async () => {
    const session = await ask({ purpose: "provider" }, SAYS_REF);
    const judgment = await ask({ purpose: "judgment" }, SAYS_REF);
    metered = true;
    const call = await ask({ purpose: "provider" }, SAYS_REF);
    for (const granted of [session, judgment, call]) {
      expect(granted.body.billing_ref).toEqual(expect.any(String));
      expect(granted.body).not.toHaveProperty("session_id");
      expect(granted.body).not.toHaveProperty("judgment_id");
      expect(granted.body).not.toHaveProperty("conversation_call_id");
    }
    const exchangeId = crypto.randomUUID();
    for (const granted of [session, judgment]) {
      const opened = await post(
        EGRESS_EXCHANGES_PATH,
        {
          op: "open",
          exchange_id: exchangeId,
          billing_ref: granted.body.billing_ref,
          reserve: USAGE,
        },
        {},
        shipped,
      );
      expect(opened.status).toBe(201);
    }
    for (const granted of [session, judgment, call]) {
      expect(
        await post(
          EGRESS_USAGE_PATH,
          {
            exchange_id: exchangeId,
            billing_ref: granted.body.billing_ref,
            usage: USAGE,
          },
          {},
          shipped,
        ),
      ).toEqual({ status: 200, body: { cost_usd: 0.5, priced_by: "catalog" } });
    }
    const ofSession = expect.objectContaining({
      exchangeId,
      sessionId,
      attemptId: "att-1",
    });
    const ofJudgment = expect.objectContaining({ exchangeId, judgmentId });
    expect(recorded).toEqual([
      ["session open", ofSession],
      ["judgment open", ofJudgment],
      ["session usage", ofSession],
      ["judgment usage", ofJudgment],
      ["call usage", expect.objectContaining({ exchangeId, callId })],
    ]);
  });
});

describe("a proxy that says billing-ref", () => {
  test("a ref past 1024 characters is refused even when it reads as the attempt's own ids, and a short one naming them is heard", async () => {
    const escaped = (text: string) =>
      [...text]
        .map((c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)
        .join("");
    const refOf = (gap: string) =>
      Buffer.from(
        `{"session_id":"${escaped(sessionId)}",${gap}"attempt_id":"${escaped("att-1")}"}`,
        "utf8",
      ).toString("base64url");
    const short = refOf("");
    const long = refOf(" ".repeat(600));
    expect(short.length).toBeLessThanOrEqual(1024);
    expect(long.length).toBeGreaterThan(1024);
    expect(JSON.parse(Buffer.from(long, "base64url").toString("utf8"))).toEqual(
      { session_id: sessionId, attempt_id: "att-1" },
    );
    const exchangeId = crypto.randomUUID();
    for (const answer of [authorize, shipped]) {
      const refused = await post(
        EGRESS_USAGE_PATH,
        { exchange_id: exchangeId, billing_ref: long, usage: USAGE },
        {},
        answer,
      );
      expect(refused.status).toBe(400);
      const unopened = await post(
        EGRESS_EXCHANGES_PATH,
        {
          op: "open",
          exchange_id: exchangeId,
          billing_ref: long,
          reserve: USAGE,
        },
        {},
        answer,
      );
      expect(unopened.status).toBe(400);
    }
    expect(recorded).toEqual([]);
    const heard = await post(EGRESS_USAGE_PATH, {
      exchange_id: exchangeId,
      billing_ref: short,
      usage: USAGE,
    });
    expect(heard.status).toBe(200);
    expect(recorded).toEqual([
      [
        "session usage",
        expect.objectContaining({ exchangeId, sessionId, attemptId: "att-1" }),
      ],
    ]);
  });

  test("a session's grant carries a ref, its log fields and the ledger mark, and no id field", async () => {
    for (const body of [
      { purpose: "provider" },
      { purpose: "repository" },
      { purpose: "packages", registry: "npm" },
      MCP,
    ]) {
      const granted = await ask(body, SAYS_REF);
      expect(granted).toEqual({
        status: 200,
        body: {
          billing_ref: expect.stringMatching(/^[A-Za-z0-9_-]{1,1024}$/),
          log_fields: { session_id: sessionId, attempt_id: "att-1" },
          ledger: true,
          upstream: UPSTREAM,
        },
      });
    }
  });

  test("a judgment's grant is marked for the ledger and the judgment route", async () => {
    expect(await ask({ purpose: "judgment" }, SAYS_REF)).toEqual({
      status: 200,
      body: {
        billing_ref: expect.stringMatching(/^[A-Za-z0-9_-]{1,1024}$/),
        log_fields: { judgment_id: judgmentId },
        ledger: true,
        purpose: "judgment",
        upstream: UPSTREAM,
      },
    });
  });

  test("a conversation call's grant is marked a reserved call for the provider route, and not for the ledger", async () => {
    metered = true;
    expect(await ask({ purpose: "provider" }, SAYS_REF)).toEqual({
      status: 200,
      body: {
        billing_ref: expect.stringMatching(/^[A-Za-z0-9_-]{1,1024}$/),
        log_fields: { conversation_call_id: callId },
        reserved_call: true,
        purpose: "provider",
        upstream: UPSTREAM,
        request_limits: { path: "/v1/messages" },
      },
    });
  });

  test("the same attempt is given the same ref, and another a different one", async () => {
    const first = await ask({ purpose: "provider" }, SAYS_REF);
    const second = await ask({ purpose: "repository" }, SAYS_REF);
    expect(second.body.billing_ref).toBe(first.body.billing_ref as string);
    const judgment = await ask({ purpose: "judgment" }, SAYS_REF);
    expect(judgment.body.billing_ref).not.toBe(first.body.billing_ref);
  });

  test("a usage report by a session's ref charges that session's attempt", async () => {
    const { body } = await ask({ purpose: "provider" }, SAYS_REF);
    const exchangeId = crypto.randomUUID();
    expect(
      await post(EGRESS_USAGE_PATH, {
        exchange_id: exchangeId,
        billing_ref: body.billing_ref,
        usage: USAGE,
      }),
    ).toEqual({ status: 200, body: { cost_usd: 0.5, priced_by: "catalog" } });
    expect(recorded.map(([name]) => name)).toEqual(["session usage"]);
    expect(recorded[0]?.[1]).toMatchObject({
      exchangeId,
      sessionId,
      attemptId: "att-1",
      usage: { model: "claude-haiku-4-5", inputTokens: 7, outputTokens: 3 },
    });
  });

  test("a usage report by a judgment's ref charges that judgment, and one by a call's ref that call", async () => {
    const judgment = await ask({ purpose: "judgment" }, SAYS_REF);
    metered = true;
    const call = await ask({ purpose: "provider" }, SAYS_REF);
    const exchangeId = crypto.randomUUID();
    for (const billing_ref of [
      judgment.body.billing_ref,
      call.body.billing_ref,
    ]) {
      const reported = await post(EGRESS_USAGE_PATH, {
        exchange_id: exchangeId,
        billing_ref,
        usage: USAGE,
      });
      expect(reported.status).toBe(200);
    }
    expect(recorded).toEqual([
      ["judgment usage", expect.objectContaining({ exchangeId, judgmentId })],
      ["call usage", expect.objectContaining({ exchangeId, callId })],
    ]);
  });

  test("the exchange ledger is opened, released and cut by a ref as by the ids", async () => {
    const session = await ask({ purpose: "provider" }, SAYS_REF);
    const judgment = await ask({ purpose: "judgment" }, SAYS_REF);
    const exchangeId = crypto.randomUUID();
    const statuses: number[] = [];
    for (const billing_ref of [
      session.body.billing_ref,
      judgment.body.billing_ref,
    ]) {
      for (const op of ["open", "release", "cut"]) {
        const answered = await post(EGRESS_EXCHANGES_PATH, {
          op,
          exchange_id: exchangeId,
          billing_ref,
          reserve: USAGE,
        });
        statuses.push(answered.status);
      }
    }
    expect(statuses).toEqual([201, 200, 200, 201, 200, 200]);
    const ofSession = expect.objectContaining({
      exchangeId,
      sessionId,
      attemptId: "att-1",
    });
    const ofJudgment = expect.objectContaining({ exchangeId, judgmentId });
    expect(recorded).toEqual([
      ["session open", ofSession],
      ["session release", ofSession],
      ["session cut", ofSession],
      ["judgment open", ofJudgment],
      ["judgment release", ofJudgment],
      ["judgment cut", ofJudgment],
    ]);
  });

  test("a report whose ref cannot be read, or that names ids beside it, is refused and charges no one", async () => {
    const { body } = await ask({ purpose: "provider" }, SAYS_REF);
    const exchangeId = crypto.randomUUID();
    const ref = body.billing_ref as string;
    const refOf = (ids: object) =>
      Buffer.from(JSON.stringify(ids), "utf8").toString("base64url");
    const reports: object[] = [
      { billing_ref: `${ref.slice(0, -4)}` },
      { billing_ref: "" },
      { billing_ref: 7 },
      { billing_ref: Buffer.from("[]", "utf8").toString("base64url") },
      { billing_ref: "A".repeat(1025) },
      { billing_ref: ref, session_id: sessionId, attempt_id: "att-1" },
      { billing_ref: ref, judgment_id: judgmentId },
    ];
    const extras = [
      { usage: { ...USAGE, input_tokens: 0 } },
      { exchange_id: crypto.randomUUID() },
      { reserve: USAGE },
      { session_id: crypto.randomUUID() },
      { judgment_id: crypto.randomUUID() },
      { conversation_call_id: crypto.randomUUID() },
    ];
    for (const ids of [
      { session_id: sessionId, attempt_id: "att-1" },
      { judgment_id: judgmentId },
      { conversation_call_id: callId },
    ]) {
      // One id field it carries beside a ref that already says it.
      for (const [key, value] of Object.entries(ids)) {
        reports.push({ billing_ref: refOf(ids), [key]: value });
      }
      // A field inside the ref that its ids do not name: it would
      // overwrite the body's own.
      for (const extra of extras) {
        if (Object.keys(extra).some((key) => key in ids)) continue;
        reports.push({ billing_ref: refOf({ ...ids, ...extra }) });
      }
    }
    for (const answer of [authorize, shipped]) {
      for (const report of reports) {
        const refused = await post(
          EGRESS_USAGE_PATH,
          { exchange_id: exchangeId, usage: USAGE, ...report },
          {},
          answer,
        );
        expect(refused.status).toBe(400);
        const unopened = await post(
          EGRESS_EXCHANGES_PATH,
          { op: "open", exchange_id: exchangeId, reserve: USAGE, ...report },
          {},
          answer,
        );
        expect(unopened.status).toBe(400);
      }
      // A renewal names no one, so a ref, readable or not, has no place in it.
      for (const billing_ref of [ref, "!"]) {
        const renewed = await post(
          EGRESS_EXCHANGES_PATH,
          { op: "renew", exchange_id: exchangeId, billing_ref },
          {},
          answer,
        );
        expect(renewed.status).toBe(400);
      }
    }
    expect(recorded).toEqual([]);
  });

  test("a ref is read as a string of at most 1024 characters, and as nothing else", async () => {
    const ids = { session_id: sessionId, attempt_id: "att-1" };
    const json = JSON.stringify(ids);
    // 768 bytes read as 1024 characters; JSON ignores the trailing spaces.
    const full = Buffer.from(json.padEnd(768), "utf8").toString("base64url");
    const over = Buffer.from(json.padEnd(769), "utf8").toString("base64url");
    const lone = `${full}A`;
    expect(full).toHaveLength(1024);
    expect(over).toHaveLength(1026);
    expect(lone).toHaveLength(1025);
    for (const ref of [full, over, lone]) {
      expect(
        JSON.parse(Buffer.from(ref, "base64url").toString("utf8")),
      ).toEqual(ids);
    }
    const exchangeId = crypto.randomUUID();
    const bytes = [...Buffer.from(json, "utf8")];
    for (const answer of [authorize, shipped]) {
      for (const billing_ref of [over, lone, bytes]) {
        const refused = await post(
          EGRESS_USAGE_PATH,
          { exchange_id: exchangeId, billing_ref, usage: USAGE },
          {},
          answer,
        );
        expect(refused.status).toBe(400);
        const unopened = await post(
          EGRESS_EXCHANGES_PATH,
          { op: "open", exchange_id: exchangeId, billing_ref, reserve: USAGE },
          {},
          answer,
        );
        expect(unopened.status).toBe(400);
      }
    }
    expect(recorded).toEqual([]);
    const heard = await post(EGRESS_USAGE_PATH, {
      exchange_id: exchangeId,
      billing_ref: full,
      usage: USAGE,
    });
    expect(heard.status).toBe(200);
    expect(recorded).toEqual([
      [
        "session usage",
        expect.objectContaining({ exchangeId, sessionId, attemptId: "att-1" }),
      ],
    ]);
  });
});

describe("withBillingRef", () => {
  test("leaves what is no grant as it is", () => {
    const refusal = new Response(null, { status: 503 });
    expect(withBillingRef(refusal)).toBe(refusal);
    expect(withBillingRef(null)).toBeNull();
    for (const outcome of [
      { deny: ["10.0.0.1"] },
      { session_id: "s", upstream: UPSTREAM },
      { session_id: "s", attempt_id: "a", judgment_id: "j" },
      { judgment_id: 7 },
    ]) {
      expect(withBillingRef(outcome)).toBe(outcome);
    }
  });
});

describe("withChargedIds", () => {
  test("leaves a body without a ref as it is", () => {
    for (const body of [null, "text", { exchange_id: "e", session_id: "s" }]) {
      expect(withChargedIds(body)).toBe(body);
    }
  });
});
