import { describe, expect, spyOn, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bootstrapClaimRequestSchema,
  WORKER_EXIT_LEASE_LOST,
} from "@werft-ai/contracts";
import { ENV } from "@werft-ai/contracts/execution";
import { WORKER_TIMEOUTS } from "../apps/worker/src/config.ts";
import { createAnsweringGateway } from "../packages/testkit/src/fakes/answering-gateway.ts";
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

/**
 * The releases sent. Not read as the last request: the load worker beats
 * until its release is answered, so a beat may go out after it.
 */
const releasesOf = (sent: Sent[]) =>
  sent.filter((one) => one.url.endsWith("/internal/worker/release"));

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
    expect(releasesOf(gateway.sent)).toHaveLength(1);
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

  test("takes input after input until told to drain, then releases as a pod worker", async () => {
    let asked = 0;
    const gateway = gatewayFetch((path) => {
      if (path === "/bootstrap-claim") return claimAnswer();
      if (path === "/heartbeat") return beatAnswer();
      if (path !== "/next-input") return json(200, { released: true });
      asked += 1;
      return json(
        200,
        asked > 2
          ? { draining: true, input: null }
          : { input: { turn_id: crypto.randomUUID() } },
      );
    });
    const { code, lines } = await run(podEnv(), gateway.call);
    expect(code).toBe(0);
    expect(JSON.parse(lines.at(-1) ?? "")).toMatchObject({
      counts: { turns_finalized: 2 },
    });
    expect(releasesOf(gateway.sent).map((one) => one.body)).toMatchObject([
      { reason: "pod worker done" },
    ]);
  });
});

describe("gatewaySend cuts a call", () => {
  test("when the worker stops, or at the real worker's request timeout", async () => {
    for (const cut of ["stop", "timeout"]) {
      const stop = new AbortController();
      const timeout = new AbortController();
      const timer = spyOn(AbortSignal, "timeout").mockReturnValue(
        timeout.signal,
      );
      let signal: AbortSignal | undefined;
      const call = (async (_url: string, init: RequestInit) => {
        signal = init.signal as AbortSignal;
        return json(200, {});
      }) as unknown as typeof fetch;
      const send = gatewaySend("http://api", stop.signal, call);
      await send(0, "/release", "t", {});
      expect(timer).toHaveBeenCalledWith(WORKER_TIMEOUTS.requestTimeoutMs);
      expect(signal?.aborted).toBe(false);
      (cut === "stop" ? stop : timeout).abort();
      expect(signal?.aborted).toBe(true);
      timer.mockRestore();
    }
  });
});

const script = join(import.meta.dir, "../scripts/seat-load/pod-worker.ts");

describe("pod-worker.ts as a process", () => {
  test.each(["SIGTERM", "SIGINT"] as const)(
    "%s during a turn: no more input, and the session is released",
    async (signal) => {
      const calls: string[] = [];
      const gateway = createAnsweringGateway(async (path) => {
        calls.push(path);
        if (path === "/bootstrap-claim") return claimAnswer();
        if (path === "/heartbeat") return beatAnswer();
        if (path === "/finalize") {
          worker.kill(signal);
          await Bun.sleep(200);
        }
        // A worker that ignores the signal is drained on its third ask.
        const asked = calls.filter((c) => c === "/next-input").length;
        return json(
          200,
          asked > 2
            ? { draining: true, input: null }
            : { input: { turn_id: crypto.randomUUID() } },
        );
      });
      const worker = Bun.spawn({
        cmd: [process.execPath, script, "--turn-sec", "0.05"],
        env: podEnv({
          [ENV.gatewayUrl]: gateway.origin,
          [ENV.idleTimeout]: "60",
        }) as Record<string, string>,
        stderr: "ignore",
      });
      try {
        expect(await worker.exited).toBe(0);
      } finally {
        worker.kill();
        await gateway.stop();
      }
      expect(calls.filter((c) => c === "/next-input")).toHaveLength(1);
      expect(calls.filter((c) => c === "/release")).toHaveLength(1);
    },
    20_000,
  );

  test.each(["0", "soon"])("--turn-sec %s is refused", (value) => {
    const run = Bun.spawnSync([process.execPath, script, "--turn-sec", value], {
      env: {},
    });
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain("--turn-sec is not positive");
  });
});

