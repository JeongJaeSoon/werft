import { afterEach, describe, expect, test } from "bun:test";
import type { BootstrapClaimResponse } from "@werft-ai/contracts";
import type { TCPSocketListener } from "bun";
import { WORKER_CAPABILITIES } from "./capabilities.ts";
import {
  askComparison,
  claimWithBoundToken,
  createEgressBind,
  EGRESS_BIND_ELSEWHERE_REASON,
  EGRESS_BIND_PATH,
  type EgressBindOutcome,
  egressProxyOf,
  rememberingBound,
  sendBind,
} from "./egress-bind.ts";
import { HttpWorkerGatewayClient } from "./gateway-client.ts";

const secret = () => crypto.randomUUID();
const traceId = () => `egress-trace-${crypto.randomUUID()}`;

function claimAnswer(report: string | undefined) {
  return {
    session_id: crypto.randomUUID(),
    turn_id: null,
    attempt_id: `att_${crypto.randomUUID()}`,
    lease_epoch: 1,
    execution_generation: 2,
    auth_revision: 0,
    session_credential: secret(),
    lease_expires_at: new Date().toISOString(),
    lease_remaining_ms: 30_000,
    runtime: {
      kind: "claude_agent_sdk",
      version: "0.3.270",
      connection_id: "c",
    },
    spec_digest: `sha256:${"0".repeat(64)}`,
    runtime_config: {
      model: "claude-sonnet-4-5",
      tools: [],
      permission_mode: "default",
      provider: {
        kind: "litellm",
        endpoint: "http://litellm:4000",
        auth: { kind: "egress_token", token: secret() },
      },
    },
    workspace: {
      repository: {
        id: "sample-app",
        url: "https://git.example.test/sample.git",
        branch: "main",
      },
    },
    object_store: { access: { kind: "egress_token", token: secret() } },
    packages: { access: { kind: "egress_token", token: secret() } },
    principal: { owner_scope: "owner-a" },
    restore: null,
    remaining_budget_usd: 25,
    ...(report === undefined
      ? {}
      : { egress_report: { kind: "egress_token", token: report } }),
  };
}

const claimRequest = {
  capabilities: WORKER_CAPABILITIES,
  execution_id: "exec-1",
  execution_generation: 2,
  credential: { kind: "launch_nonce" as const, nonce: secret() },
};

const listeners: Array<TCPSocketListener<undefined>> = [];
afterEach(() => {
  for (const listener of listeners.splice(0)) listener.stop(true);
});

/** A proxy that answers every connection with `status`, keeping the heads. */
function proxyAnswering(status: string) {
  const heads: string[] = [];
  const listener = Bun.listen<undefined>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, chunk) {
        heads.push(new TextDecoder().decode(chunk));
        socket.end(`HTTP/1.1 ${status}\r\ncontent-length: 0\r\n\r\n`);
      },
    },
  });
  listeners.push(listener);
  return { heads, url: new URL(`http://127.0.0.1:${listener.port}`) };
}

describe("the token the worker's own git carries", () => {
  test("only one the proxy bound, and none once a later bind fails", async () => {
    let answer: EgressBindOutcome = { bound: false, reason: "refused" };
    const remembered = rememberingBound(async () => answer);
    const first = traceId();
    await remembered.bind(first);
    expect(remembered.bound()).toBeUndefined();

    answer = { bound: true };
    await remembered.bind(first);
    // Compared, never shown: a failure prints no token.
    expect(remembered.bound() === first).toBe(true);

    answer = { bound: false, reason: "refused" };
    await remembered.bind(traceId());
    expect(remembered.bound()).toBeUndefined();
  });
});

describe("the claim's token, bound before the engine holds it", () => {
  test("a bound token stays on the claim", async () => {
    const token = traceId();
    const claim = claimAnswer(token) as BootstrapClaimResponse;
    const asked: string[] = [];
    const warned: unknown[] = [];
    const kept = await claimWithBoundToken(
      claim,
      async (sent) => {
        asked.push(sent);
        return { bound: true };
      },
      (...line) => warned.push(line),
    );
    expect(kept).toBe(claim);
    expect(asked).toEqual([token]);
    expect(warned).toEqual([]);
  });

  test("a bind that fails withholds the token from the engine, and says why only", async () => {
    const token = traceId();
    const claim = claimAnswer(token) as BootstrapClaimResponse;
    const warned: Array<[string, Record<string, unknown>]> = [];
    const handed = await claimWithBoundToken(
      claim,
      async () => ({ bound: false, reason: "the egress proxy answered 403" }),
      (message, fields) => warned.push([message, fields]),
    );
    expect("egress_report" in handed).toBe(false);
    const { egress_report: _withheld, ...rest } = claim;
    expect(handed).toEqual(rest);
    expect(warned).toEqual([
      [
        "worker.egress_bind.failed",
        {
          session_id: claim.session_id,
          attempt_id: claim.attempt_id,
          reason: "the egress proxy answered 403",
          effect:
            "the attempt starts without the workspace's allowed addresses",
        },
      ],
    ]);
    expect(JSON.stringify(warned)).not.toContain(token);
  });

  test("a claim with no token binds nothing", async () => {
    const claim = claimAnswer(undefined) as BootstrapClaimResponse;
    let asked = 0;
    expect(
      await claimWithBoundToken(
        claim,
        async () => {
          asked += 1;
          return { bound: true };
        },
        () => {},
      ),
    ).toBe(claim);
    expect(asked).toBe(0);
  });
});

