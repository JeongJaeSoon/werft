import type { IsolationCheckReason } from "@werft-ai/contracts";
import {
  createPostgresIsolationChecks,
  type Database,
  type IsolationChecks,
} from "@werft-ai/db";
import {
  type ClosedService,
  DOCKER_CHECK_COMPLETE,
  type DockerCheckRun,
  type DockerSessionPod,
  deleteDockerSessionPod,
  dockerFingerprintOf,
  KubernetesClient,
  kubernetesConnectionFromEnv,
  listDockerSessionPods,
  type Pod,
  runDockerCheck,
  sessionSlotBoundary,
} from "@werft-ai/execution-kubernetes";
import type { StructuredLogger } from "@werft-ai/observability";
import {
  dockerCheckDue,
  dockerPodDoomed,
  type IsolationCheckDetails,
  judgeDockerGate,
  verdictOf,
} from "@werft-ai/platform";
import { z } from "zod";
import type { SchedulerExecution } from "./config.ts";

const TICK_MS = 30_000;
/** A session's slot that has said nothing by then will not. */
const SLOT_SILENT_MS = 2 * 60_000;
/** How many of the last checks' nodes the next one looks past. */
const NODES_AVOIDED = 5;
/** How long a stop waits for a check to delete its Pod. */
const STOP_WAIT_MS = 5_000;

type Logger = Pick<StructuredLogger, "error" | "info" | "warn">;

/** What the Docker gate reads of the cluster. */
export type DockerCluster = {
  readonly fingerprint: string;
  /** Its check tries everything the gate asks for. */
  readonly complete: boolean;
  check(
    avoidNodes: readonly string[],
    signal: AbortSignal,
  ): Promise<DockerCheckRun>;
  sessionPods(): Promise<DockerSessionPod[]>;
  boundaryOf(pod: DockerSessionPod): Promise<"held" | "broken" | null>;
  remove(pod: DockerSessionPod): Promise<void>;
};

const VERDICTS = {
  imds_open: "failed",
  isolated: "passed",
  reachable: "failed",
  unproven: "unproven",
} as const;

const resultSchema = z.object({
  verdict: z.enum(["isolated", "reachable", "imds_open", "unproven"]),
  reached: z.array(z.string()),
});
const VERSION = /^version {2}(\S+)$/;
const NODE_PORT = /^WARNING {2}node port (\d+) answers /;

/**
 * What the check's log says: its last line is the result, and the one before
 * it the version that checked. Null for a log that ends otherwise. Names
 * only: the job writes `<name> <address>`, and an address of the cluster's
 * goes no further than its log.
 */
export function workerCheckResultOf(log: string) {
  const lines = log.trimEnd().split("\n");
  let parsed: unknown;
  try {
    parsed = JSON.parse(lines.at(-1) ?? "");
  } catch {
    return null;
  }
  const result = resultSchema.safeParse(parsed);
  const version = VERSION.exec(lines.at(-2) ?? "")?.[1];
  if (!result.success || version === undefined) return null;
  return {
    nodePorts: lines.flatMap((line) => {
      const port = NODE_PORT.exec(line)?.[1];
      return port === undefined ? [] : [Number(port)];
    }),
    reached: result.data.reached.map((name) => name.split(" ", 1)[0] ?? ""),
    verdict: VERDICTS[result.data.verdict],
    version,
  };
}

/**
 * Keeps the Docker gate's result current, beside the passes and never in
 * one's way: a check takes minutes. `tick` watches the sessions' own Pods and
 * starts a check when one is due, at most one at a time.
 */
