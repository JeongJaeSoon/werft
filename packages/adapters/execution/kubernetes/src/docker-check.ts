/**
 * What the Docker gate is judged by, read from the cluster: a Pod made like a
 * Docker session's, but no session's, and the rules asked to refuse a
 * privileged one. The scheduler judges it (`judgeDockerGate`).
 */
import { createHash } from "node:crypto";
import type { DockerGateEvidence, LaunchIntent } from "@werft-ai/platform";
import { type HostResolver, lookupAddresses } from "./backend.ts";
import {
  KubernetesApiError,
  type KubernetesClient,
  type Pod,
} from "./client.ts";
import type { KubernetesBackendConfig } from "./config.ts";
import {
  ANNOTATIONS,
  CONTAINER_NAME,
  DOCKER_CONTAINER_NAME,
  DOCKER_SOCKET_DIR,
  DockerPodError,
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

/**
 * The worker slot of a check Pod: it ends once the daemon's socket is there,
 * which docker-start.sh starts only after its own checks held.
 */
const CHECK_SCRIPT = `for _ in $(seq 200); do
  [ -S ${DOCKER_SOCKET_DIR}/docker.sock ] && exit 0
  sleep 1
done
exit 1`;

type CheckPod = Pod & {
  spec: { runtimeClassName?: string };
  status?: { podIP?: string; podIPs?: { ip: string }[] };
};
type PodBody = {
  apiVersion: string;
  kind: string;
  metadata: Record<string, unknown> & { name: string; namespace: string };
  spec: Record<string, unknown> & {
    containers: Array<Record<string, unknown> & { name: string }>;
    volumes: Array<Record<string, unknown> & { name: string }>;
  };
};

/**
 * What a result was for: another value of any of these is another boundary.
 * The check itself is in it, so an upgrade that changes it checks anew.
 */
export function dockerFingerprintOf(config: KubernetesBackendConfig): string {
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
        CHECK_SCRIPT,
      ]),
    )
    .digest("hex");
}

/**
 * The check's Pod: a Docker session's as the scheduler makes it, with no
 * session's workspace, credential or environment, and no Secret at all.
 * `avoidNodes` are those the last checks ran on, so that each check tries
 * another node where there is one.
 */
export function dockerCheckPodFor(
  config: KubernetesBackendConfig,
  options: {
    image: string;
    proxyAddress: string;
    avoidNodes: readonly string[];
  },
): PodBody {
  const { docker } = config;
  if (!docker) {
    throw new DockerPodError("this installation runs no docker sessions");
  }
  const name = `ap-docker-check-${config.installationId}-${crypto.randomUUID().slice(0, 8)}`;
  const intent: LaunchIntent = {
    bootstrapCredentialState: async () => ({ claimed: true }),
    docker: true,
    executionId: "docker-check",
    forPerson: false,
    generation: 1,
    image: options.image,
    issueBootstrapNonce: async () => "",
    launchSpec: null,
    operationId: "docker-check",
    resources: { cpus: 1, memoryBytes: 512 * 1024 ** 2, pidsLimit: 1024 },
    sessionId: "docker-check",
  };
  const pod = podFor(
    { ...config, namespace: docker.namespace },
    intent,
    "",
    "",
    options.proxyAddress,
  ) as PodBody;
  return {
    ...pod,
    metadata: {
      annotations: { [ANNOTATIONS.docker]: "true" },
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
      name,
      namespace: docker.namespace,
    },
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
      containers: pod.spec.containers.map((container) =>
        container.name === CONTAINER_NAME
          ? {
              ...container,
              args: undefined,
              command: ["/bin/bash", "-c", CHECK_SCRIPT],
              env: [],
            }
          : container,
      ),
      terminationGracePeriodSeconds: 0,
      volumes: pod.spec.volumes.map((volume) =>
        volume.name === "workspace"
          ? { emptyDir: {}, name: "workspace" }
          : volume,
      ),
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
        { image, name: CONTAINER_NAME, securityContext: { privileged: true } },
      ],
      restartPolicy: "Never",
      ...(config.workerServiceAccount === null
        ? {}
        : { serviceAccountName: config.workerServiceAccount }),
      volumes: [],
    },
  };
}

/**
 * Whether the rule named `policy` refuses `pod`, asked without making it.
 * Accepted, or refused by anything else, the rule is not there to see; null
 * when the API server did not come as far as its rules.
 */
