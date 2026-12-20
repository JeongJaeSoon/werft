/**
 * The control plane under N workers with no worker container: the real
 * scheduler pass, the real worker routes over HTTP and one throwaway
 * PostgreSQL in this process, the real egress proxy in front of them in a
 * child process; the fake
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
 *     [--conns 2] [--api-pool 10] [--proxy-connections N] [--backend fake|kubernetes] \
 *     [--worker-procs N] [--idle-sec 120] [--pass-timeout-sec 0] \
 *     [--egress-conns 0] [--queue-room-mib N] [--human-per-sec 0]
 *
 * `--human-per-sec R` adds logged-in people: R requests a second, at an even
 * pace, with a web session cookie straight to the api as the console sends
 * them, through the console's own retrying fetch. Four in five read an open
 * session's detail; the fifth sends a message to a session whose worker has
 * a turn after the current one still to come, with an Idempotency-Key, and
 * that worker is told to take one more turn. Their 503s are counted twice:
 * every one an attempt got, and the ones still the answer after the console's
 * rule sent again, which a person would see.
 *
 * The proxy runs as the product starts it: the worker gateway named, so the
 * workers' calls stand in its control line, and without --proxy-connections
 * the count it takes from its open-file limit. `--egress-conns N` gives
 * each worker N more connections through the forward proxy to a sink that
 * stands for a model or a download, the even ones kept and at rest between
 * a request every ten seconds, the odd ones a download read slowly (50 ms
 * in every 5 s) so the proxy has to hold what the sink sends; with 1 a
 * worker adds one kept connection and no download. With them a
 * run shows the control calls served while other work holds the proxy, the
 * proxy's memory per kept connection, and its queues filling to their room
 * (`--queue-room-mib` sets a smaller one than the product's 2048).
 *
 * A fake worker sends again what a real one sends again: the claim every
 * second until its claim timeout, next-input and finalize (same key) every
 * half second until ownership is lost, and keeps its own lease clock: with
 * no beat accepted for the lease less its safety margin it gives the lease
 * up and leaves, counted as `heartbeat_gap_over_20s`. The proxy runs in a
 * process of its own.
 *
 * The databases are the product's own: the api's pools and commit notices
 * from apps/control-host/src/api (createApiPool, apiDatabases), and each
 * scheduler pass on a pool of its own as the scheduler role opens it
 * (withRoleDatabase). So the api has DEFAULT_POOL_MAX connections, heartbeats
 * on HEARTBEAT_CONNECTIONS of them; `--api-pool` takes only that number.
 *
 * The result JSON, beyond the counters and route latencies:
 *   - pass_phases: per pass, the reconcile (scan_ms) and the fill (fill_ms);
 *     passes_timed_out with --pass-timeout-sec, and the longest run of them.
 *   - db.pool_waits.{api,heartbeat,scheduler}_checkout_ms: time to get a
 *     connection from the pool, n checkouts and the p50/p95 of a uniform
 *     sample; the scheduler's over all its passes' pools.
 *   - db.lock_waits.top_waiting_statements: the top 8 waiting statements,
 *     each with its commonest blockers (state: opening words).
 *   - proxy.rss_by_open_links: proxy RSS by bands of open worker links.
 *   - proxy.listening: the connection count, open-file limit and queue room
 *     the proxy started with. proxy.stood: connections that found a line
 *     full and stood in it, by line, with the longest any stood; control
 *     at 0 is the workers' calls never waiting at the proxy.
 *     proxy.queued_bytes_max and proxy.loop_lag_ms: what its queues held at
 *     most, and how late its 100 ms timer fired.
 *   - egress: the --egress-conns connections' requests, the 503s and cut
 *     connections among them, and the bytes the slow downloads read.
 *   - proxy.refused_503_by_path: the proxy's own 503s (plain text, not the
 *     gateway's envelope) for heartbeat, pending_control, finalize, and the
 *     other routes. A fake worker makes no model or tool calls, so "other"
 *     is the claim, next-input and release.
 *   - api_503_by_route: every 503 a worker call got, per route (method and
 *     path) with the count per response code; humans.received_503_by_route
 *     is the same for a person's requests, retried attempts included.
 *   - db.pool_waits.api_checkout_ms_by_grade: the api pool's waits by the
 *     grade of the request they served (worker-metrics.ts requestGrade);
 *     `none` is a checkout outside any request.
 *   - humans: per kind (read, send) the requests, the 503s received and
 *     left, the requests with no answer, and the time each took with the
 *     console's retries. counters.human_turns_unworked: messages accepted
 *     for a session no worker was left to take.
 * A summary with no samples is { status: "no_data", note: "값 없음" }.
 *
 * What it leaves out, by design: worker events, checkpoints (every turn ends
 * with none) and the engine's own model calls through the credential route.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { writeFile } from "node:fs/promises";
import { cpus, totalmem } from "node:os";
import {
  CSRF_HEADER_NAME,
  CSRF_HEADER_VALUE,
  WEB_SESSION_COOKIE_NAME,
  type WorkerScope,
} from "@werft-ai/contracts";
import {
  createDatabaseAgentAuthority,
  createDatabaseIdentityReader,
  createPostgresDecisionLog,
  createPostgresSchedulerStore,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionShareStore,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  DatabaseIdentityStore,
  memberships,
  users,
  webSessions,
  workspaces,
} from "@werft-ai/db";
import { DEFAULT_POOL_MAX } from "@werft-ai/db/pool";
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
  createAuthorizationPolicy,
  createSessionService,
  createWorkerGateway,
  DEFAULT_LEASE_TTL_MS,
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  LAUNCH_STARTS_AT_ONCE,
  type LaunchIntent,
  runScheduler,
  type SessionCatalog,
} from "@werft-ai/platform";
import { createTempDatabase } from "@werft-ai/testkit/postgres";
import { Pool } from "pg";
import {
  createApiApp,
  isStorageUnavailable,
} from "../../apps/control-host/src/api/app.ts";
import {
  generateWebSessionToken,
  hashWebSessionToken,
} from "../../apps/control-host/src/api/auth.ts";
import { apiDatabases } from "../../apps/control-host/src/api/databases.ts";
import { createApiPool } from "../../apps/control-host/src/api/pool.ts";
import { registerSessionRoutes } from "../../apps/control-host/src/api/routes/sessions/sessions.ts";
import { registerWorkerRoutes } from "../../apps/control-host/src/api/routes/workers/worker.ts";
import { PostgresSessionNotifier } from "../../apps/control-host/src/api/session-notifier.ts";
import { createShutdown } from "../../apps/control-host/src/api/shutdown.ts";
import { withRoleDatabase } from "../../apps/control-host/src/job-database.ts";
import { startEgressProxy } from "../../apps/egress-proxy/src/proxy.ts";
import { Link, SlowDownload } from "./link.ts";
import { scaleClusterRefusal } from "./scale-cluster.ts";
import {
  api503ByRoute,
  api503Key,
  beatWhileLeased,
  countLockWaits,
  dist,
  type Grade,
  HumanLine,
  isProxyRefusal,
  LeaseClock,
  type LockWait,
  lockWaitTable,
  noData,
  type PassMarks,
  passPhases,
  phaseSummary,
  proxy503ByPath,
  Reservoir,
  replyKind,
  requestGrade,
  rssByConnections,
  sendUntilSettled,
  waitSummary,
} from "./worker-metrics.ts";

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
const API_POOL = DEFAULT_POOL_MAX;
if (Number(args.get("--api-pool") ?? API_POOL) !== API_POOL)
  throw new Error(`--api-pool is the product's ${API_POOL}`);
// Unset, the proxy takes its count from its open-file limit, as it ships.
const PROXY_CONNECTIONS = args.has("--proxy-connections")
  ? Number(args.get("--proxy-connections"))
  : null;
const QUEUE_ROOM_MIB = args.has("--queue-room-mib")
  ? Number(args.get("--queue-room-mib"))
  : null;
const EGRESS_CONNS = Math.max(0, Number(args.get("--egress-conns") ?? 0));
const EGRESS_REQUEST_MS = 10_000;
const SLOW_READ = { everyMs: 5_000, forMs: 50 };
const IDLE_SEC = Number(args.get("--idle-sec") ?? 120);
const HUMAN_PER_SEC = Math.max(0, Number(args.get("--human-per-sec") ?? 0));
const READS_PER_SEND = 4;
// The pass loop's own (values.yaml scheduler pass timeout) when set: a pass
// past it is stopped, as the product kills its pass process.
const PASS_TIMEOUT_SEC = Number(args.get("--pass-timeout-sec") ?? 0);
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
// apps/worker/src/worker-host.ts CLAIM_RETRY_MS, GATEWAY_RETRY_MS, and the
// claim timeout (WORKER_TIMEOUTS.claimTimeoutMs) in apps/worker/src/config.ts.
const CLAIM_RETRY_MS = 1_000;
const GATEWAY_RETRY_MS = 500;
const CLAIM_TIMEOUT_MS = 60_000;
const NEXT_INPUT_WAIT_MS = 20_000;
const API_HOST = "api.werft-scale.invalid";
const SINK_HOST = "sink.werft-scale.invalid";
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
const LIMITS = { storageLimitBytes: 1e15 };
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
  link_opens: 0,
  claims: 0,
  claim_failed: 0,
  claim_retries: 0,
  next_input_retries: 0,
  turns_finalized: 0,
  finalize_failed: 0,
  finalize_retries: 0,
  release_failed: 0,
  release_retries: 0,
  lease_lost: 0,
  // The worker gave its lease up: no beat it sent in the last lease less
  // the safety margin (20 s by default) was accepted.
  heartbeat_gap_over_20s: 0,
  sessions_opened: 0,
  sessions_closed: 0,
  launches: 0,
  launch_failed: 0,
  workers_exited_idle: 0,
  workers_terminated: 0,
  // The --egress-conns connections: requests on the kept ones, proxy 503s
  // and cut connections on either kind, bytes the slow downloads read.
  egress_requests: 0,
  egress_refused_503: 0,
  egress_errors: 0,
  egress_download_bytes: 0,
  human_turns_unworked: 0,
};
const startDelays: number[] = [];
const launchDelays: number[] = [];
const passes: {
  ms: number;
  launched: number;
  at: number;
  timedOut: boolean;
  cut: boolean;
  phases: ReturnType<typeof passPhases>;
}[] = [];
const launchTimes: number[] = [];
const bump = (key: string) => statuses.set(key, (statuses.get(key) ?? 0) + 1);
const record = (route: string, ms: number) => {
  const list = latencies.get(route) ?? [];
  list.push(ms);
  latencies.set(route, list);
};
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
  | { type: "more"; sessionId: string }
  | { type: "snapshot" }
  | { type: "stop" };
type FromWorkers =
  | { type: "ready" }
  | { type: "claimed" | "finalized" | "done"; sessionId: string }
  | { type: "exited"; key: string }
  | { type: "links"; open: number }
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
  // Ownership is gone (refused as lost, or the lease given up): nothing
  // more is sent, not even the release.
  private lost = false;
  private lease = new LeaseClock(0, 0);
  private readonly links: Link[];
  // The --egress-conns connections, to the sink: kept ones and downloads.
  private readonly kept: Link[] = [];
  private readonly downloads: SlowDownload[] = [];
  private turnsLeft: number;
  constructor(
    private readonly launch: WorkerLaunch,
    private readonly proxyPort: number,
    apiPort: number,
    private readonly sinkPort: number,
    private readonly hooks: WorkerHooks,
  ) {
    this.turnsLeft = launch.turnsLeft;
    this.links = Array.from(
      { length: CONNS },
      () =>
        new Link(proxyPort, `${API_HOST}:${apiPort}`, () => {
          counters.link_opens += 1;
        }),
    );
  }

  // Claim and next-input on the first link, the heartbeat on the second and
  // the poll on the third, folded onto fewer links when --conns is smaller.
  private link(role: 0 | 1 | 2) {
    return this.links[Math.min(role, this.links.length - 1)] as Link;
  }

  // A stopped worker sends nothing more: what its links had queued is
  // dropped, not sent after it left.
  stop() {
    if (this.stopped) return;
    this.stopped = true;
    for (const link of [...this.links, ...this.kept]) link.shut();
    for (const download of this.downloads.splice(0)) {
      counters.egress_download_bytes += download.received;
      if (download.status === 503) counters.egress_refused_503 += 1;
      else if (download.cut) counters.egress_errors += 1;
      download.stop();
    }
  }

  get sessionId() {
    return this.launch.sessionId;
  }

  /** A person's message was accepted: one more turn before the session ends. */
  moreTurns() {
    this.turnsLeft += 1;
  }

  openLinks() {
    return [...this.links, ...this.kept, ...this.downloads].filter(
      (link) => link.connected,
    ).length;
  }

  /** Bytes the downloads still running have read. */
  downloading() {
    return this.downloads.reduce((sum, d) => sum + d.received, 0);
  }

  // The worker's other traffic through the proxy, for as long as it holds
  // the session: even connections kept and at rest between a small request
  // every ten seconds, odd ones a download read slowly.
  private egress() {
    const target = `${SINK_HOST}:${this.sinkPort}`;
    for (let i = 0; i < EGRESS_CONNS; i += 1) {
      if (i % 2 === 1) {
        const download = new SlowDownload(this.proxyPort, target, SLOW_READ);
        this.downloads.push(download);
        void download.start("/stream").catch(() => {
          counters.egress_errors += 1;
        });
        continue;
      }
      const link = new Link(this.proxyPort, target);
      this.kept.push(link);
      void (async () => {
        while (!this.stopped) {
          const reply = await link.get("/idle").catch(() => null);
          if (this.stopped) break;
          counters.egress_requests += 1;
          if (reply === null) counters.egress_errors += 1;
          else if (reply.status === 503) counters.egress_refused_503 += 1;
          await Bun.sleep(EGRESS_REQUEST_MS);
        }
      })();
    }
  }

  private leaseLeft() {
    return this.lease.left(performance.now());
  }

  private loseOwnership(gaveUp: boolean) {
    if (this.lost || this.stopped) return;
    this.lost = true;
    if (gaveUp) counters.heartbeat_gap_over_20s += 1;
    else counters.lease_lost += 1;
    this.stop();
  }

  private async call(
    role: 0 | 1 | 2,
    path: string,
    token: string,
    body: unknown,
  ) {
    const t = performance.now();
    try {
      const reply = await this.link(role).post(
        `/internal/worker${path}`,
        token,
        body,
      );
      record(path, performance.now() - t);
      bump(`${path} ${reply.status}`);
      if (reply.status === 503) {
        counters.proxy_503 += 1;
        bump(
          `api503 ${api503Key("POST", `/internal/worker${path}`, reply.body)}`,
        );
      }
      if (isProxyRefusal(reply)) bump(`proxy503 ${path}`);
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
    // worker-host.ts `claim`: a retryable failure is sent again a second
    // later until the claim timeout, then the worker leaves.
    const claimBy = performance.now() + CLAIM_TIMEOUT_MS;
    let claimSentAt = 0;
    const claim = await sendUntilSettled(
      () => {
        claimSentAt = performance.now();
        return this.call(0, "/bootstrap-claim", nonce, {
          execution_id: executionId,
          execution_generation: generation,
          credential: { kind: "launch_nonce", nonce },
        });
      },
      {
        intervalMs: CLAIM_RETRY_MS,
        giveUp: () => this.stopped || performance.now() >= claimBy,
        onRetry: () => {
          counters.claim_retries += 1;
        },
      },
    );
    if (claim.kind !== "ok") {
      counters.claim_failed += 1;
      return this.stop();
    }
    const claimed: Record<string, unknown> = JSON.parse(claim.reply.body);
    this.lease = new LeaseClock(
      claimSentAt,
      Number(claimed.lease_remaining_ms ?? DEFAULT_LEASE_TTL_MS),
    );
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
    this.egress();
    let lastBeat = performance.now();
    // apps/worker/src/heartbeat.ts: the lease runs from when the accepted
    // beat went out, and is given up the safety margin before it ends,
    // whether or not a beat is still waiting for its answer.
    const beats = beatWhileLeased({
      intervalMs: HEARTBEAT_MS,
      leaseLeft: () => this.leaseLeft(),
      stopped: () => this.stopped,
      beat: () => {
        const sentAt = performance.now();
        return this.call(1, "/heartbeat", token, {
          ...scope,
          attempt_state: "running",
        }).then(
          (reply) => {
            if (this.stopped) return;
            if (reply.status !== 200) {
              counters.heartbeat_failed += 1;
              if (replyKind(reply) === "lost") this.loseOwnership(false);
              return;
            }
            this.lease.renew(
              sentAt,
              Number(JSON.parse(reply.body).lease_remaining_ms),
            );
            const now = performance.now();
            if (now - lastBeat > 2 * HEARTBEAT_MS)
              counters.heartbeat_late_over_4s += 1;
            lastBeat = now;
          },
          () => {
            if (!this.stopped) counters.heartbeat_failed += 1;
          },
        );
      },
    }).then((ended) => {
      if (ended === "gave_up") this.loseOwnership(true);
    });
    let idleSince = performance.now();
    while (!this.stopped && !stopping) {
      // worker-host.ts next-input poll: `withRetry` every half second.
      const asked = await sendUntilSettled(
        () =>
          this.call(0, "/next-input", token, {
            ...scope,
            turn_id: null,
            wait_ms: NEXT_INPUT_WAIT_MS,
          }),
        {
          intervalMs: GATEWAY_RETRY_MS,
          giveUp: () => this.stopped || stopping,
          onRetry: () => {
            counters.next_input_retries += 1;
          },
        },
      );
      if (asked.kind === "lost") this.loseOwnership(false);
      if (asked.kind !== "ok") break;
      const next: Record<string, unknown> = JSON.parse(asked.reply.body);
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
      // worker-host.ts finalize: `withRetry` every half second with the same
      // key until ownership is lost or the worker abandons the turn.
      const finalizeKey = `${scope.attempt_id}:${input.turn_id}`;
      const finalized = await sendUntilSettled(
        () =>
          this.call(0, "/finalize", token, {
            ...turnScope,
            finalize_key: finalizeKey,
            final_source_sequence: 0,
            terminal: {
              status: "completed",
              reason: null,
              result: { text: "done" },
              usage: null,
            },
            checkpoint: null,
          }),
        {
          intervalMs: GATEWAY_RETRY_MS,
          giveUp: () => this.stopped,
          onRetry: () => {
            counters.finalize_retries += 1;
          },
        },
      );
      if (finalized.kind !== "ok") {
        counters.finalize_failed += 1;
        if (finalized.kind === "lost") this.loseOwnership(false);
        break;
      }
      counters.turns_finalized += 1;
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
    // The real worker sends its release once, within its stop grace
    // (worker-host.ts `release`); here it is sent again half a second apart
    // until the lease runs out, so a slot is not left to lease expiry
    // because of one refused answer.
    if (!this.stopped && !this.lost) {
      const released = await sendUntilSettled(
        () =>
          this.call(0, "/release", token, {
            ...scope,
            reason: "fake worker done",
          }),
        {
          intervalMs: GATEWAY_RETRY_MS,
          giveUp: () => this.stopped || this.leaseLeft() <= 0,
          onRetry: () => {
            counters.release_retries += 1;
          },
        },
      );
      if (released.kind !== "ok") counters.release_failed += 1;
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
      current: true,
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
  const sinkPort = Number(args.get("--sink-port") ?? 0);
  const send = (message: FromWorkers) => process.send?.(message);
  const live = new Map<string, FakeWorker>();
  const hooks = (type: "claimed" | "finalized" | "done") => (s: string) =>
    send({ type, sessionId: s });
  process.on("message", (message: ToWorkers) => {
    if (message.type === "start") {
      const { key } = message.launch;
      const worker = new FakeWorker(
        message.launch,
        proxyPort,
        apiPort,
        sinkPort,
        {
          claimed: hooks("claimed"),
          finalized: hooks("finalized"),
          done: hooks("done"),
        },
      );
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
    } else if (message.type === "more") {
      const worker = [...live.values()].find(
        (w) => w.sessionId === message.sessionId && !w.stopped,
      );
      if (worker) worker.moreTurns();
      else counters.human_turns_unworked += 1;
    } else if (message.type === "snapshot") {
      let downloading = 0;
      for (const worker of live.values()) downloading += worker.downloading();
      send({
        type: "snapshot",
        counters: {
          ...counters,
          egress_download_bytes: counters.egress_download_bytes + downloading,
        },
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
  // Open links to the proxy, paired in the run with the proxy's RSS.
  setInterval(() => {
    let open = 0;
    for (const worker of live.values()) open += worker.openLinks();
    send({ type: "links", open });
  }, 1000);
  send({ type: "ready" });
  await new Promise(() => {});
}

// ----------------------------------------------------------- sink process
// What the --egress-conns connections reach: `/idle` answers two bytes on a
// kept connection, anything else is a body with no end, 64 KiB a second and
// less when the reader is behind. Apart from the proxy, whose memory and
// event loop are the ones under measure.
const SINK_PIECE = new Uint8Array(16 * 1024);
if (ROLE === "sink") {
  type Asked = { head: string; streaming: boolean; behind: boolean };
  const streams = new Set<import("bun").Socket<Asked>>();
  const sink = Bun.listen<Asked>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(socket) {
        socket.data = { head: "", streaming: false, behind: false };
      },
      data(socket, chunk) {
        const asked = socket.data;
        if (asked.streaming) return;
        asked.head += chunk.toString("latin1");
        for (;;) {
          const end = asked.head.indexOf("\r\n\r\n");
          if (end < 0) return;
          const path = asked.head.slice(0, end).split(" ")[1];
          asked.head = asked.head.slice(end + 4);
          if (path === "/idle") {
            socket.write("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok");
            continue;
          }
          socket.write(
            "HTTP/1.1 200 OK\r\ncontent-type: application/octet-stream\r\n\r\n",
          );
          asked.streaming = true;
          streams.add(socket);
          return;
        }
      },
      drain(socket) {
        socket.data.behind = false;
      },
      close(socket) {
        streams.delete(socket);
      },
      error(socket) {
        streams.delete(socket);
      },
    },
  });
  setInterval(() => {
    for (const socket of streams) {
      if (socket.data.behind) continue;
      // What the socket does not take is not sent later: the body is filler.
      if (socket.write(SINK_PIECE) < SINK_PIECE.byteLength)
        socket.data.behind = true;
    }
  }, 250);
  process.on("message", () => process.exit(0));
  process.send?.({ type: "listening", port: sink.port });
  await new Promise(() => {});
}

// ---------------------------------------------------------- proxy process
// The proxy runs apart, as its own container does, so its RSS is its own.
type ProxyListening = {
  max_connections: number;
  open_files: number | null;
  queue_room_bytes: number;
};
type ProxyStood = ReturnType<
  Awaited<ReturnType<typeof startEgressProxy>>["stood"]
>;
type FromProxy =
  | { type: "listening"; port: number; started: ProxyListening | null }
  | {
      type: "sample";
      rssBytes: number;
      queuedBytes: number;
      stood: ProxyStood;
      loopLag: number[];
    };
if (ROLE === "proxy") {
  const apiPort = Number(args.get("--api-port"));
  const sinkPort = Number(args.get("--sink-port") ?? 0);
  const send = (message: FromProxy) => process.send?.(message);
  const gateway = { host: API_HOST, port: apiPort };
  let started: ProxyListening | null = null;
  const proxy = await startEgressProxy({
    hostname: "127.0.0.1",
    port: 0,
    logger: {
      debug() {},
      // What the proxy says it started with, as an operator reads it.
      info(message: string, fields: ProxyListening) {
        if (message !== "Egress proxy listening") return;
        started = {
          max_connections: fields.max_connections,
          open_files: fields.open_files,
          queue_room_bytes: fields.queue_room_bytes,
        };
      },
      warn() {},
      error() {},
    } as never,
    policy: {
      allow: [],
      allowPrivate: [
        gateway,
        ...(sinkPort > 0 ? [{ host: SINK_HOST, port: sinkPort }] : []),
      ],
    },
    // The worker gateway named, as the chart and compose name it.
    gateway,
    // Every fake worker dials from 127.0.0.1; a real one has an address of
    // its own, so the per-client count would only measure this harness.
    maxConnectionsPerClient: Number.MAX_SAFE_INTEGER,
    ...(PROXY_CONNECTIONS === null
      ? {}
      : { maxConnections: PROXY_CONNECTIONS }),
    ...(QUEUE_ROOM_MIB === null
      ? {}
      : { queueRoomBytes: QUEUE_ROOM_MIB * 2 ** 20 }),
    selfAddresses: () => [],
    resolve: async (host) =>
      host === API_HOST || host === SINK_HOST ? ["127.0.0.1"] : [],
  });
  setInterval(
    () =>
      send({
        type: "sample",
        rssBytes: process.memoryUsage().rss,
        queuedBytes: proxy.queuedBytes(),
        stood: proxy.stood(),
        // This process's own 100 ms timer (`loopLag` above), since the last.
        loopLag: loopLag.splice(0),
      }),
    1000,
  );
  process.on("message", () => {
    proxy.stop();
    process.exit(0);
  });
  send({ type: "listening", port: proxy.port, started });
  await new Promise(() => {});
}

// -------------------------------------------------------------------- run
const database = await createTempDatabase({ adminUrl, prefix: "fakeworkers" });
const apiPool = createApiPool(database.url, silent);
const databases = apiDatabases(database.url, silent, apiPool);
const beatPool = databases.heartbeatDb.$client;
// The running pass's own pool, for the pool-wait sampler.
let schedulerPool: Pool | undefined;
const benchPool = new Pool({ connectionString: database.url, max: 8 });
// The grade of the api request being served, set where the server takes it.
const gradeOfRequest = new AsyncLocalStorage<Grade>();
// Time from asking a pool for a connection to holding one: pg-pool's query
// goes through connect too, with a callback. With `byGrade`, also by the
// grade of the request that asked.
const timeCheckouts = (
  pool: Pool,
  into: Reservoir,
  byGrade?: Map<string, Reservoir>,
) => {
  const connect = pool.connect.bind(pool) as (
    callback?: (...result: unknown[]) => void,
  ) => unknown;
  pool.connect = ((callback?: (...result: unknown[]) => void) => {
    const t = performance.now();
    const grade = gradeOfRequest.getStore() ?? "none";
    const held = () => {
      const ms = performance.now() - t;
      into.add(ms);
      if (byGrade === undefined) return;
      const graded = byGrade.get(grade) ?? new Reservoir();
      byGrade.set(grade, graded);
      graded.add(ms);
    };
    if (typeof callback === "function")
      return connect((...result) => {
        held();
        callback(...result);
      });
    return (connect() as Promise<unknown>).then((client) => {
      held();
      return client;
    });
  }) as typeof pool.connect;
};
const apiWaits = new Reservoir();
const apiWaitsByGrade = new Map<string, Reservoir>();
const beatWaits = new Reservoir();
const schedulerWaits = new Reservoir();
timeCheckouts(apiPool, apiWaits, apiWaitsByGrade);
timeCheckouts(beatPool, beatWaits);
const apiDb = databases.db;
// Opens sessions as the public API would, so its notices leave as the api's.
const benchDb = databases.open(benchPool);
const notifier = new PostgresSessionNotifier(database.url, silent);
let proxy: ReturnType<typeof Bun.spawn> | undefined;
let sink: ReturnType<typeof Bun.spawn> | undefined;
let server: ReturnType<typeof Bun.serve> | undefined;
const children: ReturnType<typeof Bun.spawn>[] = [];
let onChild = (_message: FromWorkers) => {};
let humanTimer: ReturnType<typeof setInterval> | undefined;
try {
  await insertDecisionModel(benchDb);
  const releaseId = await fixtureRelease(benchDb);
  void notifier.start();
  const gateway = createWorkerGateway({
    work: createPostgresWorkerUnitOfWork(apiDb, {
      logger: silent,
      heartbeatDb: databases.heartbeatDb,
    }),
    pending: createPostgresWorkerPendingStore(apiDb),
    catalog: CATALOG,
    wakeup: notifier,
    checkpoints: { verify: async () => ({ status: "verified" }) },
    options: {
      sessionBudget: { costUsd: 1_000_000, tokens: null },
      leaseTtlMs: DEFAULT_LEASE_TTL_MS,
    },
  });
  // What a person's session detail and message go through, as
  // apps/control-host/src/api/server.ts assembles it less its Slack parts:
  // the same stores on the api pool, so a person's request waits in the
  // same line a worker's does.
  const sessionService = createSessionService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(apiDb),
      agents: createDatabaseAgentAuthority(apiDb),
      sessions: createPostgresSessionShareStore(apiDb),
      decisions: createPostgresDecisionLog(apiDb),
      storageUnavailable: isStorageUnavailable,
    }),
    inputs: createPostgresSessionUnitOfWork(apiDb),
    controls: createPostgresSessionControl(apiDb, {
      connect: () => apiPool.connect(),
      logger: silent,
    }),
    reader: createPostgresSessionReader(apiDb, { logger: silent }),
    catalog: CATALOG,
    limits: {
      storageLimitBytes: LIMITS.storageLimitBytes,
      sessionCostLimitUsd: 1_000_000,
      sessionTokenLimit: null,
    },
    place: { observe: async () => {} },
  });
  const app = createApiApp({
    logger: silent,
    identity: new DatabaseIdentityStore(apiDb),
    registerRoutes: (router) => registerSessionRoutes(router, sessionService),
    registerInternalRoutes: (router) => registerWorkerRoutes(router, gateway),
  });
  // As apps/control-host/src/api/listeners.ts serves it: the internal routes
  // stop Bun's idle clock, without which a slow answer is cut at 10 s.
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // The product's front: it puts `connection: keep-alive` on every answer,
    // which the egress proxy needs to reuse its upstream connections.
    fetch: createShutdown({ logger: silent }).front(
      (
        request: Request,
        bun: {
          timeout(r: Request, seconds: number): void;
          requestIP(r: Request): { address: string } | null;
        },
      ) =>
        gradeOfRequest.run(requestGrade(new URL(request.url).pathname), () =>
          app.fetch(request, {
            setIdleTimeout: (seconds: number) => bun.timeout(request, seconds),
            clientAddress: bun.requestIP(request)?.address ?? "127.0.0.1",
          }),
        ),
    ),
  });
  const apiPort = Number(server.port);
  // Each second: the proxy's RSS, against the links the workers last said
  // they hold open.
  const openLinks = new Map<number, number>();
  const proxyRss: { connections: number; rssBytes: number }[] = [];
  const proxyLag: number[] = [];
  let proxyQueuedMax = 0;
  let proxyStood: ProxyStood | null = null;
  let proxyStarted: ProxyListening | null = null;
  let proxyPort = 0;
  let sinkPort = 0;
  if (EGRESS_CONNS > 0) {
    sink = Bun.spawn({
      cmd: [process.execPath, import.meta.path, "--role", "sink"],
      stdio: ["ignore", "inherit", "inherit"],
      ipc: (message: { port: number }) => {
        sinkPort = message.port;
      },
    });
    const sinkBy = performance.now() + 30_000;
    while (sinkPort === 0) {
      if (performance.now() > sinkBy) throw new Error("sink did not start");
      await Bun.sleep(50);
    }
  }
  const passed = (flag: string, value: number | null) =>
    value === null ? [] : [flag, String(value)];
  proxy = Bun.spawn({
    cmd: [
      process.execPath,
      import.meta.path,
      ...["--role", "proxy", "--api-port", String(apiPort)],
      ...["--sink-port", String(sinkPort)],
      ...passed("--proxy-connections", PROXY_CONNECTIONS),
      ...passed("--queue-room-mib", QUEUE_ROOM_MIB),
    ],
    stdio: ["ignore", "inherit", "inherit"],
    ipc: (message: FromProxy) => {
      if (message.type === "listening") {
        proxyPort = message.port;
        proxyStarted = message.started;
      } else if (!stopping) {
        proxyRss.push({
          connections: [...openLinks.values()].reduce((a, b) => a + b, 0),
          rssBytes: message.rssBytes,
        });
        proxyQueuedMax = Math.max(proxyQueuedMax, message.queuedBytes);
        proxyStood = message.stood;
        proxyLag.push(...message.loopLag);
      }
    },
  });
  const proxyBy = performance.now() + 30_000;
  while (proxyPort === 0) {
    if (performance.now() > proxyBy) throw new Error("proxy did not start");
    await Bun.sleep(50);
  }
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
          ...["--sink-port", String(sinkPort)],
          ...["--egress-conns", String(EGRESS_CONNS)],
        ],
        stdio: ["ignore", "inherit", "inherit"],
        ipc: (message: FromWorkers) => {
          if (message.type === "ready") ready += 1;
          else if (message.type === "links") openLinks.set(i, message.open);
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
  // One logged-in member per owner, whose workspace the owner's sessions
  // are in: the cookie each sends.
  const cookieOf = new Map<string, string>();
  if (HUMAN_PER_SEC > 0) {
    const people = owners.map((ownerId) => ({
      ownerId,
      userId: crypto.randomUUID(),
      token: generateWebSessionToken(),
    }));
    await benchDb
      .insert(workspaces)
      .values(
        people.map((p) => ({
          id: p.ownerId,
          slug: `ws-${p.ownerId}`,
          name: "seat-load",
        })),
      )
      .onConflictDoNothing();
    await benchDb.insert(users).values(
      people.map((p) => ({
        id: p.userId,
        email: `${p.userId}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "person",
      })),
    );
    await benchDb.insert(memberships).values(
      people.map((p) => ({
        workspaceId: p.ownerId,
        userId: p.userId,
        role: "member",
      })),
    );
    await benchDb.insert(webSessions).values(
      people.map((p) => ({
        id: crypto.randomUUID(),
        userId: p.userId,
        tokenHash: hashWebSessionToken(p.token),
        expiresAt: new Date(Date.now() + 24 * 3_600_000),
      })),
    );
    for (const p of people)
      cookieOf.set(p.ownerId, `${WEB_SESSION_COOKIE_NAME}=${p.token}`);
  }
  const ownerOf = new Map<string, string>();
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
    ownerOf.set(sessionId, ownerId);
    counters.sessions_opened += 1;
  };
  const onSessionDone = (sessionId: string) => {
    counters.sessions_closed += 1;
    acceptedAt.delete(sessionId);
    remaining.delete(sessionId);
    ownerOf.delete(sessionId);
    claimedSessions.delete(sessionId);
    if (!stopping) void openSession().catch((e) => log("open", String(e)));
  };

  const memory = new MemoryBackend();
  let exited = async (_launch: Launch) => {};
  // Keyed by providerRef, which is the memory backend's own key too.
  const started = new Map<string, Launch>();
  // The child process each session's worker runs in, and the sessions a
  // worker holds now: where a person's message may add a turn.
  const childOf = new Map<string, (typeof children)[number]>();
  const claimedSessions = new Set<string>();
  let nextChild = 0;
  const startWorker = (launch: Launch) => {
    const key = launch.providerRef;
    const child = children[nextChild++ % children.length];
    started.set(key, launch);
    if (child) childOf.set(launch.intent.sessionId, child);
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
      claimedSessions.add(message.sessionId);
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
      if (launch) claimedSessions.delete(launch.intent.sessionId);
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
  // The running pass's phase marks, read off the store calls it makes (see
  // PassMarks).
  let marks: PassMarks | null = null;
  const passStore = (
    db: Parameters<typeof createPostgresSchedulerStore>[0],
    pool: Pool,
  ) =>
    new Proxy(
      createPostgresSchedulerStore(db, {
        connectForLock: () => pool.connect(),
        logger: silent,
        sessionBudget: { costUsd: Number.POSITIVE_INFINITY, tokens: null },
      }),
      {
        get(target, key) {
          const value = Reflect.get(target, key);
          if (typeof value !== "function") return value;
          return (...callArgs: unknown[]) => {
            const now = performance.now();
            if (marks && key === "markOverdueTerminations")
              marks.scanEnd ??= now;
            if (marks && key === "inspectDemand") {
              const { limit } = callArgs[0] as { limit: number };
              if (limit > 0) marks.fillStart ??= now;
              else if (marks.fillStart !== undefined) marks.fillEnd ??= now;
            }
            return value.apply(target, callArgs);
          };
        },
      },
    );

  // DB pool waits and lock waits, every 50 ms.
  const poolWaits = {
    api_max: 0,
    api_samples_waiting: 0,
    heartbeat_max: 0,
    scheduler_max: 0,
    samples: 0,
  };
  let lockMax = 0;
  let lockSamples = 0;
  const lockWaiters = new Map<string, Map<string, number>>();
  let sampling = true;
  const sampler = (async () => {
    const client = await benchPool.connect();
    try {
      while (sampling) {
        poolWaits.samples += 1;
        poolWaits.api_max = Math.max(poolWaits.api_max, apiPool.waitingCount);
        if (apiPool.waitingCount > 0) poolWaits.api_samples_waiting += 1;
        poolWaits.heartbeat_max = Math.max(
          poolWaits.heartbeat_max,
          beatPool.waitingCount,
        );
        poolWaits.scheduler_max = Math.max(
          poolWaits.scheduler_max,
          schedulerPool?.waitingCount ?? 0,
        );
        // The statements' opening words only: their text has placeholders,
        // and the values are not read. The blocker is the first backend
        // pg_blocking_pids names, with its state: an idle-in-transaction
        // blocker shows its last statement.
        const r = await client.query(
          `select a.wait_event,
             regexp_replace(left(a.query, 90), '\\s+', ' ', 'g') q,
             (select b.state || ': ' ||
                regexp_replace(left(b.query, 90), '\\s+', ' ', 'g')
              from pg_stat_activity b
              where b.pid = (pg_blocking_pids(a.pid))[1]) blocker
           from pg_stat_activity a
           where a.datname = current_database() and a.wait_event_type = 'Lock'`,
        );
        const n = r.rows.length;
        lockMax = Math.max(lockMax, n);
        if (n > 0) lockSamples += 1;
        countLockWaits(
          lockWaiters,
          r.rows.map(
            (row): LockWait => ({
              statement: `${row.wait_event}: ${row.q}`,
              blocker: row.blocker ?? null,
            }),
          ),
        );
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
  const humans = new HumanLine((request) => fetch(request));
  const humansOut = new Set<Promise<void>>();
  const apiBase = `http://127.0.0.1:${apiPort}`;
  const pick = (list: string[]) =>
    list[Math.floor(Math.random() * list.length)];
  let humanTick = 0;
  const human = async (send: boolean) => {
    const sessionId = send
      ? pick([...claimedSessions].filter((id) => (remaining.get(id) ?? 0) >= 2))
      : pick([...remaining.keys()]);
    const cookie = sessionId && cookieOf.get(ownerOf.get(sessionId) ?? "");
    if (!sessionId || !cookie) return;
    const headers = {
      Cookie: cookie,
      [CSRF_HEADER_NAME]: CSRF_HEADER_VALUE,
    };
    const response = await humans.send(
      send ? "send" : "read",
      send
        ? new Request(`${apiBase}/v1/sessions/${sessionId}/messages`, {
            method: "POST",
            headers: {
              ...headers,
              "Content-Type": "application/json",
              "Idempotency-Key": crypto.randomUUID(),
            },
            body: JSON.stringify({ message: "a person's message" }),
          })
        : new Request(`${apiBase}/v1/sessions/${sessionId}`, { headers }),
    );
    await response?.body?.cancel();
    if (send && response?.ok) {
      remaining.set(sessionId, (remaining.get(sessionId) ?? 0) + 1);
      childOf.get(sessionId)?.send({ type: "more", sessionId });
    }
  };
  humanTimer =
    HUMAN_PER_SEC > 0
      ? setInterval(() => {
          const send = humanTick++ % (READS_PER_SEND + 1) === READS_PER_SEND;
          const out = human(send).catch((e) => log("human", String(e)));
          humansOut.add(out);
          void out.finally(() => humansOut.delete(out));
        }, 1000 / HUMAN_PER_SEC)
      : undefined;
  let timedOutInRow = 0;
  let timedOutInRowMax = 0;
  while (performance.now() < until) {
    const before = counters.launches;
    const t = performance.now();
    marks = { start: t };
    const stop =
      PASS_TIMEOUT_SEC > 0
        ? AbortSignal.timeout(PASS_TIMEOUT_SEC * 1000)
        : undefined;
    let cut = false;
    try {
      const summary = await withRoleDatabase(
        "scheduler",
        database.url,
        silent,
        ({ db, pool }) => {
          timeCheckouts(pool, schedulerWaits);
          schedulerPool = pool;
          return runScheduler({
            backend,
            image: WORKER_IMAGE,
            installedIsolation: { standard: true, highest: false },
            logger: silent,
            // The scheduler role's default interval, so a pass stops
            // launching where the product's does; the loop below runs the
            // next at once.
            passIntervalMs: 5_000,
            resources: RESOURCES,
            slotLimit: SLOTS,
            store: passStore(db, pool),
            ...(stop === undefined ? {} : { stop }),
          });
        },
        // As the scheduler role sizes it: the pass lock, the pass's own
        // statements, and each start out at once.
        { max: 1 + 1 + LAUNCH_STARTS_AT_ONCE },
      );
      cut = summary.moreToLaunch;
    } catch (error) {
      if (stop?.aborted !== true) log("pass", String(error).slice(0, 300));
    }
    const timedOut = stop?.aborted === true;
    timedOutInRow = timedOut ? timedOutInRow + 1 : 0;
    timedOutInRowMax = Math.max(timedOutInRowMax, timedOutInRow);
    passes.push({
      ms: performance.now() - t,
      launched: counters.launches - before,
      at: (t - startedAt) / 1000,
      timedOut,
      cut,
      phases: passPhases(marks),
    });
    marks = null;
    await Bun.sleep(counters.launches > before ? 0 : 1000);
  }
  clearInterval(humanTimer);
  // A person's last requests finish within the api's request deadline.
  await Promise.race([Promise.all(humansOut), Bun.sleep(40_000)]);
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
      // null: the proxy's own, which proxy.listening shows.
      proxy_connections: PROXY_CONNECTIONS,
      queue_room_mib: QUEUE_ROOM_MIB,
      egress_conns_per_worker: EGRESS_CONNS,
      idle_sec: IDLE_SEC,
      worker_procs: WORKER_PROCS,
      pass_timeout_sec: PASS_TIMEOUT_SEC,
      human_per_sec: HUMAN_PER_SEC,
      human_reads_per_send: READS_PER_SEND,
    },
    counters: finalCounters,
    pass_ms: dist(passes.map((p) => p.ms)),
    pass_ms_after_first_minute: dist(
      passes.filter((p) => p.at >= 60).map((p) => p.ms),
    ),
    pass_phases: phaseSummary(passes.map((p) => p.phases)),
    pass_phases_after_first_minute: phaseSummary(
      passes.filter((p) => p.at >= 60).map((p) => p.phases),
    ),
    passes: passes.length,
    passes_timed_out: passes.filter((p) => p.timedOut).length,
    // Stopped launching at twice the pass interval (moreToLaunch).
    passes_cut_at_pass_time: passes.filter((p) => p.cut).length,
    passes_timed_out_in_row_max: timedOutInRowMax,
    launch_per_sec: {
      overall: Number((counters.launches / DURATION).toFixed(2)),
      peak_10s: Math.max(0, ...perWindow.map((w) => w.per_sec)),
      windows: perWindow,
    },
    start_delay_ms: dist(startDelays),
    launch_delay_ms: dist(launchDelays),
    route_ms: finalLatencies,
    statuses: Object.fromEntries(finalStatuses),
    api_503_by_route: api503ByRoute(
      new Map(
        [...finalStatuses.entries()]
          .filter(([key]) => key.startsWith("api503 "))
          .map(([key, n]) => [key.slice("api503 ".length), n]),
      ),
    ),
    humans: HUMAN_PER_SEC > 0 ? humans.summary() : noData,
    harness: {
      worker_processes: children.length,
      worker_snapshots: snapshots.length,
      control_plane_loop_lag_ms: dist(loopLag),
      worker_loop_lag_ms: dist(workerLag),
    },
    proxy: {
      refused_503_by_path: proxy503ByPath(
        new Map(
          [...finalStatuses.entries()]
            .filter(([key]) => key.startsWith("proxy503 "))
            .map(([key, n]) => [key.slice("proxy503 ".length), n]),
        ),
      ),
      open_links_max: Math.max(0, ...proxyRss.map((s) => s.connections)),
      rss_by_open_links: rssByConnections(proxyRss),
      listening: proxyStarted ?? noData,
      stood: proxyStood ?? noData,
      queued_bytes_max: proxyQueuedMax,
      loop_lag_ms: proxyLag.length === 0 ? noData : dist(proxyLag),
    },
    egress:
      EGRESS_CONNS === 0
        ? noData
        : {
            requests: finalCounters.egress_requests,
            refused_503: finalCounters.egress_refused_503,
            errors: finalCounters.egress_errors,
            download_bytes: finalCounters.egress_download_bytes,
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
      pool_waits: {
        ...poolWaits,
        api_checkout_ms: waitSummary(apiWaits),
        api_checkout_ms_by_grade: Object.fromEntries(
          [...apiWaitsByGrade.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([grade, waits]) => [grade, waitSummary(waits)]),
        ),
        heartbeat_checkout_ms: waitSummary(beatWaits),
        scheduler_checkout_ms: waitSummary(schedulerWaits),
      },
      lock_waits: {
        max_backends: lockMax,
        samples_with_wait: lockSamples,
        top_waiting_statements: lockWaitTable(lockWaiters),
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
      egress_refused_503: finalCounters.egress_refused_503,
      proxy_stood: proxyStood,
      heartbeat_failed: finalCounters.heartbeat_failed,
      heartbeat_gap_over_20s: finalCounters.heartbeat_gap_over_20s,
      api_pool_max_waiting: poolWaits.api_max,
      human_503_received:
        humans.counts.read.received_503 + humans.counts.send.received_503,
      human_503_left: humans.counts.read.left_503 + humans.counts.send.left_503,
      api_503_by_route: result.api_503_by_route,
      human_503_by_route: api503ByRoute(humans.received503),
    }),
  );
} finally {
  stopping = true;
  clearInterval(lagTimer);
  clearInterval(humanTimer);
  for (const child of children) child.kill();
  proxy?.kill();
  sink?.kill();
  server?.stop(true);
  await notifier.close();
  await Promise.all([apiPool.end(), beatPool.end(), benchPool.end()]);
  await databases.notices.close();
  await database.drop();
}
