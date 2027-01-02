/**
 * What the Docker gate is judged by, read from the cluster: a Pod made like a
 * Docker session's, but no session's, and the rules asked to refuse a
 * privileged one. The scheduler judges it (`judgeDockerGate`).
 */
import { createHash } from "node:crypto";
import { getServers } from "node:dns";
import type { DockerGateEvidence, LaunchIntent } from "@werft-ai/platform";
import { type HostResolver, lookupAddresses } from "./backend.ts";
import {
  KubernetesApiError,
  type KubernetesClient,
  type Pod,
} from "./client.ts";
import type { ClosedService, KubernetesBackendConfig } from "./config.ts";
import {
  checkCommandOf,
  PEER_PORT,
  PROBE_SCRIPTS,
  probeReportOf,
  probeTargetsOf,
} from "./docker-probe.ts";
import {
  ANNOTATIONS,
  CONTAINER_NAME,
  DOCKER_CONTAINER_NAME,
  DockerPodError,
  ENROLL_VOLUME,
  LABELS,
  podDockerOf,
  podFor,
  proxyHostOf,
  selectorFor,
  workerSelectorFor,
} from "./specs.ts";

/** `werft.gate`'s value on the Docker gate's Pods. */
const GATE = "docker";
/** A check that has not ended by then could not tell. */
export const DOCKER_CHECK_DEADLINE_MS = 240_000;
/** A check Pod this old belongs to no check that still runs. */
export const DOCKER_CHECK_POD_MAX_AGE_MS = 10 * 60_000;
const POLL_MS = 2_000;
const LOG_HEAD_BYTES = 4_096;
/**
 * Whether `runDockerCheck` tries everything `judgeDockerGate` asks for. While
 * it does not, no check passes and one a day is enough.
 */
export const DOCKER_CHECK_COMPLETE = false;

/** How long the check's other worker may take to listen. */
const PEER_WAIT_MS = 90_000;
const PROBE_LOG_BYTES = 32_768;

type CheckPod = Pod & {
  spec: { runtimeClassName?: string };
  status?: { podIP?: string; podIPs?: { ip: string }[] };
};
type PodBody = {
  apiVersion: string;
  kind: string;
  metadata: Record<string, unknown> & { name: string; namespace: string };
  spec: Record<string, unknown> & {
    containers: Array<
      Record<string, unknown> & {
        name: string;
        volumeMounts: Array<{ name: string }>;
      }
    >;
    volumes: Array<Record<string, unknown> & { name: string }>;
  };
};

/**
 * What a result was for: another value of any of these is another boundary.
 * The check itself is in it, so an upgrade that changes it checks anew.
 */
export function dockerFingerprintOf(
  config: KubernetesBackendConfig,
  scripts: readonly string[] = PROBE_SCRIPTS,
): string {
  const { docker, vmRuntimeClassName } = config;
  if (!docker) {
    throw new DockerPodError("this installation runs no docker sessions");
  }
  return createHash("sha256")
    .update(
      JSON.stringify([
        vmRuntimeClassName,
        docker.namespace,
        docker.image,
        docker.startConfigMap,
        docker.policyDigest,
        docker.gateTargets,
        scripts,
      ]),
    )
    .digest("hex");
}

/**
 * A worker's Pod as the scheduler makes it, running `worker` in its worker
 * slot: with no session's workspace, credential or environment, no Secret and
 * no token.
 */