async function refusedByRule(
  client: KubernetesClient,
  pod: PodBody,
  policy: string,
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
    return new RegExp(
      `ValidatingAdmissionPolicy '[^']*-${policy}-[0-9a-f]+'`,
    ).test(error.body);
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

/**
 * Runs one check and leaves no Pod behind. What it could not read is null in
 * the evidence, never taken for held. What a root container in the VM reaches
 * (`probe`), and whether it can forge an address or stand in for another Pod
 * (`spoofing`, `impersonation`), is not tried yet, so nothing it returns
 * passes. Throws only when `signal` ended it.
 */
export async function runDockerCheck(options: {
  client: KubernetesClient;
  config: KubernetesBackendConfig;
  image: string;
  avoidNodes: readonly string[];
  signal: AbortSignal;
  resolveHost?: HostResolver;
  deadlineMs?: number;
  pollMs?: number;
}): Promise<DockerCheckRun> {
  const { client, config, image, signal } = options;
  const configured = config.vmRuntimeClassName ?? "";
  let made: Pod | undefined;
  let pod: CheckPod | null = null;
  let slot: SlotBoot | null = null;
  let slotDevices: DockerGateEvidence["slotDevices"] = null;
  let error: unknown;
  const refused: {
    dockerNamespace: boolean | null;
    workerNamespace: boolean | null;
  } = {
    dockerNamespace: null,
    workerNamespace: null,
  };
  const handler = await client
    .request<{ handler?: string }>(
      "GET",
      `/apis/node.k8s.io/v1/runtimeclasses/${encodeURIComponent(configured)}`,
      { absent: true },
    )
    .then((found) => found?.handler ?? null)
    .catch(() => null);
  try {
    const [proxyAddress] = await (options.resolveHost ?? lookupAddresses)(
      proxyHostOf(config),
    );
    if (proxyAddress === undefined) {
      throw new Error("The egress proxy resolves to no address");
    }
    const body = dockerCheckPodFor(config, {
      avoidNodes: options.avoidNodes,
      image,
      proxyAddress,
    });
    refused.dockerNamespace = await refusedByRule(
      client,
      privilegedDockerPod(body),
      "docker-pods",
    );
    refused.workerNamespace = await refusedByRule(
      client,
      privilegedWorkerPod(config, body, image),
      "workers-no-privileged",
    );
    signal.throwIfAborted();
    const { name, namespace } = body.metadata;
    made = await client.create(namespace, "pods", body);
    const deadline =
      Date.now() + (options.deadlineMs ?? DOCKER_CHECK_DEADLINE_MS);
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
        }
        break;
      }
      await Bun.sleep(options.pollMs ?? POLL_MS);
      signal.throwIfAborted();
    }
  } catch (caught) {
    if (signal.aborted) throw caught;
    error = caught;
  } finally {
    if (made?.metadata.uid !== undefined) {
      // One this leaves behind goes with the next pass that finds it old.
      await client
        .delete(config.docker?.namespace ?? "", "pods", made.metadata.name, {
          gracePeriodSeconds: 0,
          uid: made.metadata.uid,
        })
        .catch(() => undefined);
    }
  }
  const nodeName = pod?.spec.nodeName;
  const node = await nodeBootOf(client, nodeName);
  const slotState = stateOfContainer(pod, DOCKER_CONTAINER_NAME);
  return {
    evidence: {
      expectedTargets: [],
      impersonation: null,
      node,
      podAddress: pod?.status?.podIP ?? null,
      podIps: (pod?.status?.podIPs ?? []).map(({ ip }) => ip),
      probe: null,
      ran: slotState !== undefined && slotState.waiting === undefined,
      refused,
      runtimeClass: {
        configured,
        handler,
        used: pod?.spec.runtimeClassName ?? null,
      },
      slot,
      slotDevices,
      spoofing: null,
      unknownTargets: [],
    },
    node: nodeName ?? null,
    ...(made?.metadata.uid === undefined ? {} : { podUid: made.metadata.uid }),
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
 * during one leaves it behind.
 */
export async function removeOldDockerCheckPods(
  client: KubernetesClient,
  config: KubernetesBackendConfig,
  now: Date = new Date(),
): Promise<void> {
  for (const namespace of dockerNamespacesOf(config)) {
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
  }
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
