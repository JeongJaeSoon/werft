/**
 * The control plane under N workers with no worker container: the real
 * scheduler pass, the real worker routes over HTTP, the real egress proxy
 * in front of them and one throwaway PostgreSQL, in this process; the fake
 * workers in `--worker-procs` child processes (one per 200 sessions by
 * default), whose event loops it reports. Each fake
 * worker holds `--conns` keep-alive connections of its own to the proxy and
 * speaks the worker protocol a real one does: bootstrap claim, a heartbeat
 * every 2 s for as long as it holds the session, a pending-control poll every
 * second while a turn runs, next-input long polls, finalize.
 *
 * `--sessions` sessions stay open: each brings `--turns` inputs at once, and
 * when its last turn ends it is closed and a new one opens, so the scheduler
 * launches at about sessions / (turns × turn-sec) a second.
 *
 * `--backend fake` launches in memory. `--backend kubernetes` launches real
 * Pods, nonce Secrets and PVCs through the Kubernetes backend into the
 * cluster KUBECONFIG names (scripts/seat-load/kwok-up.sh makes one with
 * fake nodes), the fake worker claims once the Pod is Running, and its Pod is
 * marked Succeeded when it exits. A current context whose cluster is not a
 * werft-scale- one stops the run before it sends the cluster anything.
 *
 *   BENCH_ADMIN_URL=<server url> bun run scripts/seat-load/fake-workers.ts --out <file> \
 *     [--sessions 100] [--slots N] [--turns 3] [--turn-sec 60] [--duration 300] \
 *     [--conns 2] [--api-pool 10] [--proxy-connections 256] [--backend fake|kubernetes] \
 *     [--worker-procs N] [--idle-sec 120]
 *
 * What it leaves out, by design: worker events, checkpoints (every turn ends
 * with none) and the engine's own model calls through the credential route.
 */
import { writeFile } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import type { WorkerScope } from "@werft-ai/contracts";
import {
  createPostgresSchedulerStore,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "@werft-ai/db";
import { insertDecisionModel } from "@werft-ai/db/testing/decision-model";
import {
  fixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "@werft-ai/db/testing/spec-pins";
import {
  KubernetesBackend,
  KubernetesClient,
  kubernetesConfigFromEnv,
  kubernetesConnectionFromEnv,
} from "@werft-ai/execution-kubernetes";
import { createLogger } from "@werft-ai/observability";
import {
  createWorkerGateway,
  DEFAULT_LEASE_TTL_MS,
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  type LaunchIntent,
  runScheduler,
  type SessionCatalog,
} from "@werft-ai/platform";
import { createTempDatabase } from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createApiApp } from "../../apps/control-host/src/api/app.ts";
import { registerWorkerRoutes } from "../../apps/control-host/src/api/routes/workers/worker.ts";
import { PostgresSessionNotifier } from "../../apps/control-host/src/api/session-notifier.ts";
import { startEgressProxy } from "../../apps/egress-proxy/src/proxy.ts";
import * as schema from "../../packages/db/src/schema.ts";
import { createPostgresSessionUnitOfWork } from "../../packages/db/src/sessions/postgres-unit-of-work.ts";
import { scaleClusterRefusal } from "./scale-cluster.ts";

const args = new Map<string, string>();
for (let i = 2; i < Bun.argv.length; i += 2)
  args.set(Bun.argv[i] ?? "", Bun.argv[i + 1] ?? "");
// The run spawns itself with `--role workers`: fake workers live in child
// processes, as workers are containers of their own, so their load is not
// carried by the event loop of the control plane under measure.
const ROLE = args.get("--role") ?? "run";
const adminUrl = process.env.BENCH_ADMIN_URL ?? "";
const outPath = args.get("--out") ?? "";
if (ROLE === "run" && (!adminUrl || !outPath))
  throw new Error(
    "usage: BENCH_ADMIN_URL=<url> fake-workers.ts --out <file> ...",
  );
const SESSIONS = Number(args.get("--sessions") ?? 100);
const SLOTS = Number(args.get("--slots") ?? SESSIONS);
const TURNS = Number(args.get("--turns") ?? 3);
const TURN_SEC = Number(args.get("--turn-sec") ?? 60);
const DURATION = Number(args.get("--duration") ?? 300);
const CONNS = Math.max(1, Number(args.get("--conns") ?? 2));
const API_POOL = Number(args.get("--api-pool") ?? 10);
const PROXY_CONNECTIONS = Number(args.get("--proxy-connections") ?? 256);
const IDLE_SEC = Number(args.get("--idle-sec") ?? 120);
const BACKEND = args.get("--backend") ?? "fake";
if (ROLE === "run" && BACKEND === "kubernetes") {
  const refusal = await scaleClusterRefusal(process.env);
  if (refusal) {
    console.error(`[fake-workers] ${refusal}`);
    process.exit(2);
  }
}
const WORKER_PROCS = Number(
  args.get("--worker-procs") ?? Math.ceil(SESSIONS / 200),
);
const HEARTBEAT_MS = 2_000;
const POLL_MS = 1_000;
const NEXT_INPUT_WAIT_MS = 20_000;
const API_HOST = "api.werft-scale.invalid";
// A digest reference, which the Kubernetes backend requires; nothing pulls it.
const WORKER_IMAGE = `registry.invalid/worker@sha256:${new Bun.CryptoHasher("sha256").update("fake-worker").digest("hex")}`;
const log = (...parts: unknown[]) => console.error("[fake-workers]", ...parts);
const silent = createLogger({ level: "error" });

const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "bench-provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: [TEST_MODEL],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});
const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };
const RESOURCES = {
  cpus: 1,
  memoryBytes: 4_608 * 1024 * 1024,
  pidsLimit: 1024,
};