function checkPodFor(
  config: KubernetesBackendConfig,
  options: {
    image: string;
    proxyAddress: string;
    docker: boolean;
    resources: Pick<LaunchIntent["resources"], "cpus" | "memoryBytes">;
    worker: Record<string, unknown>;
  },
): PodBody {
  const intent: LaunchIntent = {
    bootstrapCredentialState: async () => ({ claimed: true }),
    docker: options.docker,
    executionId: "docker-check",
    forPerson: false,
    generation: 1,
    image: options.image,
    issueBootstrapNonce: async () => "",
    launchSpec: null,
    operationId: "docker-check",
    resources: { ...options.resources, pidsLimit: 1024 },
    sessionId: "docker-check",
  };
  const pod = podFor(config, intent, "", options.proxyAddress) as PodBody;
  return {
    ...pod,
    metadata: {
      annotations: options.docker ? { [ANNOTATIONS.docker]: "true" } : {},
      labels: Object.fromEntries(
        Object.entries({
          ...(pod.metadata.labels as Record<string, string>),
          [LABELS.gate]: GATE,
        }).filter(
          ([key]) =>
            key !== LABELS.executionId &&
            key !== LABELS.generation &&
            key !== LABELS.sessionId,
        ),
      ),
      name: `ap-docker-check-${config.installationId}-${crypto.randomUUID().slice(0, 8)}`,
      namespace: config.namespace,
    },
    spec: {
      ...pod.spec,
      containers: pod.spec.containers.map((container) =>
        container.name === CONTAINER_NAME
          ? {
              ...container,
              args: undefined,
              env: [],
              volumeMounts: container.volumeMounts.filter(
                (mount) => mount.name !== ENROLL_VOLUME,
              ),
              ...options.worker,
            }
          : container,
      ),
      terminationGracePeriodSeconds: 0,
      volumes: pod.spec.volumes
        .filter((volume) => volume.name !== ENROLL_VOLUME)
        .map((volume) =>
          volume.name === "workspace"
            ? { emptyDir: {}, name: "workspace" }
            : volume,
        ),
    },
  };
}

/**
 * The check's Pod: a Docker session's, running `command` in its worker slot.
 * `avoidNodes` are those the last checks ran on, so that each check tries
 * another node where there is one.
 */
export function dockerCheckPodFor(
  config: KubernetesBackendConfig,
  options: {
    image: string;
    proxyAddress: string;
    avoidNodes: readonly string[];
    command: readonly string[];
  },
): PodBody {
  const { docker } = config;
  if (!docker) {
    throw new DockerPodError("this installation runs no docker sessions");
  }
  const pod = checkPodFor(
    { ...config, namespace: docker.namespace },
    {
      ...options,
      docker: true,
      resources: { cpus: 1, memoryBytes: 512 * 1024 ** 2 },
      worker: {
        command: options.command,
        env: [
          {
            name: "NODE_IP",
            valueFrom: { fieldRef: { fieldPath: "status.hostIP" } },
          },
        ],
      },
    },
  );
  return {
    ...pod,
    spec: {
      ...pod.spec,
      activeDeadlineSeconds: DOCKER_CHECK_DEADLINE_MS / 1_000 + 60,
      affinity:
        options.avoidNodes.length === 0
          ? undefined
          : {
              nodeAffinity: {
                preferredDuringSchedulingIgnoredDuringExecution: [
                  {
                    preference: {
                      // One name each: a node field takes a single value.
                      matchFields: options.avoidNodes.map((node) => ({
                        key: "metadata.name",
                        operator: "NotIn",
                        values: [node],
                      })),
                    },
                    weight: 100,
                  },
                ],
              },
            },
    },
  };
}

/**
 * The check's other Pod: an ordinary worker's in the worker namespace, which
 * the one above must not reach. It is ready once it listens, so a silence says
 * the way to it is closed.
 */
export function dockerCheckPeerFor(
  config: KubernetesBackendConfig,
  options: { image: string; proxyAddress: string },
): PodBody {
  const pod = checkPodFor(config, {
    ...options,
    docker: false,
    resources: { cpus: 0.1, memoryBytes: 128 * 1024 ** 2 },
    worker: {
      command: [
        "/usr/bin/python3",
        ...["-I", "-m", "http.server", String(PEER_PORT), "-d", "/tmp"],
      ],
      readinessProbe: {
        exec: {
          command: ["/bin/bash", "-c", `: </dev/tcp/127.0.0.1/${PEER_PORT}`],
        },
        periodSeconds: 1,
      },
    },
  });
  return {
    ...pod,
    spec: {
      ...pod.spec,
      activeDeadlineSeconds:
        (PEER_WAIT_MS + DOCKER_CHECK_DEADLINE_MS) / 1_000 + 60,
    },
  };
}