describe("pod-worker-image.sh", () => {
  const digestOf = (text: string) =>
    `sha256:${new Bun.CryptoHasher("sha256").update(text).digest("hex")}`;
  const fakes = {
    bun: ":",
    kind: `case "$1" in
  load) echo "load says why" >&2; exit "\${LOAD_EXIT:-0}" ;;
  get) for n in $NODES; do echo "$n"; done ;;
esac`,
    docker: `echo "$*" >>"$FAKE/docker-calls"
case "$*" in
  *"images ls"*) printf 'REF TYPE DIGEST\\nimage manifest %s\\n' "$(cat "$FAKE/$2")" ;;
esac`,
  };

  function build(
    nodes: Record<string, string>,
    env: Record<string, string> = {},
    dockerfile = "ARG BUN_IMAGE=bun\n",
  ) {
    const dir = mkdtempSync(join(tmpdir(), "pod-worker-image-"));
    for (const sub of ["bin", "scripts/seat-load", "apps/worker"])
      mkdirSync(join(dir, sub), { recursive: true });
    for (const [name, body] of Object.entries(fakes))
      writeFileSync(join(dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`, {
        mode: 0o755,
      });
    for (const [node, digest] of Object.entries(nodes))
      writeFileSync(join(dir, node), digest);
    writeFileSync(join(dir, "apps/worker/Dockerfile"), dockerfile);
    const copy = join(dir, "scripts/seat-load/pod-worker-image.sh");
    copyFileSync(script.replace("pod-worker.ts", "pod-worker-image.sh"), copy);
    const run = Bun.spawnSync(["bash", copy], {
      env: {
        PATH: `${join(dir, "bin")}:${Bun.env.PATH}`,
        FAKE: dir,
        NODES: Object.keys(nodes).join(" "),
        ...env,
      },
    });
    const calls = join(dir, "docker-calls");
    const result = {
      code: run.exitCode,
      out: run.stdout.toString(),
      err: run.stderr.toString(),
      docker: existsSync(calls) ? readFileSync(calls, "utf8") : "",
    };
    rmSync(dir, { recursive: true, force: true });
    return result;
  }

  test("names the loaded image by digest on every node and prints the values", () => {
    const digest = digestOf("a");
    const run = build({ one: digest, two: digest });
    expect(run.code).toBe(0);
    expect(run.out).toContain(`--set images.worker.digest=${digest}`);
    expect(run.docker).toContain(
      `exec two ctr -n k8s.io images tag --force docker.io/library/werft-pod-worker:measure docker.io/library/werft-pod-worker@${digest}`,
    );
  });

  test.each([
    ["no node", {}, "has no nodes"],
    ["a node with no digest", { one: "" }, "no digest for"],
    [
      "nodes that disagree",
      { one: digestOf("a"), two: digestOf("b") },
      "another node as",
    ],
  ])("%s prints no values", (_name, nodes, error) => {
    const run = build(nodes as Record<string, string>);
    expect(run.code).toBe(1);
    expect(run.err).toContain(error);
    expect(run.out).toBe("");
  });

  test("a failed kind load shows why", () => {
    const run = build({ one: digestOf("a") }, { LOAD_EXIT: "1" });
    expect(run.code).toBe(1);
    expect(run.err).toContain("load says why");
  });

  test("a worker Dockerfile with no Bun image stops before the build", () => {
    const run = build({ one: digestOf("a") }, {}, "FROM scratch\n");
    expect(run.code).toBe(1);
    expect(run.err).toContain("no ARG BUN_IMAGE");
    expect(run.docker).toBe("");
  });
});
