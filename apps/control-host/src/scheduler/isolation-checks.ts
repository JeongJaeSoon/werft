import type { IsolationCheckReason } from "@werft-ai/contracts";
import {
  createPostgresIsolationChecks,
  type Database,
  type IsolationChecks,
} from "@werft-ai/db";
import {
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
  messageOf,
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
  check(
    avoidNodes: readonly string[],
    signal: AbortSignal,
  ): Promise<DockerCheckRun>;
  sessionPods(): Promise<DockerSessionPod[]>;
  boundaryOf(pod: DockerSessionPod): Promise<"held" | "broken" | null>;
  remove(pod: DockerSessionPod): Promise<void>;
};

/** One finished Pod of the chart's isolation check Jobs, and its log's end. */
export type FinishedCheck = {
  readonly uid: string;
  readonly madeAt: Date;
  readonly log: string;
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
 * Stores what the chart's check of a worker Pod found, once per Pod. The
 * highest level's runtime has a check of its own beside the standard one's:
 * of the same version they are one result, and a worker is isolated only
 * where both say so.
 */
export async function recordWorkerChecks(
  checks: Pick<IsolationChecks, "record">,
  finished: readonly FinishedCheck[],
): Promise<void> {
  const results = finished
    .flatMap((check) => {
      const result = workerCheckResultOf(check.log);
      return result === null ? [] : [{ ...check, ...result }];
    })
    .sort((a, b) => b.madeAt.getTime() - a.madeAt.getTime());
  const [newest] = results;
  if (newest === undefined) return;
  const same = results.filter(({ version }) => version === newest.version);
  const reasonCodes: IsolationCheckReason[] = [
    ...(same.some(({ verdict }) => verdict === "failed")
      ? (["network_reached"] as const)
      : []),
    ...(same.some(({ verdict }) => verdict === "unproven")
      ? (["probe_unreadable"] as const)
      : []),
  ];
  await checks.record({
    details: {
      nodePorts: [...new Set(same.flatMap((r) => r.nodePorts))],
      reached: [...new Set(same.flatMap((r) => r.reached))],
    },
    fingerprint: newest.version,
    kind: "worker",
    podUid: newest.uid,
    reasonCodes,
    verdict: verdictOf(reasonCodes),
  });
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
  const { fingerprint } = cluster;
  const stopping = new AbortController();
  /** Session Pods whose own check has a result. */
  const checked = new Set<string>();
  let settingsLookedAt = false;
  let checkedSinceStart = false;
  /** How many sessions' own checks did not hold, to tell one apart by. */
  let sessionsFailed = 0;
  let checking: Promise<void> | null = null;

  const record = async (
    result: {
      reasonCodes: IsolationCheckReason[];
      details: IsolationCheckDetails;
      podUid?: string;
    },
    node: string | null,
  ) => {
    const verdict = verdictOf(result.reasonCodes);
    await checks.record({
      ...result,
      fingerprint,
      kind: "docker",
      node,
      verdict,
    });
    if (verdict === "passed") logger.info("Docker gate open", { node });
    else {
      logger.warn("Docker gate closed", {
        node,
        reason_codes: result.reasonCodes,
      });
    }
  };

  async function check(): Promise<void> {
    const failedBefore = sessionsFailed;
    const run = await cluster.check(
      await checks.lastDockerNodes(NODES_AVOIDED),
      stopping.signal,
    );
    if (run.error !== undefined) {
      logger.warn("The Docker gate's check Pod did not run", {
        error: messageOf(run.error),
      });
    }
    // A session's slot failed while this one ran: it started too early to
    // answer for that, and the next tick checks again.
    if (sessionsFailed !== failedBefore) return;
    const { reasonCodes, reached } = judgeDockerGate(run.evidence);
    await record(
      {
        details: {
          ...(reached.length === 0 ? {} : { reached }),
          ...(run.kernels === undefined ? {} : { kernels: run.kernels }),
        },
        ...(run.podUid === undefined ? {} : { podUid: run.podUid }),
        reasonCodes,
      },
      run.node,
    );
    checkedSinceStart = true;
  }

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
      await record(
        {
          details: { session: true },
          reasonCodes: [
            boundary === "broken" ? "same_kernel_as_node" : "probe_unreadable",
          ],
        },
        pod.nodeName ?? null,
      );
      sessionsFailed += 1;
      checked.add(pod.uid);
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
      if (!settingsLookedAt) {
        // The gate must not stay open on another boundary's result while the
        // first check runs.
        const last = await checks.last("docker");
        if (last !== null && last.fingerprint !== fingerprint) {
          await record(
            { details: {}, reasonCodes: ["settings_changed"] },
            null,
          );
        }
        settingsLookedAt = true;
      }
      await watchSessions(await checks.now());
      if (checking !== null || stopping.signal.aborted) return;
      const [last, now] = [await checks.last("docker"), await checks.now()];
      if (!dockerCheckDue({ checkedSinceStart, fingerprint, last, now }))
        return;
      checking = check()
        .catch((error: unknown) => {
          if (stopping.signal.aborted) return;
          logger.warn("The Docker gate was not checked; it is tried again", {
            error: messageOf(error),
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
 * Reads the finished Pods of the chart's check Job and of its copy (`-vm`)
 * into the store, each set of them once.
 */
export function workerCheckReader(
  checks: Pick<IsolationChecks, "record">,
  namespace: string,
  job: string,
) {
  let seen = "";
  return async (
    client: Pick<KubernetesClient, "list" | "podLog">,
  ): Promise<void> => {
    const pods: Pod[] = [];
    for (const name of [job, `${job}-vm`]) {
      pods.push(
        ...(await client.list(namespace, "pods", { "job-name": name })),
      );
    }
    const ended = pods.filter((pod) => pod.status?.phase === "Succeeded");
    const uids = ended.map(({ metadata }) => metadata.uid).join(" ");
    if (uids === seen) return;
    const finished: FinishedCheck[] = [];
    for (const { metadata } of ended) {
      const log = await client.podLog(namespace, metadata.name, {
        container: "isolation-check",
        limitBytes: 64 * 1024,
        tailLines: 100,
      });
      if (log === null || metadata.uid === undefined) continue;
      finished.push({
        log,
        madeAt: new Date(metadata.creationTimestamp ?? 0),
        uid: metadata.uid,
      });
    }
    await recordWorkerChecks(checks, finished);
    seen = uids;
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
}): { stop: () => Promise<void> } | null {
  const { environment, execution, image, logger } = options;
  if (execution.backend !== "kubernetes") return null;
  const config = execution.kubernetes;
  // The chart's own name for its check Job, where it runs one.
  const job = environment.EXECUTION_K8S_ISOLATION_CHECK_JOB?.trim() || null;
  const docker = config.docker ?? null;
  if (job === null && docker === null) return null;

  const checks = createPostgresIsolationChecks(options.db);
  const connection = kubernetesConnectionFromEnv({ ...environment });
  // Answered where it is awaited; unread, a rejection would end the process.
  connection.catch(() => undefined);
  const client = connection.then(
    (c) => new KubernetesClient(c, { timeoutMs: config.requestTimeoutMs }),
  );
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
                signal,
              }),
            fingerprint: dockerFingerprintOf(config),
            remove: async (pod) => deleteDockerSessionPod(await client, pod),
            sessionPods: async () =>
              listDockerSessionPods(await client, config),
          },
          logger,
        });

  const readWorkerChecks =
    job === null ? null : workerCheckReader(checks, config.namespace, job);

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
        error: messageOf(failed.reason),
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