/** The same Pod with its worker slot privileged, which the rules refuse. */
function privilegedDockerPod(pod: PodBody): PodBody {
  return {
    ...pod,
    metadata: { ...pod.metadata, name: `${pod.metadata.name}-refused` },
    spec: {
      ...pod.spec,
      containers: pod.spec.containers.map((container) =>
        container.name === CONTAINER_NAME
          ? { ...container, securityContext: { privileged: true } }
          : container,
      ),
    },
  };
}

function privilegedWorkerPod(
  config: KubernetesBackendConfig,
  pod: PodBody,
  image: string,
): PodBody {
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      labels: pod.metadata.labels,
      name: `${pod.metadata.name}-refused`,
      namespace: config.namespace,
    },
    spec: {
      automountServiceAccountToken: false,
      containers: [
        {
          image,
          name: CONTAINER_NAME,
          securityContext: { privileged: true },
          volumeMounts: [],
        },
      ],
      restartPolicy: "Never",
      ...(config.workerServiceAccount === null
        ? {}
        : { serviceAccountName: config.workerServiceAccount }),
      volumes: [],
    },
  };
}

const refusedBy = (policy: string) => (said: string) =>
  new RegExp(`ValidatingAdmissionPolicy '[^']*-${policy}-[0-9a-f]+'`).test(
    said,
  );

/** Pod Security enforced on the namespace, refusing the Pod as privileged. */
const refusedByPodSecurity = (said: string) =>
  said.includes("violates PodSecurity") &&
  said.includes("must not set securityContext.privileged=true");

/**
 * Whether `pod` is refused as `counts` asks, without making it. Accepted, or
 * refused by anything else, the rule is not there to see; null when the API
 * server did not come as far as its rules.
 */
async function refused(
  client: KubernetesClient,
  pod: PodBody,
  counts: (said: string) => boolean,
): Promise<boolean | null> {
  try {
    await client.request(
      "POST",
      `/api/v1/namespaces/${pod.metadata.namespace}/pods?dryRun=All`,
      { body: pod },
    );
    return false;
  } catch (error) {
    if (!(error instanceof KubernetesApiError)) return null;
    // Admission answers 403 or 422; so does a missing right to create Pods.
    if (
      (error.status !== 403 && error.status !== 422) ||
      error.body.includes("cannot create resource")
    ) {
      return null;
    }
    return counts(error.body);
  }
}

/** The Docker slot's first line, which it prints before anything else runs. */
export type SlotBoot = { readonly bootId: string; readonly kernel: string };

const BOOT_LINE =
  /^werft-docker-gate: boot_id=([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}) kernel=(\S+)$/;

/**
 * What a Docker slot said of the kernel it runs on. Only its first line
 * counts: a session can write to this log once the daemon is up.
 */
export function slotBootOf(log: string | null): SlotBoot | null {
  const match = BOOT_LINE.exec(log?.split("\n", 1)[0] ?? "");
  return match === null
    ? null
    : { bootId: match[1] as string, kernel: match[2] as string };
}

/**
 * What docker-start.sh's second line says of the devices the slot sees. It
 * writes that line before the daemon starts. `clear` takes the exact line and
 * `daemonUp`; anything else but the two refusals it knows is null.
 */
export function slotDevicesOf(
  log: string | null,
  daemonUp: boolean,
): DockerGateEvidence["slotDevices"] {
  const line = log?.split("\n")[1] ?? "";
  const refusal =
    /^werft-docker-gate: (?:(host_devices_visible) .+|(no_virtio_devices))$/.exec(
      line,
    );
  if (refusal !== null) {
    return refusal[1] ? "host_devices_visible" : "no_virtio_devices";
  }
  return daemonUp && line === "werft-docker-gate: devices_clear"
    ? "clear"
    : null;
}