// ---------------------------------------------------------------- measures
const latencies = new Map<string, number[]>();
const statuses = new Map<string, number>();
const counters = {
  proxy_503: 0,
  heartbeat_failed: 0,
  heartbeat_late_over_4s: 0,
  connection_errors: 0,
  claims: 0,
  claim_failed: 0,
  turns_finalized: 0,
  finalize_failed: 0,
  lease_lost: 0,
  sessions_opened: 0,
  sessions_closed: 0,
  launches: 0,
  launch_failed: 0,
  workers_exited_idle: 0,
  workers_terminated: 0,
};
const startDelays: number[] = [];
const launchDelays: number[] = [];
const passes: { ms: number; launched: number; at: number }[] = [];
const launchTimes: number[] = [];
const bump = (key: string) => statuses.set(key, (statuses.get(key) ?? 0) + 1);
const record = (route: string, ms: number) => {
  const list = latencies.get(route) ?? [];
  list.push(ms);
  latencies.set(route, list);
};
const q = (values: number[], p: number) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const v =
    sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)];
  return v === undefined ? null : Number(v.toFixed(1));
};
const dist = (values: number[]) => ({
  n: values.length,
  p50: q(values, 0.5),
  p95: q(values, 0.95),
  p99: q(values, 0.99),
  max: values.length ? Number(Math.max(...values).toFixed(1)) : null,
});
// How late a 100 ms timer fires: a busy event loop delays every reply.
const loopLag: number[] = [];
let lagLast = performance.now();
const lagTimer = setInterval(() => {
  const now = performance.now();
  loopLag.push(Math.max(0, now - lagLast - 100));
  lagLast = now;
}, 100);
const lognormal = (median: number, sigma: number) => {
  const u = 1 - Math.random();
  const v = Math.random();
  const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  return Math.min(median * Math.exp(sigma * z), median * 10);
};

// --------------------------------------------- one keep-alive HTTP/1.1 link
type Reply = { status: number; body: string };
class Link {
  private socket: Awaited<ReturnType<typeof Bun.connect>> | null = null;
  private buffer = "";
  private waiting: ((r: Reply | Error) => void) | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly proxyPort: number,
    private readonly apiPort: number,
  ) {}

  close() {
    this.socket?.end();
    this.socket = null;
  }

  post(path: string, token: string, body: unknown): Promise<Reply> {
    const next = this.chain.then(() => this.send(path, token, body));
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async open() {
    this.buffer = "";
    this.socket = await Bun.connect({
      hostname: "127.0.0.1",
      port: this.proxyPort,
      socket: {
        data: (_s, chunk) => {
          this.buffer += chunk.toString("latin1");
          this.drain();
        },
        close: () => {
          this.socket = null;
          this.waiting?.(new Error("connection closed"));
          this.waiting = null;
        },
        error: () => {
          this.socket = null;
          this.waiting?.(new Error("connection error"));
          this.waiting = null;
        },
      },
    });
  }

  private drain() {
    const end = this.buffer.indexOf("\r\n\r\n");
    if (end < 0 || this.waiting === null) return;
    const head = this.buffer.slice(0, end);
    const status = Number(head.split(" ")[1]);
    const length = Number(/content-length:\s*(\d+)/i.exec(head)?.[1] ?? 0);
    const bytes = Buffer.from(this.buffer.slice(end + 4), "latin1");
    if (bytes.length < length) return;
    const body = bytes.subarray(0, length).toString("utf8");
    this.buffer = bytes.subarray(length).toString("latin1");
    const done = this.waiting;
    this.waiting = null;
    done({ status, body });
    if (/connection:\s*close/i.test(head)) this.close();
  }

  private async send(path: string, token: string, body: unknown) {
    if (this.socket === null) await this.open();
    const payload = Buffer.from(JSON.stringify(body));
    const target = `${API_HOST}:${this.apiPort}`;
    const head =
      `POST http://${target}/internal/worker${path} HTTP/1.1\r\n` +
      `Host: ${target}\r\nContent-Type: application/json\r\n` +
      `Authorization: Bearer ${token}\r\nContent-Length: ${payload.length}\r\n\r\n`;
    return await new Promise<Reply>((resolve, reject) => {
      this.waiting = (r) => (r instanceof Error ? reject(r) : resolve(r));
      this.socket?.write(Buffer.concat([Buffer.from(head), payload]));
    });
  }
}