export function dockerGateKeeper(deps: {
  checks: IsolationChecks;
  cluster: DockerCluster;
  logger: Logger;
}) {
  const { checks, cluster, logger } = deps;
  const { complete, fingerprint } = cluster;
  const stopping = new AbortController();
  /** Session Pods whose own check has a result. */
  const checked = new Set<string>();
  let lastLookedAt = false;
  /** How many sessions' own checks did not hold, to tell one apart by. */
  let sessionsFailed = 0;
  /** Those of them not stored yet, oldest first. */
  const unstored: {
    reasonCode: IsolationCheckReason;
    node: string | null;
  }[] = [];
  let checking: Promise<void> | null = null;
  let storing: Promise<unknown> = Promise.resolve();

  /** One at a time, in the order asked: the last row stored is the gate's. */
  const inTurn = (store: () => Promise<void>): Promise<void> => {
    const turn = storing.then(store);
    storing = turn.catch(() => undefined);
    return turn;
  };

  const record = async (
    result: {
      reasonCodes: IsolationCheckReason[];
      details: IsolationCheckDetails;
      podUid?: string;
    },
    node: string | null,
    began?: Date,
  ) => {
    const verdict = verdictOf(result.reasonCodes);
    const stored = await checks.record(
      { ...result, fingerprint, kind: "docker", node, verdict },
      began,
    );
    if (!stored) {
      logger.warn("Docker check not counted: another failed after it began", {
        node,
      });
    } else if (verdict === "passed") logger.info("Docker gate open", { node });
    else {
      logger.warn("Docker gate closed", {
        node,
        reason_codes: result.reasonCodes,
      });
    }
  };

  async function check(began: Date): Promise<void> {
    const failedBefore = sessionsFailed;
    const run = await cluster.check(
      await checks.lastDockerNodes(NODES_AVOIDED),
      stopping.signal,
    );
    if (run.error !== undefined) {
      logger.warn("The Docker gate's check Pod did not run", {
        error: run.error,
      });
    }
    // A session's slot failed while this one ran: it started too early to
    // answer for that, and the next tick checks again.
    if (sessionsFailed !== failedBefore) return;
    const { reasonCodes, reached } = judgeDockerGate(run.evidence);
    await inTurn(() =>
      record(
        {
          details: {
            ...(reached.length === 0 ? {} : { reached }),
            ...(run.kernels === undefined ? {} : { kernels: run.kernels }),
          },
          ...(run.podUid === undefined ? {} : { podUid: run.podUid }),
          reasonCodes,
        },
        run.node,
        began,
      ),
    );
  }

  /** One that is not stored stays, and the next tick starts with it. */
  const storeSessionFailures = () =>
    inTurn(async () => {
      for (;;) {
        const [failure] = unstored;
        if (failure === undefined) return;
        await record(
          { details: { session: true }, reasonCodes: [failure.reasonCode] },
          failure.node,
        );
        unstored.shift();
      }
    });

  /** Each running session's slot is held to its node's boot once. */
  async function watchSessions(now: Date): Promise<void> {
    const pods = await cluster.sessionPods();
    for (const uid of checked) {
      if (!pods.some((pod) => pod.uid === uid)) checked.delete(uid);
    }
    for (const pod of pods) {
      if (!pod.running || checked.has(pod.uid)) continue;
      const boundary = await cluster.boundaryOf(pod);
      if (boundary === "held") checked.add(pod.uid);
      if (
        boundary === "held" ||
        (boundary === null &&
          now.getTime() - pod.createdAt.getTime() < SLOT_SILENT_MS)
      ) {
        continue;
      }
      // Counted as soon as it is seen: a check under way must not pass over it
      // while it is stored, or when it cannot be.
      sessionsFailed += 1;
      checked.add(pod.uid);
      unstored.push({
        node: pod.nodeName ?? null,
        reasonCode:
          boundary === "broken" ? "same_kernel_as_node" : "probe_unreadable",
      });
      await storeSessionFailures();
    }
    if (pods.length === 0) return;
    const lastFailedAt = await checks.lastDockerFailureAt();
    for (const pod of pods) {
      if (!dockerPodDoomed(pod.createdAt, lastFailedAt)) continue;
      logger.warn("Docker session Pod deleted: the Docker check failed", {
        pod: pod.name,
      });
      await cluster.remove(pod);
    }
  }

  return {
    async tick(): Promise<void> {
      if (!lastLookedAt) {
        // The gate must not stay open while the first check runs: not on
        // another boundary's result, nor on a pass from before this process,
        // which cannot know of a failure the one before it could not store.
        const last = await checks.last("docker");
        if (last !== null && last.fingerprint !== fingerprint) {
          await record(
            { details: {}, reasonCodes: ["settings_changed"] },
            null,
          );
        } else if (last?.verdict === "passed") {
          await record(
            { details: { restarted: true }, reasonCodes: ["probe_unreadable"] },
            null,
          );
        }
        lastLookedAt = true;
      }
      await storeSessionFailures();
      await watchSessions(await checks.now());
      if (checking !== null || stopping.signal.aborted) return;
      const [last, now] = [await checks.last("docker"), await checks.now()];
      if (!dockerCheckDue({ complete, fingerprint, last, now })) return;
      checking = check(now)
        .catch((error: unknown) => {
          if (stopping.signal.aborted) return;
          logger.warn("The Docker gate was not checked; it is tried again", {
            error,
          });
        })
        .finally(() => {
          checking = null;
        });
    },
    /** The check under way, if any. */
    settled: () => checking ?? Promise.resolve(),
    stop: async () => {
      stopping.abort();
      await checking;
    },
  };
}