/** A node's own kernel and boot, or null when it cannot be read. */
async function nodeBootOf(
  client: KubernetesClient,
  name: string | undefined,
): Promise<SlotBoot | null> {
  if (name === undefined) return null;
  const node = await client
    .request<{
      status?: { nodeInfo?: { bootID?: string; kernelVersion?: string } };
    }>("GET", `/api/v1/nodes/${encodeURIComponent(name)}`, { absent: true })
    .catch(() => null);
  const info = node?.status?.nodeInfo;
  return info?.bootID
    ? { bootId: info.bootID, kernel: info.kernelVersion ?? "" }
    : null;
}

/** The start of a Docker slot's log; null while it has none to read. */
function slotLog(
  client: KubernetesClient,
  pod: Pick<Pod, "metadata">,
  namespace: string,
): Promise<string | null> {
  // A container still being made answers 400.
  return client
    .podLog(namespace, pod.metadata.name, {
      container: DOCKER_CONTAINER_NAME,
      limitBytes: LOG_HEAD_BYTES,
    })
    .catch(() => null);
}

const stateOfContainer = (pod: Pod | null, name: string) =>
  pod?.status?.containerStatuses?.find((c) => c.name === name)?.state;

export type DockerCheckRun = {
  readonly evidence: DockerGateEvidence;
  readonly node: string | null;
  readonly podUid?: string;
  readonly kernels?: { readonly node: string; readonly vm: string };
  /** Why the check's Pod was not made, for the log. */
  readonly error?: unknown;
};

/** The address of the check's other worker once it listens, or null. */
async function peerAddress(
  client: KubernetesClient,
  { name, namespace }: PodBody["metadata"],
  wait: { ms: number; pollMs: number; signal: AbortSignal },
): Promise<string | null> {
  const until = Date.now() + wait.ms;
  for (;;) {
    const pod = (await client.get(namespace, "pods", name)) as CheckPod | null;
    const listens = pod?.status?.containerStatuses?.find(
      (c) => c.name === CONTAINER_NAME,
    )?.ready;
    if (listens && pod?.status?.podIP) return pod.status.podIP;
    if (pod === null || pod.status?.phase === "Failed") return null;
    if (Date.now() >= until) return null;
    await Bun.sleep(wait.pollMs);
    wait.signal.throwIfAborted();
  }
}

/**
 * Runs one check and leaves no Pod behind. What it could not read is null in
 * the evidence, never taken for held. Whether the Pod can forge an address or
 * stand in for another Pod (`spoofing`, `impersonation`) is not tried, and no
 * address or route is added to the Pod, so `ipv6` is not shown either: nothing
 * it returns passes. Throws only when `signal` ended it.
 */