// ------------------------------------------------------------- fake worker
type Launch = {
  intent: LaunchIntent;
  nonce: string;
  ensuredAt: number;
  providerRef: string;
};
/** What a worker process is handed: plain values, sent between processes. */
type WorkerLaunch = {
  key: string;
  executionId: string;
  generation: number;
  sessionId: string;
  nonce: string;
  turnsLeft: number;
};
type WorkerHooks = {
  claimed(sessionId: string): void;
  finalized(sessionId: string): void;
  done(sessionId: string): void;
};
type ToWorkers =
  | { type: "start"; launch: WorkerLaunch }
  | { type: "kill"; key: string }
  | { type: "snapshot" }
  | { type: "stop" };
type FromWorkers =
  | { type: "ready" }
  | { type: "claimed" | "finalized" | "done"; sessionId: string }
  | { type: "exited"; key: string }
  | {
      type: "snapshot";
      counters: typeof counters;
      statuses: Record<string, number>;
      latencies: Record<string, number[]>;
      loopLag: number[];
    };
const kube = {
  nodes: 0,
  node_read_ms: [] as number[],
  pod_list_ms: [] as number[],
  scheduled_ms: [] as number[],
  running_ms: [] as number[],
  not_running_max: 0,
};
const acceptedAt = new Map<string, number>();
const remaining = new Map<string, number>();
let stopping = false;

class FakeWorker {
  stopped = false;
  private readonly links: Link[];
  private turnsLeft: number;
  constructor(
    private readonly launch: WorkerLaunch,
    proxyPort: number,
    apiPort: number,
    private readonly hooks: WorkerHooks,
  ) {
    this.turnsLeft = launch.turnsLeft;
    this.links = Array.from(
      { length: CONNS },
      () => new Link(proxyPort, apiPort),
    );
  }

  // Claim and next-input on the first link, the heartbeat on the second and
  // the poll on the third, folded onto fewer links when --conns is smaller.
  private link(role: 0 | 1 | 2) {
    return this.links[Math.min(role, this.links.length - 1)] as Link;
  }

  stop() {
    this.stopped = true;
    for (const link of this.links) link.close();
  }

  private async call(
    role: 0 | 1 | 2,
    path: string,
    token: string,
    body: unknown,
  ) {
    const t = performance.now();
    try {
      const reply = await this.link(role).post(path, token, body);
      record(path, performance.now() - t);
      bump(`${path} ${reply.status}`);
      if (reply.status === 503) counters.proxy_503 += 1;
      // A proxy refusal says why in a line of plain text; an API error is
      // its error envelope. Both name a cause, never a credential.
      if (reply.status >= 500)
        bump(`reason ${reply.status} ${reply.body.slice(0, 60)}`);
      return reply;
    } catch (error) {
      counters.connection_errors += 1;
      bump(`${path} error`);
      throw error;
    }
  }