/**
 * Reads what the chart's check Jobs found into the store, as one result. The
 * migrate Job of each install and upgrade stores which Jobs it will run
 * (`isolation-check-due.ts`), as a result that proves nothing. That one
 * stands until every one of them has a result from after it, so a check that
 * did not end, one from before, and one no longer run never make a pass. A
 * place one of them reached is stored without waiting for the others.
 */
export function workerCheckReader(
  checks: Pick<IsolationChecks, "last" | "record">,
  namespace: string,
) {
  let seen = "";
  return async (
    client: Pick<KubernetesClient, "list" | "podLog">,
  ): Promise<void> => {
    const last = await checks.last("worker");
    const due = last?.details.due;
    if (last === null || !due?.jobs.length) return;
    const since = Date.parse(due.since);
    const ended: Pod["metadata"][] = [];
    for (const job of due.jobs) {
      const [newest] = (
        await client.list(namespace, "pods", { "job-name": job })
      )
        .filter((pod) => madeAt(pod) > since)
        .sort((a, b) => madeAt(b) - madeAt(a));
      if (newest?.status?.phase === "Succeeded") ended.push(newest.metadata);
    }
    const podUid = ended.map(({ uid }) => uid).join(" ");
    if (podUid === seen) return;
    const results: NonNullable<ReturnType<typeof workerCheckResultOf>>[] = [];
    for (const { name } of ended) {
      const log = await client.podLog(namespace, name, {
        container: "isolation-check",
        limitBytes: 64 * 1024,
        tailLines: 100,
      });
      const result = workerCheckResultOf(log ?? "");
      if (result?.version === last.fingerprint) results.push(result);
    }
    // Another upgrade began meanwhile: these are results from before it.
    if ((await checks.last("worker"))?.details.due?.since !== due.since) return;
    const reasonCodes: IsolationCheckReason[] = [];
    if (results.some(({ verdict }) => verdict === "failed")) {
      reasonCodes.push("network_reached");
    }
    if (
      results.length < due.jobs.length ||
      results.some(({ verdict }) => verdict === "unproven")
    ) {
      reasonCodes.push("probe_unreadable");
    }
    const verdict = verdictOf(reasonCodes);
    if (verdict === "failed" || results.length === due.jobs.length) {
      await checks.record({
        details: {
          due,
          nodePorts: [...new Set(results.flatMap((r) => r.nodePorts))],
          reached: [...new Set(results.flatMap((r) => r.reached))],
        },
        fingerprint: last.fingerprint,
        kind: "worker",
        podUid,
        reasonCodes,
        verdict,
      });
    }
    seen = podUid;
  };
}

