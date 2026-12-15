import { describe, expect, test } from "bun:test";
import {
  bootstrapClaimRequestSchema,
  WORKER_EXIT_LEASE_LOST,
} from "@werft-ai/contracts";
import { ENV } from "@werft-ai/contracts/execution";
import {
  gatewaySend,
  podLaunchFromEnv,
  runPodWorker,
} from "../scripts/seat-load/pod-worker.ts";

const FAST = {
  heartbeatMs: 40,
  pollMs: 20,
  claimRetryMs: 10,
  claimTimeoutMs: 200,
  gatewayRetryMs: 5,
  nextInputWaitMs: 20_000,
};

/** What the Kubernetes backend hands a worker Pod, the nonce from its Secret. */
function podEnv(over: Record<string, string | undefined> = {}) {
  return {
    [ENV.bootstrapNonce]: crypto.randomUUID(),
    [ENV.executionId]: crypto.randomUUID(),
    [ENV.executionGeneration]: "3",
    [ENV.gatewayUrl]: "http://api.werft.svc:3000/",
    [ENV.idleTimeout]: "0.2",
    ...over,
  };
}

type Sent = { url: string; headers: Headers; body: unknown };

/** A gateway behind fetch, answering by route; records what was sent. */
function gatewayFetch(answer: (path: string) => Response) {
  const sent: Sent[] = [];
  const call = (async (url: string, init: RequestInit) => {
    sent.push({
      url,
      headers: new Headers(init.headers),
      body: JSON.parse(String(init.body)),
    });
    await Bun.sleep(1);
    return answer(new URL(url).pathname.replace("/internal/worker", ""));
  }) as unknown as typeof fetch;
  return { sent, call };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });
const claimAnswer = () =>
  json(200, {
    session_credential: crypto.randomUUID(),
    session_id: crypto.randomUUID(),
    attempt_id: crypto.randomUUID(),
    lease_epoch: 1,
    execution_generation: 3,
    auth_revision: 0,
    lease_remaining_ms: 30_000,
  });
const beatAnswer = () =>
  json(200, {
    lease_expires_at: new Date().toISOString(),
    lease_remaining_ms: 30_000,
    control_pending: false,
  });

describe("podLaunchFromEnv reads the launch a worker Pod is given", () => {
  test("the nonce, the execution, the gateway and the idle timeout", () => {
    const env = podEnv();
    expect(podLaunchFromEnv(env)).toEqual({
      nonce: env[ENV.bootstrapNonce] as string,
      executionId: env[ENV.executionId] as string,
      generation: 3,
      gatewayUrl: "http://api.werft.svc:3000",
      idleMs: 200,
    });
  });

  test("with no idle timeout named, the real worker's 1800 s", () => {
    expect(
      podLaunchFromEnv(podEnv({ [ENV.idleTimeout]: undefined })).idleMs,
    ).toBe(1_800_000);
  });

  test.each([
    [ENV.bootstrapNonce, undefined, `${ENV.bootstrapNonce} is required`],
    [ENV.bootstrapNonce, "", `${ENV.bootstrapNonce} is required`],
    [ENV.executionId, undefined, `${ENV.executionId} is required`],
    [ENV.executionGeneration, "-1", "is not a generation"],
    [ENV.executionGeneration, "1.5", "is not a generation"],
    [ENV.gatewayUrl, "//api.werft.svc:3000", "is not a URL"],
    [ENV.idleTimeout, "0", "is not positive"],
  ])("%s %p is refused", (name, value, error) => {
    expect(() => podLaunchFromEnv(podEnv({ [name]: value }))).toThrow(error);
  });
});

describe("gatewaySend posts as the real worker's gateway client", () => {
  test("to the gateway's worker route, with the bearer and a JSON body", async () => {
    const gateway = gatewayFetch(() => json(200, { ok: true }));
    const send = gatewaySend(
      "http://api.werft.svc:3000",
      new AbortController().signal,
      gateway.call,
    );
    const nonce = crypto.randomUUID();
    const reply = await send(0, "/bootstrap-claim", nonce, { a: 1 });
    expect(reply).toEqual({ status: 200, body: '{"ok":true}' });
    const [only] = gateway.sent;
    expect(only?.url).toBe(
      "http://api.werft.svc:3000/internal/worker/bootstrap-claim",
    );
    expect(only?.headers.get("authorization")).toBe(`Bearer ${nonce}`);
    expect(only?.headers.get("content-type")).toBe("application/json");
    expect(only?.body).toEqual({ a: 1 });
  });
});

describe("runPodWorker", () => {
  const run = (env: Record<string, string | undefined>, call: typeof fetch) => {
    const lines: string[] = [];
    return runPodWorker(env, {
      turnMs: () => 60,
      draining: () => false,
      fetch: call,
      timings: FAST,
      log: (line) => lines.push(line),
    }).then((code) => ({ code, lines }));
  };

  test("claims with the nonce from its env, in the contracts' claim shape", async () => {
    const env = podEnv();
    const gateway = gatewayFetch((path) =>
      path === "/bootstrap-claim"
        ? claimAnswer()
        : path === "/heartbeat"
          ? beatAnswer()
          : json(200, { input: null, released: true }),
    );
    const { code, lines } = await run(env, gateway.call);
    expect(code).toBe(0);
    const claim = gateway.sent[0];
    expect(claim?.headers.get("authorization")).toBe(
      `Bearer ${env[ENV.bootstrapNonce]}`,
    );
    expect(bootstrapClaimRequestSchema.parse(claim?.body)).toEqual({
      execution_id: env[ENV.executionId] as string,
      execution_generation: 3,
      credential: {
        kind: "launch_nonce",
        nonce: env[ENV.bootstrapNonce] as string,
      },
    });
    // Idle past its timeout, it released the session and left.
    expect(gateway.sent.at(-1)?.url).toEndWith("/internal/worker/release");
    expect(JSON.parse(lines.at(-1) ?? "")).toMatchObject({
      end: "ended",
      counts: { claims: 1, workers_exited_idle: 1 },
    });
  });

  test("a refused claim ends the worker with 1 and nothing more sent", async () => {
    const gateway = gatewayFetch(() =>
      json(403, {
        error: { code: "FORBIDDEN", message: "m", retryable: false },
      }),
    );
    const { code } = await run(podEnv(), gateway.call);
    expect(code).toBe(1);
    expect(gateway.sent).toHaveLength(1);
  });

  test("a gateway never reached ends the worker with 1 at the claim timeout", async () => {
    const call = (async () => {
      throw new Error("connection refused");
    }) as unknown as typeof fetch;
    expect((await run(podEnv(), call)).code).toBe(1);
  });

  test("an incomplete launch ends the worker with 1 before anything is sent", async () => {
    const gateway = gatewayFetch(() => claimAnswer());
    const { code, lines } = await run(
      podEnv({ [ENV.bootstrapNonce]: undefined }),
      gateway.call,
    );
    expect(code).toBe(1);
    expect(gateway.sent).toEqual([]);
    expect(lines).toEqual([`[pod-worker] ${ENV.bootstrapNonce} is required`]);
  });

  test("ownership lost ends the worker with the lease-lost code", async () => {
    const gateway = gatewayFetch((path) =>
      path === "/bootstrap-claim"
        ? claimAnswer()
        : path === "/heartbeat"
          ? json(409, {
              error: { code: "STALE_EPOCH", message: "m", retryable: false },
            })
          : json(200, { input: null }),
    );
    const env = podEnv({ [ENV.idleTimeout]: "60" });
    expect((await run(env, gateway.call)).code).toBe(WORKER_EXIT_LEASE_LOST);
  });
});