  async run() {
    const { executionId, generation, sessionId, nonce } = this.launch;
    let claimed: Record<string, unknown>;
    try {
      const reply = await this.call(0, "/bootstrap-claim", nonce, {
        execution_id: executionId,
        execution_generation: generation,
        credential: { kind: "launch_nonce", nonce },
      });
      if (reply.status !== 200) throw new Error(`claim ${reply.status}`);
      claimed = JSON.parse(reply.body);
    } catch {
      counters.claim_failed += 1;
      return this.stop();
    }
    counters.claims += 1;
    this.hooks.claimed(sessionId);
    const token = String(claimed.session_credential);
    const scope: WorkerScope = {
      session_id: String(claimed.session_id),
      turn_id: null,
      attempt_id: String(claimed.attempt_id),
      lease_epoch: Number(claimed.lease_epoch),
      execution_generation: Number(claimed.execution_generation),
      auth_revision: Number(claimed.auth_revision),
    };
    let lastBeat = performance.now();
    const beats = (async () => {
      while (!this.stopped) {
        await Bun.sleep(HEARTBEAT_MS);
        if (this.stopped) break;
        try {
          const reply = await this.call(1, "/heartbeat", token, {
            ...scope,
            attempt_state: "running",
          });
          if (reply.status !== 200) {
            counters.heartbeat_failed += 1;
            if (reply.status === 409 || reply.status === 401) {
              counters.lease_lost += 1;
              return this.stop();
            }
            continue;
          }
          const now = performance.now();
          if (now - lastBeat > 2 * HEARTBEAT_MS)
            counters.heartbeat_late_over_4s += 1;
          lastBeat = now;
        } catch {
          if (!this.stopped) counters.heartbeat_failed += 1;
        }
      }
    })();
    let idleSince = performance.now();
    while (!this.stopped && !stopping) {
      let next: Record<string, unknown>;
      try {
        const reply = await this.call(0, "/next-input", token, {
          ...scope,
          turn_id: null,
          wait_ms: NEXT_INPUT_WAIT_MS,
        });
        if (reply.status !== 200) {
          if (reply.status === 409 || reply.status === 401)
            counters.lease_lost += 1;
          break;
        }
        next = JSON.parse(reply.body);
      } catch {
        break;
      }
      if (next.draining === true) break;
      const input = next.input as { turn_id: string } | null;
      if (input === null) {
        if (performance.now() - idleSince > IDLE_SEC * 1000) {
          counters.workers_exited_idle += 1;
          break;
        }
        continue;
      }
      const turnScope = { ...scope, turn_id: input.turn_id };
      let turning = true;
      const polls = (async () => {
        while (!this.stopped && turning) {
          await Bun.sleep(POLL_MS);
          if (this.stopped || !turning) break;
          await this.call(2, "/pending-control", token, {
            ...turnScope,
            answers_after: 0,
          }).catch(() => undefined);
        }
      })();
      const turnEnds = performance.now() + lognormal(TURN_SEC, 0.6) * 1000;
      while (!this.stopped && performance.now() < turnEnds)
        await Bun.sleep(250);
      turning = false;
      await polls;
      if (this.stopped) break;
      try {
        const reply = await this.call(0, "/finalize", token, {
          ...turnScope,
          finalize_key: crypto.randomUUID(),
          final_source_sequence: 0,
          terminal: {
            status: "completed",
            reason: null,
            result: { text: "done" },
            usage: null,
          },
          checkpoint: null,
        });
        if (reply.status !== 200) throw new Error(`finalize ${reply.status}`);
        counters.turns_finalized += 1;
      } catch {
        counters.finalize_failed += 1;
        break;
      }
      idleSince = performance.now();
      this.turnsLeft -= 1;
      this.hooks.finalized(sessionId);
      // The session is done with: its worker gives the slot back now rather
      // than idling until the scheduler asks for it.
      if (this.turnsLeft <= 0) {
        this.hooks.done(sessionId);
        break;
      }
    }
    if (!this.stopped) {
      await this.call(0, "/release", token, {
        ...scope,
        reason: "fake worker done",
      }).catch(() => undefined);
    }
    this.stop();
    await beats;
  }
}

// ---------------------------------------------------------------- backends
/** Records each launch's nonce and hands it to a fake worker. */
function launching(
  inner: ExecutionBackend,
  start: (launch: Launch) => void,
): ExecutionBackend {
  const wrapped: ExecutionBackend = {
    kind: inner.kind,
    capabilities: () => inner.capabilities(),
    resolveImage: (reference) => inner.resolveImage(reference),
    inspect: (ref) => inner.inspect(ref),
    listManaged: () => inner.listManaged(),
    terminate: (ref, options) => inner.terminate(ref, options),
    async ensureExecution(intent) {
      const ensuredAt = performance.now();
      let nonce = "";
      const result = await inner
        .ensureExecution({
          ...intent,
          issueBootstrapNonce: async () => {
            nonce = await intent.issueBootstrapNonce();
            return nonce;
          },
        })
        .catch((error: unknown) => {
          // The scheduler logs it to a silent logger; the run must show it.
          counters.launch_failed += 1;
          if (counters.launch_failed <= 3) log("launch", String(error));
          throw error;
        });
      if (result.created && nonce !== "") {
        counters.launches += 1;
        launchTimes.push(performance.now());
        const accepted = acceptedAt.get(intent.sessionId);
        if (accepted !== undefined)
          launchDelays.push(performance.now() - accepted);
        start({ intent, nonce, ensuredAt, providerRef: result.providerRef });
      }
      return result;
    },
  };
  if (inner.assertReplaceable)
    wrapped.assertReplaceable = (intent) =>
      inner.assertReplaceable?.(intent) ?? Promise.resolve();
  return wrapped;
}

class MemoryBackend implements ExecutionBackend {
  readonly kind = "local_docker" as const;
  readonly live = new Map<
    string,
    { intent: LaunchIntent; exited?: boolean; kill?: () => void }
  >();
  capabilities() {
    return { suspend: false };
  }
  async resolveImage(reference: string) {
    return reference;
  }
  async ensureExecution(intent: LaunchIntent): Promise<EnsureExecutionResult> {
    const key = `${intent.executionId}#${intent.generation}`;
    if (this.live.has(key))
      return { created: false, providerRef: key, state: "running" };
    await intent.issueBootstrapNonce();
    this.live.set(key, { intent });
    return { created: true, providerRef: key, state: "running" };
  }
  async inspect(ref: ExecutionRef): Promise<ExecutionObservation> {
    const key = `${ref.executionId}#${ref.generation}`;
    const live = this.live.get(key);
    const running = live !== undefined && live.exited !== true;
    return running
      ? {
          found: true,
          observedAt: new Date(),
          providerRef: key,
          state: "running",
        }
      : live !== undefined
        ? {
            found: true,
            observedAt: new Date(),
            providerRef: key,
            state: "terminated",
          }
        : {
            found: false,
            observedAt: new Date(),
            providerRef: null,
            state: "unknown",
          };
  }
  async listManaged() {
    return [...this.live.entries()].map(([key, { intent, exited }]) => ({
      executionId: intent.executionId,
      generation: intent.generation,
      providerRef: key,
      sessionId: intent.sessionId,
      state: exited === true ? ("terminated" as const) : ("running" as const),
    }));
  }
  async terminate(ref: ExecutionRef) {
    const key = `${ref.executionId}#${ref.generation}`;
    const live = this.live.get(key);
    if (!live) return { outcome: "absent" as const };
    if (live.kill && live.exited !== true) {
      counters.workers_terminated += 1;
      live.kill();
    }
    this.live.delete(key);
    return { outcome: "terminated" as const, providerRef: key };
  }
}