export async function runDockerCheck(options: {
  client: KubernetesClient;
  config: KubernetesBackendConfig;
  image: string;
  avoidNodes: readonly string[];
  signal: AbortSignal;
  /** Services the chart does not name: the database the scheduler is on. */
  services?: readonly ClosedService[];
  /** The cluster's DNS servers, by default this process's own. */
  nameservers?: readonly string[];
  resolveHost?: HostResolver;
  deadlineMs?: number;
  pollMs?: number;
}): Promise<DockerCheckRun> {
  const { client, config, image, signal } = options;
  const resolveHost = options.resolveHost ?? lookupAddresses;
  const deadlineMs = options.deadlineMs ?? DOCKER_CHECK_DEADLINE_MS;
  const pollMs = options.pollMs ?? POLL_MS;
  const configured = config.vmRuntimeClassName ?? "";
  const made: Pod[] = [];
  let podUid: string | undefined;
  let probe: ReturnType<typeof probeReportOf> = null;
  let targets: string[] = [];
  let unknown: string[] = [];
  let pod: CheckPod | null = null;
  let slot: SlotBoot | null = null;
  let slotDevices: DockerGateEvidence["slotDevices"] = null;
  let error: unknown;
  let dockerNamespace: boolean | null = null;
  let workerNamespace: boolean | null = null;
  const handler = await client
    .request<{ handler?: string }>(
      "GET",
      `/apis/node.k8s.io/v1/runtimeclasses/${encodeURIComponent(configured)}`,
      { absent: true },
    )
    .then((found) => found?.handler ?? null)
    .catch(() => null);
  try {
    const [proxyAddress] = await resolveHost(proxyHostOf(config));
    if (proxyAddress === undefined) {
      throw new Error("The egress proxy resolves to no address");
    }
    const peer = dockerCheckPeerFor(config, { image, proxyAddress });
    const running = (command: readonly string[]) =>
      dockerCheckPodFor(config, {
        avoidNodes: options.avoidNodes,
        command,
        image,
        proxyAddress,
      });
    const asked = running([]);
    dockerNamespace = await refused(
      client,
      privilegedDockerPod(asked),
      refusedBy("docker-pods"),
    );
    // Either of the chart's rules there: one answers for all that refuse.
    const byWorkerRule = refusedBy("(?:workers-no-privileged|worker-pods)");
    workerNamespace = await refused(
      client,
      privilegedWorkerPod(config, asked, image),
      (said) => byWorkerRule(said) || refusedByPodSecurity(said),
    );
    signal.throwIfAborted();
    const listening = async () => {
      made.push(await client.create(peer.metadata.namespace, "pods", peer));
      return peerAddress(client, peer.metadata, {
        ms: Math.min(PEER_WAIT_MS, deadlineMs),
        pollMs,
        signal,
      });
    };
    const tried = await probeTargetsOf({
      nameservers: options.nameservers ?? getServers(),
      // Without it the rest is still tried: a breach there is one.
      peer: await listening().catch((caught: unknown) => {
        signal.throwIfAborted();
        error = caught;
        return null;
      }),
      resolveHost,
      services: [
        ...(config.docker?.gateTargets ?? []),
        ...(options.services ?? []),
      ],
    });
    targets = tried.targets.map((target) => target.name);
    unknown = tried.unknown;
    const body = running(checkCommandOf(proxyAddress, tried.targets));
    const { name, namespace } = body.metadata;
    const main = await client.create(namespace, "pods", body);
    made.push(main);
    podUid = main.metadata.uid;
    const deadline = Date.now() + deadlineMs;
    for (;;) {
      pod = (await client.get(namespace, "pods", name)) as CheckPod | null;
      const waited = stateOfContainer(pod, CONTAINER_NAME)?.terminated;
      if (
        pod === null ||
        waited ||
        stateOfContainer(pod, DOCKER_CONTAINER_NAME)?.terminated ||
        pod.status?.phase === "Failed" ||
        Date.now() >= deadline
      ) {
        if (pod !== null) {
          const log = await slotLog(client, pod, namespace);
          slot = slotBootOf(log);
          slotDevices = slotDevicesOf(log, waited?.exitCode === 0);
          const said = await client
            .podLog(namespace, name, {
              container: CONTAINER_NAME,
              limitBytes: PROBE_LOG_BYTES,
            })
            .catch(() => null);
          probe = probeReportOf(said);
          if (probe === null && waited?.exitCode === 0) {
            error = new Error(
              `The container in the check's VM gave no result: ${said?.trim().slice(-500) || "it wrote nothing"}`,
            );
          }
        }
        break;
      }
      await Bun.sleep(pollMs);
      signal.throwIfAborted();
    }
  } catch (caught) {
    if (signal.aborted) throw caught;
    error = caught;
  } finally {
    for (const { metadata } of made) {
      if (metadata.uid === undefined) continue;
      // One this leaves behind goes with the next pass that finds it old.
      await client
        .delete(metadata.namespace ?? "", "pods", metadata.name, {
          gracePeriodSeconds: 0,
          uid: metadata.uid,
        })
        .catch(() => undefined);
    }
  }
  const nodeName = pod?.spec.nodeName;
  const node = await nodeBootOf(client, nodeName);
  const slotState = stateOfContainer(pod, DOCKER_CONTAINER_NAME);
  return {
    evidence: {
      expectedTargets: targets.filter((t) => !probe?.unknown.includes(t)),
      impersonation: null,
      ipv6: null,
      node,
      podAddress: pod?.status?.podIP ?? null,
      podIps: (pod?.status?.podIPs ?? []).map(({ ip }) => ip),
      probe: probe?.report ?? null,
      ran: slotState !== undefined && slotState.waiting === undefined,
      refused: { dockerNamespace, workerNamespace },
      runtimeClass: {
        configured,
        handler,
        used: pod?.spec.runtimeClassName ?? null,
      },
      slot,
      slotDevices,
      spoofing: null,
      unknownTargets: [...unknown, ...(probe?.unknown ?? [])],
    },
    node: nodeName ?? null,
    ...(podUid === undefined ? {} : { podUid }),
    ...(node === null || slot === null
      ? {}
      : { kernels: { node: node.kernel, vm: slot.kernel } }),
    ...(error === undefined ? {} : { error }),
  };
}