const madeAt = ({ metadata }: Pod): number =>
  Date.parse(metadata.creationTimestamp ?? "");

/**
 * Where this process's database is, which the chart does not know. Without a
 * host to read, its address counts as one that could not be worked out.
 */
export function databaseOf(url: string | undefined): ClosedService {
  const parsed = URL.parse(url ?? "");
  return {
    host: parsed?.hostname.replace(/^\[|\]$/g, "") ?? "",
    name: "database",
    port: Number(parsed?.port) || 5432,
  };
}

/**
 * The scheduler's isolation checks, in its loop process: the chart's check
 * read into the database, and the Docker gate kept. Null where there is
 * neither (Compose, or both off). `db` may end as soon as `stop` is called:
 * what is not stored by then is checked again after the next start.
 */
export function startIsolationChecks(options: {
  environment: Readonly<Record<string, string | undefined>>;
  execution: SchedulerExecution;
  image: string;
  db: Database;
  logger: StructuredLogger;
  /** The cluster; by default the one the environment names. */
  cluster?: KubernetesClient;
}): { stop: () => Promise<void> } | null {
  const { environment, execution, image, logger } = options;
  if (execution.backend !== "kubernetes") return null;
  const config = execution.kubernetes;
  // Named by the chart where it runs the check of a worker Pod.
  const worker = Boolean(environment.EXECUTION_K8S_ISOLATION_CHECK_JOB?.trim());
  const docker = config.docker ?? null;
  if (!worker && docker === null) return null;

  const checks = createPostgresIsolationChecks(options.db);
  const client = (async () =>
    options.cluster ??
    new KubernetesClient(await kubernetesConnectionFromEnv(environment), {
      timeoutMs: config.requestTimeoutMs,
    }))();
  // Answered where it is awaited; unread, a rejection would end the process.
  client.catch(() => undefined);
  const gate =
    docker === null
      ? null
      : dockerGateKeeper({
          checks,
          cluster: {
            boundaryOf: async (pod) => sessionSlotBoundary(await client, pod),
            check: async (avoidNodes, signal) =>
              runDockerCheck({
                avoidNodes,
                client: await client,
                config,
                image,
                services: [databaseOf(environment.DATABASE_URL)],
                signal,
              }),
            complete: DOCKER_CHECK_COMPLETE,
            fingerprint: dockerFingerprintOf(config),
            remove: async (pod) => deleteDockerSessionPod(await client, pod),
            sessionPods: async () =>
              listDockerSessionPods(await client, config),
          },
          logger,
        });

  const readWorkerChecks = worker
    ? workerCheckReader(checks, config.namespace)
    : null;

  let stopped = false;
  let failing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = async () => {
    // Apart, so one that cannot be read does not hold the other back.
    const failed = (
      await Promise.allSettled([
        gate?.tick(),
        (async () => readWorkerChecks?.(await client))(),
      ])
    ).find((result) => result.status === "rejected");
    // Said once per run of failures; what is stored stands meanwhile.
    if (failed !== undefined && !failing && !stopped) {
      logger.warn("Isolation checks not read or not stored; tried again", {
        error: failed.reason,
      });
    }
    failing = failed !== undefined;
    if (stopped) return;
    timer = setTimeout(() => {
      looking = look();
    }, TICK_MS);
    timer.unref();
  };
  let looking = look();
  let ending: Promise<void> | null = null;
  return {
    stop: () => {
      ending ??= (async () => {
        stopped = true;
        clearTimeout(timer);
        await Promise.race([
          Promise.all([gate?.stop(), looking]),
          Bun.sleep(STOP_WAIT_MS),
        ]);
      })();
      return ending;
    },
  };
}