// --------------------------------------------------------- worker process
if (ROLE === "workers") {
  const proxyPort = Number(args.get("--proxy-port"));
  const apiPort = Number(args.get("--api-port"));
  const send = (message: FromWorkers) => process.send?.(message);
  const live = new Map<string, FakeWorker>();
  const hooks = (type: "claimed" | "finalized" | "done") => (s: string) =>
    send({ type, sessionId: s });
  process.on("message", (message: ToWorkers) => {
    if (message.type === "start") {
      const { key } = message.launch;
      const worker = new FakeWorker(message.launch, proxyPort, apiPort, {
        claimed: hooks("claimed"),
        finalized: hooks("finalized"),
        done: hooks("done"),
      });
      live.set(key, worker);
      void worker
        .run()
        .catch(() => undefined)
        .finally(() => {
          live.delete(key);
          if (!stopping) send({ type: "exited", key });
        });
    } else if (message.type === "kill") {
      live.get(message.key)?.stop();
    } else if (message.type === "snapshot") {
      send({
        type: "snapshot",
        counters,
        statuses: Object.fromEntries(statuses),
        latencies: Object.fromEntries(latencies),
        loopLag,
      });
    } else {
      stopping = true;
      for (const worker of live.values()) worker.stop();
      setTimeout(() => process.exit(0), 200);
    }
  });
  send({ type: "ready" });
  await new Promise(() => {});
}