describe("the bind through the egress proxy", () => {
  const clock = () => {
    let at = 0;
    return {
      now: () => at,
      pause: async (ms: number) => {
        at += ms;
      },
      spend: (ms: number) => {
        at += ms;
      },
    };
  };

  test("a proxy or an API not up yet is asked again until it binds", async () => {
    const time = clock();
    const answers: Array<number | Error> = [
      new Error("connection refused"),
      503,
      200,
    ];
    const bind = createEgressBind({
      proxy: new URL("http://egress-proxy:3128"),
      send: async () => {
        const next = answers.shift();
        if (next instanceof Error) throw next;
        return next ?? 0;
      },
      now: time.now,
      pause: time.pause,
    });
    expect(await bind(traceId())).toEqual({ bound: true });
    expect(answers).toEqual([]);
  });

  test("a refusal ends it at once, and a token another address holds has a reason of its own", async () => {
    for (const [status, reason] of [
      [403, "the egress proxy answered 403"],
      [409, EGRESS_BIND_ELSEWHERE_REASON],
    ] as const) {
      let sent = 0;
      const bind = createEgressBind({
        proxy: new URL("http://egress-proxy:3128"),
        send: async () => {
          sent += 1;
          return status;
        },
      });
      expect(await bind(traceId())).toEqual({ bound: false, reason });
      expect(sent).toBe(1);
    }
  });

  test("a proxy that never answers fails once the time is spent", async () => {
    const time = clock();
    let sent = 0;
    const bind = createEgressBind({
      proxy: new URL("http://egress-proxy:3128"),
      totalMs: 10_000,
      send: async (_proxy, _token, timeoutMs) => {
        sent += 1;
        time.spend(timeoutMs);
        throw new Error("the egress proxy did not answer in time");
      },
      now: time.now,
      pause: time.pause,
    });
    expect(await bind(traceId())).toEqual({
      bound: false,
      reason: "the egress proxy did not answer in time",
    });
    expect(sent).toBeGreaterThan(1);
    expect(time.now()).toBeLessThanOrEqual(10_000);
  });

  test("no proxy named is a bind that failed", async () => {
    expect(await createEgressBind({ proxy: null })(traceId())).toEqual({
      bound: false,
      reason: "no egress proxy named",
    });
    expect(egressProxyOf({})).toBeNull();
    expect(egressProxyOf({ HTTPS_PROXY: "https://proxy:3128" })).toBeNull();
    expect(
      egressProxyOf({ HTTP_PROXY: "http://egress-proxy:3128" })?.host,
    ).toBe("egress-proxy:3128");
  });

  test("the bind goes straight to the proxy with the trace id as its Basic user name", async () => {
    const proxy = proxyAnswering("200 OK");
    const token = traceId();
    expect(await sendBind(proxy.url, token, 2_000)).toBe(200);
    const head = proxy.heads.join("");
    expect(head.startsWith(`POST ${EGRESS_BIND_PATH} HTTP/1.1\r\n`)).toBe(true);
    expect(head).toContain(
      `proxy-authorization: Basic ${btoa(`${token}:none`)}\r\n`,
    );
    expect(head).toContain("content-length: 0\r\n");
  });

  test("[보안] a comparison is the same on its proxy's 200 alone", async () => {
    const ask = async (answer: string, token = traceId()) => {
      const proxy = proxyAnswering(answer);
      const same = await askComparison(proxy.url, token, "one", 2_000);
      return { same, head: proxy.heads.join("") };
    };
    const token = traceId();
    const { same, head } = await ask("200 OK", token);
    expect(same).toBe(true);
    expect(head).toStartWith("POST /environment-comparison/one HTTP/1.1\r\n");
    expect(head).toContain(`Basic ${btoa(`${token}:none`)}\r\n`);
    // Not the same, of before the question, and unable to say.
    for (const other of ["409 Conflict", "400 Bad Request", "404 Not Found"]) {
      expect((await ask(other)).same).toBe(false);
    }
    expect(await askComparison(null, token, "one", 2_000)).toBe(false);
  });

  test("a proxy from before the bind answers 400, and the bind fails at once", async () => {
    // What an older proxy says to any origin-form request but its health path.
    const proxy = proxyAnswering("400 Bad Request");
    const outcome = await createEgressBind({ proxy: proxy.url })(traceId());
    expect(outcome).toEqual({
      bound: false,
      reason: "the egress proxy answered 400",
    });
    expect(proxy.heads).toHaveLength(1);
  });

  test("a proxy that cannot be reached is logged by its error code alone, with no address", async () => {
    for (const [proxy, code] of [
      ["http://127.0.0.1:1", "ECONNREFUSED"],
      ["http://egress-proxy.invalid:3128", "ENOTFOUND"],
    ] as const) {
      const time = clock();
      const bind = createEgressBind({
        proxy: new URL(proxy),
        totalMs: 2_000,
        now: time.now,
        pause: time.pause,
      });
      const warned: Array<[string, Record<string, unknown>]> = [];
      await claimWithBoundToken(
        claimAnswer(traceId()) as BootstrapClaimResponse,
        bind,
        (message, fields) => warned.push([message, fields]),
      );
      expect(warned.map(([, fields]) => fields.reason)).toEqual([code]);
      const line = JSON.stringify(warned);
      expect(line).not.toMatch(/\d{1,3}(?:\.\d{1,3}){3}:\d+/);
      expect(line).not.toMatch(/[A-Za-z][\w.-]*:\d+/);
      expect(line).not.toContain(new URL(proxy).hostname);
    }
  });
});