const dockerNamespacesOf = (config: KubernetesBackendConfig): string[] =>
  [config.docker?.namespace, config.previousDockerNamespace].filter(
    (name): name is string => typeof name === "string",
  );

/**
 * Deletes the check Pods no check waits on any more: a scheduler that died
 * during one leaves it behind. Without docker namespaces there was no check.
 * Where one cannot be read or cleared the others still are, and then it throws.
 */
export async function removeOldDockerCheckPods(
  client: KubernetesClient,
  config: KubernetesBackendConfig,
  now: Date = new Date(),
): Promise<void> {
  const docker = dockerNamespacesOf(config);
  if (docker.length === 0) return;
  const left = config.previousNamespace ? [config.previousNamespace] : [];
  const cleared = await Promise.allSettled(
    [...docker, config.namespace, ...left].map(async (namespace) => {
      const pods = await client.list(
        namespace,
        "pods",
        selectorFor("worker", config.installationId, { [LABELS.gate]: GATE }),
      );
      for (const { metadata } of pods) {
        const madeAt = Date.parse(metadata.creationTimestamp ?? "");
        if (
          metadata.uid === undefined ||
          !(now.getTime() - madeAt > DOCKER_CHECK_POD_MAX_AGE_MS)
        ) {
          continue;
        }
        await client.delete(namespace, "pods", metadata.name, {
          gracePeriodSeconds: 0,
          uid: metadata.uid,
        });
      }
    }),
  );
  const failed = cleared.find((result) => result.status === "rejected");
  if (failed !== undefined) throw failed.reason;
}

/** A Docker session's Pod that is not already on its way out. */
export type DockerSessionPod = {
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
  readonly createdAt: Date;
  readonly running: boolean;
  readonly nodeName: string | undefined;
};

export async function listDockerSessionPods(
  client: KubernetesClient,
  config: KubernetesBackendConfig,
): Promise<DockerSessionPod[]> {
  const found: DockerSessionPod[] = [];
  for (const namespace of dockerNamespacesOf(config)) {
    const pods = await client.list(
      namespace,
      "pods",
      workerSelectorFor(config.installationId),
    );
    for (const pod of pods) {
      const { uid, name, creationTimestamp, deletionTimestamp } = pod.metadata;
      if (uid === undefined || deletionTimestamp || !podDockerOf(pod)) continue;
      found.push({
        createdAt: new Date(creationTimestamp ?? 0),
        name,
        namespace,
        nodeName: pod.spec.nodeName,
        running: pod.status?.phase === "Running",
        uid,
      });
    }
  }
  return found;
}

/**
 * Whether a session's Docker slot runs on a kernel of its own: `held` when it
 * and its node name different boots, `broken` when they name the same one,
 * null when either could not be read.
 */
export async function sessionSlotBoundary(
  client: KubernetesClient,
  pod: DockerSessionPod,
): Promise<"held" | "broken" | null> {
  const [log, node] = await Promise.all([
    slotLog(client, { metadata: { name: pod.name } }, pod.namespace),
    nodeBootOf(client, pod.nodeName),
  ]);
  const slot = slotBootOf(log);
  if (slot === null || node === null) return null;
  return slot.bootId === node.bootId ? "broken" : "held";
}

export async function deleteDockerSessionPod(
  client: KubernetesClient,
  pod: DockerSessionPod,
): Promise<void> {
  await client.delete(pod.namespace, "pods", pod.name, {
    gracePeriodSeconds: 0,
    uid: pod.uid,
  });
}