// -------------------------------------------------------------------- run
const database = await createTempDatabase({ adminUrl, prefix: "fakeworkers" });
const apiPool = new Pool({ connectionString: database.url, max: API_POOL });
const schedulerPool = new Pool({ connectionString: database.url, max: 4 });
const benchPool = new Pool({ connectionString: database.url, max: 8 });
const apiDb = drizzle(apiPool, { schema });
const schedulerDb = drizzle(schedulerPool, { schema });
const benchDb = drizzle(benchPool, { schema });
const notifier = new PostgresSessionNotifier(database.url, silent);
let proxy: { port: number; stop(): void } | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
const children: ReturnType<typeof Bun.spawn>[] = [];
let onChild = (_message: FromWorkers) => {};
try {
  await insertDecisionModel(benchDb);
  const releaseId = await fixtureRelease(benchDb);
  void notifier.start();
  const gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(apiDb),
    pending: createPostgresWorkerPendingStore(apiDb),
    catalog: CATALOG,
    wakeup: notifier,
    checkpoints: { verify: async () => ({ status: "verified" }) },
    options: {
      sessionBudget: { costUsd: 1_000_000, tokens: null },
      leaseTtlMs: DEFAULT_LEASE_TTL_MS,
    },
  });
  const app = createApiApp({
    authMode: "api-key",
    logger: silent,
    registerInternalRoutes: (router) => registerWorkerRoutes(router, gateway),
  });
  // As apps/control-host/src/api/listeners.ts serves it: the internal routes
  // stop Bun's idle clock, without which a slow answer is cut at 10 s.
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, bun) =>
      app.fetch(request, {
        setIdleTimeout: (seconds: number) => bun.timeout(request, seconds),
        clientAddress: bun.requestIP(request)?.address ?? "127.0.0.1",
      }),
  });
  const apiPort = Number(server.port);
  proxy = await startEgressProxy({
    hostname: "127.0.0.1",
    port: 0,
    logger: { debug() {}, info() {}, warn() {}, error() {} } as never,
    policy: { allow: [], allowPrivate: [{ host: API_HOST, port: apiPort }] },
    // Every fake worker dials from 127.0.0.1; a real one has an address of
    // its own, so the per-client count would only measure this harness.
    maxConnectionsPerClient: Number.MAX_SAFE_INTEGER,
    maxConnections: PROXY_CONNECTIONS,
    selfAddresses: () => [],
    resolve: async (host) => (host === API_HOST ? ["127.0.0.1"] : []),
  });
  const proxyPort = proxy.port;
  let ready = 0;
  for (let i = 0; i < WORKER_PROCS; i += 1)
    children.push(
      Bun.spawn({
        cmd: [
          process.execPath,
          import.meta.path,
          ...["--role", "workers", "--proxy-port", String(proxyPort)],
          ...["--api-port", String(apiPort), "--conns", String(CONNS)],
          ...["--turn-sec", String(TURN_SEC), "--idle-sec", String(IDLE_SEC)],
        ],
        stdio: ["ignore", "inherit", "inherit"],
        ipc: (message: FromWorkers) => {
          if (message.type === "ready") ready += 1;
          else onChild(message);
        },
      }),
    );
  const readyBy = performance.now() + 30_000;
  while (ready < WORKER_PROCS) {
    if (performance.now() > readyBy)
      throw new Error(`${ready} of ${WORKER_PROCS} worker processes started`);
    await Bun.sleep(50);
  }

  const work = createPostgresSessionUnitOfWork(benchDb);
  const owners = Array.from(
    { length: Math.max(1, Math.floor(SESSIONS / 8)) },
    () => crypto.randomUUID(),
  );
  let ownerCursor = 0;
  const openSession = async () => {
    const ownerId = owners[ownerCursor++ % owners.length] ?? "";
    const accepted = await work.acceptInputAtomic({
      limits: LIMITS,
      principal: { ownerId },
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      agentReleaseId: releaseId,
      model: TEST_MODEL,
      repository: {
        id: "sample-app",
        url: "https://example.invalid/app.git",
        branch: "main",
      },
      message: "fake worker input",
    });
    if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
    const sessionId = accepted.response.session_id;
    for (let k = 1; k < TURNS; k += 1)
      await work.appendInputAtomic({
        limits: LIMITS,
        principal: { ownerId },
        sessionId,
        idempotencyKey: crypto.randomUUID(),
        payloadHash: crypto.randomUUID(),
        message: "fake worker input",
      });
    acceptedAt.set(sessionId, performance.now());
    remaining.set(sessionId, TURNS);
    counters.sessions_opened += 1;
  };
  const onSessionDone = (sessionId: string) => {
    counters.sessions_closed += 1;
    acceptedAt.delete(sessionId);
    remaining.delete(sessionId);
    if (!stopping) void openSession().catch((e) => log("open", String(e)));
  };

  const memory = new MemoryBackend();
  let exited = async (_launch: Launch) => {};
  // Keyed by providerRef, which is the memory backend's own key too.
  const started = new Map<string, Launch>();
  let nextChild = 0;
  const startWorker = (launch: Launch) => {
    const key = launch.providerRef;
    const child = children[nextChild++ % children.length];
    started.set(key, launch);
    const live = memory.live.get(key);
    if (live) live.kill = () => child?.send({ type: "kill", key });
    const { intent, nonce } = launch;
    child?.send({
      type: "start",
      launch: {
        key,
        executionId: intent.executionId,
        generation: intent.generation,
        sessionId: intent.sessionId,
        nonce,
        turnsLeft: remaining.get(intent.sessionId) ?? TURNS,
      },
    } satisfies ToWorkers);
  };
  const snapshots: Extract<FromWorkers, { type: "snapshot" }>[] = [];
  onChild = (message) => {
    if (message.type === "claimed") {
      const accepted = acceptedAt.get(message.sessionId);
      if (accepted !== undefined)
        startDelays.push(performance.now() - accepted);
    } else if (message.type === "finalized") {
      const left = remaining.get(message.sessionId);
      if (left !== undefined) remaining.set(message.sessionId, left - 1);
    } else if (message.type === "done") {
      onSessionDone(message.sessionId);
    } else if (message.type === "exited") {
      const launch = started.get(message.key);
      started.delete(message.key);
      const live = memory.live.get(message.key);
      if (live) live.exited = true;
      if (launch && !stopping)
        void exited(launch).catch((e) => log("exit", String(e)));
    } else if (message.type === "snapshot") {
      snapshots.push(message);
    }
  };
  let inner: ExecutionBackend = memory;
  let start = startWorker;
  let watchPods = async () => {};
  if (BACKEND === "kubernetes") {
    const environment = {
      ...process.env,
      WORKER_GATEWAY_URL: `http://${API_HOST}:${apiPort}`,
    };
    const config = kubernetesConfigFromEnv(environment);
    const client = new KubernetesClient(
      await kubernetesConnectionFromEnv(environment),
      {
        timeoutMs: config.requestTimeoutMs,
      },
    );
    inner = new KubernetesBackend(config, client, async () => ["10.96.0.50"]);
    for (let i = 0; i < 5; i += 1) {
      const t = performance.now();
      const nodes = await client.listNodes(config.nodeSelector);
      kube.node_read_ms.push(performance.now() - t);
      kube.nodes = nodes.length;
    }
    // A worker starts once its Pod is Running, as a container would.
    const waiting = new Map<string, { launch: Launch; scheduled: boolean }>();
    const podNames = new Map<string, string>();
    start = (launch) =>
      waiting.set(launch.providerRef, { launch, scheduled: false });
    // KWOK keeps a Pod Running; a worker's container ends when it exits.
    exited = async (launch) => {
      const name = podNames.get(launch.providerRef);
      if (!name) return;
      podNames.delete(launch.providerRef);
      const path = `/api/v1/namespaces/${config.namespace}/pods/${name}`;
      const pod = await client.request<{ status?: Record<string, unknown> }>(
        "GET",
        path,
        { absent: true },
      );
      if (!pod) return;
      pod.status = { ...pod.status, phase: "Succeeded" };
      await client.request("PUT", `${path}/status`, { body: pod });
    };
    watchPods = async () => {
      while (!stopping) {
        const t = performance.now();
        const pods = await client
          .list(config.namespace, "pods")
          .catch(() => []);
        kube.pod_list_ms.push(performance.now() - t);
        for (const pod of pods) {
          const held = waiting.get(pod.metadata.uid ?? "");
          if (!held) continue;
          const since = performance.now() - held.launch.ensuredAt;
          if (!held.scheduled && pod.spec.nodeName) {
            held.scheduled = true;
            kube.scheduled_ms.push(since);
          }
          if (pod.status?.phase === "Running") {
            kube.running_ms.push(since);
            waiting.delete(pod.metadata.uid ?? "");
            podNames.set(held.launch.providerRef, pod.metadata.name);
            startWorker(held.launch);
          }
        }
        kube.not_running_max = Math.max(kube.not_running_max, waiting.size);
        await Bun.sleep(1000);
      }
    };
  }
  const backend = launching(inner, start);
  const store = createPostgresSchedulerStore(schedulerDb, {
    connectForLock: () => schedulerPool.connect(),
    sessionBudget: { costUsd: Number.POSITIVE_INFINITY, tokens: null },
  });

  // DB pool waits and lock waits, every 50 ms.
  const poolWaits = {
    api_max: 0,
    api_samples_waiting: 0,
    scheduler_max: 0,
    samples: 0,
  };
  let lockMax = 0;
  let lockSamples = 0;
  const lockWaiters = new Map<string, number>();
  let sampling = true;
  const sampler = (async () => {
    const client = await benchPool.connect();
    try {
      while (sampling) {
        poolWaits.samples += 1;
        poolWaits.api_max = Math.max(poolWaits.api_max, apiPool.waitingCount);
        if (apiPool.waitingCount > 0) poolWaits.api_samples_waiting += 1;
        poolWaits.scheduler_max = Math.max(
          poolWaits.scheduler_max,
          schedulerPool.waitingCount,
        );
        // The statement's opening words only: its text has placeholders, and
        // the values are not read.
        const r = await client.query(
          `select wait_event, regexp_replace(left(query, 90), '\\s+', ' ', 'g') q
           from pg_stat_activity
           where datname = current_database() and wait_event_type = 'Lock'`,
        );
        const n = r.rows.length;
        lockMax = Math.max(lockMax, n);
        if (n > 0) lockSamples += 1;
        for (const row of r.rows) {
          const key = `${row.wait_event}: ${row.q}`;
          lockWaiters.set(key, (lockWaiters.get(key) ?? 0) + 1);
        }
        await Bun.sleep(50);
      }
    } finally {
      client.release();
    }
  })();

  const seedStarted = performance.now();
  const pending: Promise<void>[] = [];
  for (let i = 0; i < SESSIONS; i += 1) {
    pending.push(openSession());
    if (pending.length >= 16) await Promise.all(pending.splice(0));
  }
  await Promise.all(pending);
  log(
    `opened ${SESSIONS} sessions in ${Math.round(performance.now() - seedStarted)} ms`,
  );

  const podWatch = watchPods();
  const startedAt = performance.now();
  const until = startedAt + DURATION * 1000;
  while (performance.now() < until) {
    const before = counters.launches;
    const t = performance.now();
    try {
      await runScheduler({
        backend,
        image: WORKER_IMAGE,
        logger: silent,
        resources: RESOURCES,
        slotLimit: SLOTS,
        store,
      });
    } catch (error) {
      log("pass", String(error).slice(0, 300));
    }
    passes.push({
      ms: performance.now() - t,
      launched: counters.launches - before,
      at: (t - startedAt) / 1000,
    });
    await Bun.sleep(counters.launches > before ? 0 : 1000);
  }
  stopping = true;
  sampling = false;
  await Promise.all([sampler, podWatch]);
  // Taken before the workers stop: what their cut connections log is the
  // harness ending, not the run.
  for (const child of children) child.send({ type: "snapshot" });
  const snapshotBy = performance.now() + 30_000;
  while (snapshots.length < children.length && performance.now() < snapshotBy)
    await Bun.sleep(50);
  const finalCounters = { ...counters };
  const finalStatuses = new Map<string, number>();
  const allLatencies = new Map<string, number[]>();
  const workerLag: number[] = [];
  for (const snapshot of snapshots) {
    for (const [key, n] of Object.entries(snapshot.counters))
      finalCounters[key as keyof typeof counters] += n;
    for (const [key, n] of Object.entries(snapshot.statuses))
      finalStatuses.set(key, (finalStatuses.get(key) ?? 0) + n);
    for (const [route, values] of Object.entries(snapshot.latencies))
      allLatencies.set(route, [...(allLatencies.get(route) ?? []), ...values]);
    workerLag.push(...snapshot.loopLag);
  }
  const finalLatencies = Object.fromEntries(
    [...allLatencies.entries()].map(([r, v]) => [r, dist(v)]),
  );
  for (const child of children) child.send({ type: "stop" });

  // Launch rate per 10 s window after the first one.
  const windows = new Map<number, number>();
  for (const at of launchTimes) {
    const w = Math.floor((at - startedAt) / 10_000);
    windows.set(w, (windows.get(w) ?? 0) + 1);
  }
  const perWindow = [...windows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([w, n]) => ({ from_sec: w * 10, per_sec: n / 10 }));
  const counts = await benchPool.query(
    `select status, count(*)::int n from turns group by status order by status`,
  );
  const unclaimed = await benchPool.query(
    `select count(*)::int n from unassigned_sessions`,
  );
  const result = {
    source: "real",
    kind: "fake-workers",
    git_sha: Bun.spawnSync(["git", "rev-parse", "HEAD"])
      .stdout.toString()
      .trim(),
    generated_at: new Date().toISOString(),
    machine: {
      cpus: cpus().length,
      memory_gib: Math.round(totalmem() / 2 ** 30),
      load_at_end: Bun.spawnSync(["sysctl", "-n", "vm.loadavg"])
        .stdout.toString()
        .trim(),
      postgres: (await benchPool.query("show server_version")).rows[0]
        ?.server_version,
    },
    params: {
      backend: BACKEND,
      sessions: SESSIONS,
      slots: SLOTS,
      turns: TURNS,
      turn_sec: TURN_SEC,
      duration_sec: DURATION,
      conns_per_worker: CONNS,
      api_pool: API_POOL,
      proxy_connections: PROXY_CONNECTIONS,
      idle_sec: IDLE_SEC,
      worker_procs: WORKER_PROCS,
    },
    counters: finalCounters,
    pass_ms: dist(passes.map((p) => p.ms)),
    pass_ms_after_first_minute: dist(
      passes.filter((p) => p.at >= 60).map((p) => p.ms),
    ),
    passes: passes.length,
    launch_per_sec: {
      overall: Number((counters.launches / DURATION).toFixed(2)),
      peak_10s: Math.max(0, ...perWindow.map((w) => w.per_sec)),
      windows: perWindow,
    },
    start_delay_ms: dist(startDelays),
    launch_delay_ms: dist(launchDelays),
    route_ms: finalLatencies,
    statuses: Object.fromEntries(finalStatuses),
    harness: {
      worker_processes: children.length,
      worker_snapshots: snapshots.length,
      control_plane_loop_lag_ms: dist(loopLag),
      worker_loop_lag_ms: dist(workerLag),
    },
    ...(BACKEND === "kubernetes"
      ? {
          kubernetes: {
            nodes: kube.nodes,
            node_read_ms: dist(kube.node_read_ms),
            pod_list_ms: dist(kube.pod_list_ms),
            create_to_scheduled_ms: dist(kube.scheduled_ms),
            create_to_running_ms: dist(kube.running_ms),
            pods_not_running_max: kube.not_running_max,
          },
        }
      : {}),
    db: {
      pool_waits: poolWaits,
      lock_waits: {
        max_backends: lockMax,
        samples_with_wait: lockSamples,
        top_waiting_statements: [...lockWaiters.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8)
          .map(([statement, samples]) => ({ statement, samples })),
      },
      turns_by_status: Object.fromEntries(
        counts.rows.map((r) => [r.status, r.n]),
      ),
      sessions_waiting_at_end: unclaimed.rows[0]?.n,
    },
  };
  await writeFile(outPath, `${JSON.stringify(result, null, 1)}\n`);
  log(
    JSON.stringify({
      launches: finalCounters.launches,
      claims: finalCounters.claims,
      pass_p95: result.pass_ms.p95,
      launch_per_sec: result.launch_per_sec.overall,
      start_p95: result.start_delay_ms.p95,
      proxy_503: finalCounters.proxy_503,
      heartbeat_failed: finalCounters.heartbeat_failed,
      api_pool_max_waiting: poolWaits.api_max,
    }),
  );
} finally {
  stopping = true;
  clearInterval(lagTimer);
  for (const child of children) child.kill();
  proxy?.stop();
  server?.stop(true);
  await notifier.close();
  await Promise.all([apiPool.end(), schedulerPool.end(), benchPool.end()]);
  await database.drop();
}