describe("the gateway client's claim", () => {
  function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  }

  function client(
    respond: (body: { capabilities?: Record<string, unknown> }) => Response,
    outcome: EgressBindOutcome,
  ) {
    const bound: string[] = [];
    const gateway = new HttpWorkerGatewayClient({
      baseUrl: "http://gateway.internal",
      credential: secret(),
      requestTimeoutMs: 1_000,
      fetch: async (_input, init) =>
        respond(JSON.parse(String(init?.body ?? "null"))),
      egressBind: async (token) => {
        bound.push(token);
        return outcome;
      },
    });
    return { bound, gateway };
  }

  test("a server that took the key gets the token bound before the claim is handed on", async () => {
    const token = traceId();
    const { bound, gateway } = client(() => json(200, claimAnswer(token)), {
      bound: true,
    });
    const claim = await gateway.bootstrapClaim(claimRequest);
    expect(bound).toEqual([token]);
    expect(claim.egress_report?.token).toBe(token);
  });

  test("a bind that failed hands on the claim without the token", async () => {
    const { gateway } = client(() => json(200, claimAnswer(traceId())), {
      bound: false,
      reason: "no egress proxy named",
    });
    expect((await gateway.bootstrapClaim(claimRequest)).egress_report).toBe(
      undefined,
    );
  });

  test("a server that refused the key issued a token the first question binds: it is kept", async () => {
    const token = traceId();
    const { bound, gateway } = client(
      (body) =>
        body.capabilities?.egress_start_bind === true
          ? json(400, {
              error: {
                code: "BAD_REQUEST",
                message: "Request body is invalid",
                retryable: false,
                request_id: "req_1",
                details: {
                  issues: [
                    {
                      path: "capabilities",
                      message: 'Unrecognized key: "egress_start_bind"',
                    },
                  ],
                },
              },
            })
          : json(200, claimAnswer(token)),
      { bound: false, reason: "not reached" },
    );
    const claim = await gateway.bootstrapClaim(claimRequest);
    expect(bound).toEqual([]);
    expect(claim.egress_report?.token).toBe(token);
  });

  test("a later claim whose key the server refuses leaves git none of the earlier claim's token", async () => {
    const first = traceId();
    const second = traceId();
    let asked = 0;
    const remembered = rememberingBound(async () => ({ bound: true }));
    const gateway = new HttpWorkerGatewayClient({
      baseUrl: "http://gateway.internal",
      credential: secret(),
      requestTimeoutMs: 1_000,
      fetch: async (_input, init) => {
        asked += 1;
        const announced =
          JSON.parse(String(init?.body ?? "null")).capabilities
            ?.egress_start_bind === true;
        if (asked === 1) return json(200, claimAnswer(first));
        // The control-host went back to a build that does not know the key.
        return announced
          ? json(400, {
              error: {
                code: "BAD_REQUEST",
                message: "Request body is invalid",
                retryable: false,
                request_id: "req_1",
                details: {
                  issues: [
                    {
                      path: "capabilities",
                      message: 'Unrecognized key: "egress_start_bind"',
                    },
                  ],
                },
              },
            })
          : json(200, claimAnswer(second));
      },
      egressBind: remembered.bind,
    });

    await gateway.bootstrapClaim(claimRequest);
    // Compared, never shown: a failure prints no token.
    expect(remembered.bound() === first).toBe(true);

    const claim = await gateway.bootstrapClaim(claimRequest);
    expect(claim.egress_report?.token === second).toBe(true);
    expect(remembered.bound()).toBeUndefined();
  });

  test("a claim that did not announce the key binds nothing", async () => {
    const token = traceId();
    const { bound, gateway } = client(() => json(200, claimAnswer(token)), {
      bound: false,
      reason: "not reached",
    });
    const { egress_start_bind: _, ...others } = WORKER_CAPABILITIES;
    const claim = await gateway.bootstrapClaim({
      ...claimRequest,
      capabilities: others,
    });
    expect(bound).toEqual([]);
    expect(claim.egress_report?.token).toBe(token);
  });
});
