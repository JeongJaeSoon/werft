/**
 * One light worker in a Pod of its own, for measuring the Kubernetes path
 * without an engine: it reads what the execution backend hands every worker
 * Pod (its own token and launch fingerprint, the execution, the gateway, the
 * idle timeout, and the proxy variables fetch follows to the gateway, as the
 * real worker's does) and holds the session as fake-workers.ts's workers do
 * (worker-session.ts). Never shipped: pod-worker-image.sh builds it into an
 * image a kind cluster loads.
 *
 *   bun run scripts/seat-load/pod-worker.ts [--turn-sec 30]
 *
 * Exits 1 when the launch environment is incomplete or the claim fails,
 * WORKER_EXIT_LEASE_LOST when ownership was lost, 0 otherwise. Its last
 * line is what it counted, as JSON.
 */
import { WORKER_EXIT_LEASE_LOST } from "@werft-ai/contracts";
import { ENV } from "@werft-ai/contracts/execution";
import {
  type LaunchProof,
  launchProofFromEnv,
} from "../../apps/worker/src/launch-proof.ts";
import type { Reply } from "./worker-metrics.ts";
import {
  lognormal,
  runSession,
  type SessionCount,
  type SessionEnd,
  type SessionOptions,
} from "./worker-session.ts";

export type PodLaunch = {
  executionId: string;
  generation: number;
  proof: LaunchProof;
  gatewayUrl: string;
  idleMs: number;
};

type Environment = Record<string, string | undefined>;

/** The launch as the backend's env names it; a missing value stops the worker. */
export function podLaunchFromEnv(env: Environment): PodLaunch {
  const required = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is required`);
    return value;
  };
  const generation = Number(required(ENV.executionGeneration));
  if (!Number.isSafeInteger(generation) || generation < 0)
    throw new Error(`${ENV.executionGeneration} is not a generation`);
  const gatewayUrl = required(ENV.gatewayUrl);
  if (!URL.canParse(gatewayUrl))
    throw new Error(`${ENV.gatewayUrl} is not a URL`);
  // The real worker's default when the launch names none (config.ts).
  const idleSec = Number(env[ENV.idleTimeout] ?? 1800);
  if (!(idleSec > 0)) throw new Error(`${ENV.idleTimeout} is not positive`);
  return {
    executionId: required(ENV.executionId),
    generation,
    proof: launchProofFromEnv(env),
    gatewayUrl: gatewayUrl.replace(/\/$/, ""),
    idleMs: idleSec * 1000,
  };
}

/** apps/worker/src/config.ts WORKER_TIMEOUTS.requestTimeoutMs. */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * A call as gateway-client.ts `post` sends it; `stop` cuts what is still
 * waiting for its answer.
 */
export function gatewaySend(
  gatewayUrl: string,
  stop: AbortSignal,
  call: typeof fetch = fetch,
): SessionOptions["send"] {
  return async (_role, path, token, body): Promise<Reply> => {
    const response = await call(`${gatewayUrl}/internal/worker${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([stop, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
    });
    return { status: response.status, body: await response.text() };
  };
}

export function exitCodeOf(end: SessionEnd) {
  if (end === "lease_lost") return WORKER_EXIT_LEASE_LOST;
  return end === "claim_failed" ? 1 : 0;
}

export async function runPodWorker(
  env: Environment,
  options: {
    turnMs: () => number;
    draining: () => boolean;
    fetch?: typeof fetch;
    timings?: SessionOptions["timings"];
    log?: (line: string) => void;
  },
): Promise<number> {
  const log = options.log ?? ((line) => console.error(line));
  let launch: PodLaunch;
  try {
    launch = podLaunchFromEnv(env);
  } catch (error) {
    log(`[pod-worker] ${(error as Error).message}`);
    return 1;
  }
  const stop = new AbortController();
  const counts: Partial<Record<SessionCount, number>> = {};
  const end = await runSession({
    ...launch,
    send: gatewaySend(launch.gatewayUrl, stop.signal, options.fetch),
    stopped: () => stop.signal.aborted,
    draining: options.draining,
    stop: () => stop.abort(),
    count: (what) => {
      counts[what] = (counts[what] ?? 0) + 1;
    },
    turnMs: options.turnMs,
    // A Pod's session runs as many turns as it is given, until idle.
    turns: Number.POSITIVE_INFINITY,
    // The gateway's DEFAULT_LEASE_TTL_MS, should a claim answer name none.
    defaultLeaseMs: 30_000,
    releaseReason: "pod worker done",
    ...(options.timings ? { timings: options.timings } : {}),
  });
  log(JSON.stringify({ end, counts }));
  return exitCodeOf(end);
}

if (import.meta.main) {
  const at = Bun.argv.indexOf("--turn-sec");
  const turnSec = at < 0 ? 30 : Number(Bun.argv[at + 1]);
  if (!(turnSec > 0)) throw new Error("--turn-sec is not positive");
  // A stop signal asks for no more input: a turn already running ends, then
  // the session is released. Unlike the real worker, no draining beat tells
  // the gateway.
  let draining = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      draining = true;
    });
  process.exit(
    await runPodWorker(process.env, {
      turnMs: () => lognormal(turnSec, 0.6) * 1000,
      draining: () => draining,
    }),
  );
}
