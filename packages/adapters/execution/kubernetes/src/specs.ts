import { posix } from "node:path";
import { type WorkerRuntime, workerRuntimeSchema } from "@werft-ai/contracts";
import { ENV, NO_PROXY_VALUE } from "@werft-ai/contracts/execution";
import {
  assertRuntimeInstalled,
  CodedError,
  type ExecutionRef,
  hashWorkerToken,
  isolationNetworkOf,
  isolationStampOf,
  type LaunchIntent,
  launchNonceFingerprint,
  launchRuntimeOf,
  type WarmLaunchIntent,
  WORKER_LIMITS_PINNED,
  type WorkerLimits,
  workerEnvironmentHead,
  workerEnvironmentTail,
  workerLimitsOf,
} from "@werft-ai/platform";
import type { Pod } from "./client.ts";
import type { KubernetesBackendConfig } from "./config.ts";

/**
 * Selectable identity. The first three are the K8S CONTRACT the chart's
 * NetworkPolicy and Role are written against; a label value holds at most
 * 63 characters, so anything longer rides in `ANNOTATIONS`.
 */
export const LABELS = {
  partOf: "app.kubernetes.io/part-of",
  component: "app.kubernetes.io/component",
  installation: "werft.installation",
  executionId: "werft.session-execution-id",
  generation: "werft.generation",
  sessionId: "werft.session-id",
  /**
   * On the docker gate's check Pods, which carry the worker labels so the
   * worker rules hold them: no session's worker.
   */
  gate: "werft.gate",
} as const;

export const PART_OF = "werft";

export const COMPONENTS = {
  bootstrap: "bootstrap",
  worker: "worker",
  workspace: "workspace",
} as const;

export const ANNOTATIONS = {
  /** `launchNonceFingerprint` of the nonce in the Pod's Secret, never the nonce. */
  bootstrapFingerprint: "werft.bootstrap-fingerprint",
  /** Which isolation contract the Pod was created under. */
  isolation: "werft.isolation",
  /**
   * A hash of where the Pod reaches the egress proxy (its URL, the address
   * behind it and the credential port), so a moved stamp can be told from a
   * moved proxy. Absent on a Pod from before it.
   */
  isolationNetwork: "werft.isolation-network",
  /** The intent's `launchSpec`; absent when the launch stored none. */
  launchSpec: "werft.launch-spec",
  operationId: "werft.operation-id",
  /**
   * The runtime the Pod was launched for: `default`, `standard` or `highest`.
   * Absent on a Pod from before it, which ran standard.
   */
  runtime: "werft.runtime",
  /**
   * `fixed` on a workspace PVC made since no installation sets how old one
   * must be to be reclaimed.
   */
  gcAge: "werft.gc-age",
  /** On the workspace PVC: the size it was created with. */
  workspaceSize: "werft.workspace-size",
  /** `true` on a Pod launched with a docker slot; absent on any other. */
  docker: "werft.docker",
} as const;

/** The docker slot's container name, the one the docker namespace lets run privileged. */
export const DOCKER_CONTAINER_NAME = "docker";
/** Where both slots find the daemon's socket. */
export const DOCKER_SOCKET_DIR = "/run/docker-sock";
/** Where the docker slot mounts the docker disk. */
export const DOCKER_DISK_DIR = "/disk";
/**
 * Where the docker slot mounts its start script's ConfigMap, and the command
 * that runs it: the docker namespace's rules (_docker.tpl) admit these alone.
 */
export const DOCKER_START_DIR = "/opt/werft-docker";
export const DOCKER_START_COMMAND = [
  "/bin/sh",
  `${DOCKER_START_DIR}/docker-start.sh`,
];
/**
 * The docker-disk init container's command: the docker disk's XFS image file,
 * made as the worker from the worker's image (the dind image has no mkfs).
 * The docker namespace's rules (_docker.tpl) admit this alone.
 */
export const DOCKER_DISK_CONTAINER_NAME = "docker-disk";
export const DOCKER_DISK_COMMAND = [
  "/bin/sh",
  "-c",
  // No `&`: the chart's toJson would write it as \u0026.
  `set -e; truncate -s "$WERFT_DOCKER_DISK_BYTES" ${DOCKER_DISK_DIR}/docker.img; exec mkfs.xfs -q -f ${DOCKER_DISK_DIR}/docker.img`,
];
/**
 * Room on the docker disk beyond the image file of `diskBytes` the init
 * container makes on it: the file system's own share.
 */
export const DOCKER_DISK_SLACK_BYTES = 256 * 1024 * 1024;

/** Refused before any Pod is made: the admission rules would refuse it too. */
export class DockerPodError extends CodedError {
  constructor(reason: string) {
    super("EXECUTION_UNSUPPORTED", `No docker session Pod: ${reason}`);
  }
}

/** What the docker-disk init container and the slot's start script read. */
export const DOCKER_ENV = {
  diskBytes: "WERFT_DOCKER_DISK_BYTES",
  /** The group the daemon's socket belongs to: the worker's. */
  socketGid: "WERFT_DOCKER_SOCKET_GID",
} as const;

const DOCKER_PROXY_ENV: ReadonlySet<string> = new Set([
  ENV.httpProxy,
  ENV.httpProxyLower,
  ENV.httpsProxy,
  ENV.httpsProxyLower,
  ENV.noProxy,
  ENV.noProxyLower,
]);

function dockerOf(
  config: KubernetesBackendConfig,
): NonNullable<KubernetesBackendConfig["docker"]> {
  const { docker } = config;
  if (!docker) {
    throw new DockerPodError("this installation runs no docker sessions");
  }
  if (config.namespace !== docker.namespace) {
    throw new DockerPodError(
      `the backend for ${config.namespace} is not the docker namespace ${docker.namespace}`,
    );
  }
  return docker;
}

/** Whether a Pod was launched with a docker slot. */
export function podDockerOf(pod: Pod): boolean {
  return pod.metadata.annotations?.[ANNOTATIONS.docker] === "true";
}

/**
 * Keep Cluster Autoscaler and Karpenter from emptying a node a worker runs
 * on: a worker evicted mid-turn loses that turn. Werft stops its workers
 * itself and leaves a node to the autoscaler once none is left on it. Not in
 * the isolation stamp, so running Pods without them are not replaced.
 */
export const KEEP_NODE_ANNOTATIONS = {
  "cluster-autoscaler.kubernetes.io/safe-to-evict": "false",
  "karpenter.sh/do-not-disrupt": "true",
} as const;

/**
 * Keep a service mesh out of the worker Pod. The worker NetworkPolicy shuts
 * a sidecar off from the mesh control plane and DNS, so an injected sidecar
 * never gets its configuration and cuts the worker off from the egress proxy,
 * and a classic sidecar also keeps the Pod Running after the worker exits.
 * Pod labels win over namespace injection settings. Not in the isolation
 * stamp, so running Pods without them are not replaced.
 */
export const MESH_EXCLUDED_LABELS = {
  "istio.io/dataplane-mode": "none",
  "sidecar.istio.io/inject": "false",
} as const;

export { ENV } from "@werft-ai/contracts/execution";

/** The key in the nonce Secret the worker's env reads. */
export const NONCE_KEY = "nonce";
export const CONTAINER_NAME = "worker";

/**
 * The claim is mounted at `workspaceDir` and the checkout lives one level
 * below, in a directory the worker makes. A fresh volume's root belongs to
 * root (fsGroup changes only its group), and git refuses a repository whose
 * top directory another user owns.
 */
export const CHECKOUT_DIRECTORY = "repo";

export function checkoutDirOf(
  config: Pick<KubernetesBackendConfig, "workspaceDir">,
): string {
  return posix.join(config.workspaceDir, CHECKOUT_DIRECTORY);
}

/**
 * Bumped whenever what a worker Pod is created with changes in a way a
 * running Pod does not pick up, so the scheduler replaces it.
 *
 * 1: non-root, read-only rootfs, dropped caps, RuntimeDefault seccomp, no
 *    ServiceAccount token, per-session PVC, nonce through a Secret.
 * 2: no cluster DNS; the proxy's name reaches the Pod through hostAliases.
 *
 * Each bump records in isolation-contract.test.ts whether it needs the
 * worker image's cooperation.
 */
export const ISOLATION_CONTRACT = 2;

/**
 * The resolver a worker Pod is given: nothing listens there, so a lookup
 * the hosts file cannot answer fails at once instead of timing out against
 * a cluster DNS the NetworkPolicy blocks.
 */
export const WORKER_NAMESERVER = "127.0.0.1";

/**
 * The contract version and a fingerprint of the settings that shape a
 * Pod's boundary. CPU and memory stay out on purpose, as in the Docker
 * backend: they belong to the launch and are checked by its launch spec.
 * The proxy's address is in it because a Pod only knows the address it was
 * created with: a proxy Service recreated under a new ClusterIP leaves
 * every older Pod without a route, so they read as stale and are replaced.
 * The turn time and provider retries are pinned to the launch the same way;
 * the marker in their place keeps a Pod from before they existed, whose
 * worker reports no turn cost, from matching. The RuntimeClass name of the
 * launch's runtime is in it, so a Pod that runs in another runtime than its
 * launch asks for reads as stale.
 */
export function isolationStampFor(
  config: KubernetesBackendConfig,
  proxyAddress: string,
  runtime: WorkerRuntime = "standard",
  docker = false,
): string {
  return stampOf(config, proxyAddress, WORKER_LIMITS_PINNED, runtime, docker);
}

/**
 * The runtime a launch's Pod runs in: a docker session's is always the
 * highest level's VM, whatever level the agent is set to.
 */
export function podRuntimeFor(
  intent: Pick<LaunchIntent, "runtime" | "docker">,
): WorkerRuntime {
  return intent.docker === true ? "highest" : launchRuntimeOf(intent);
}

/**
 * The RuntimeClass a launch's runtime names on this installation: none for
 * `default`, the standard name for `standard` (none when the installation
 * names none), the vm name for `highest`, none when it has none.
 */
export function runtimeClassNameOf(
  config: Pick<
    KubernetesBackendConfig,
    "runtimeClassName" | "vmRuntimeClassName"
  >,
  runtime: WorkerRuntime,
): string | null {
  switch (runtime) {
    case "default":
      return null;
    case "standard":
      return config.runtimeClassName;
    case "highest":
      return config.vmRuntimeClassName;
    default: {
      const unknownRuntime: never = runtime;
      throw new Error(`unknown worker runtime: ${String(unknownRuntime)}`);
    }
  }
}

/** The runtime a Pod was launched for; a Pod from before it ran standard. */
export function podRuntimeOf(pod: Pod): WorkerRuntime {
  const parsed = workerRuntimeSchema.safeParse(
    pod.metadata.annotations?.[ANNOTATIONS.runtime],
  );
  return parsed.success ? parsed.data : "standard";
}

function stampOf(
  config: KubernetesBackendConfig,
  proxyAddress: string,
  limits: unknown,
  runtime: WorkerRuntime,
  docker: boolean,
): string {
  const runtimeClassName = runtimeClassNameOf(config, runtime);
  const dockerConfig = config.docker ?? null;
  return isolationStampOf(ISOLATION_CONTRACT, [
    config.egressProxyUrl,
    proxyAddress,
    config.egressCredentialPort,
    config.homeDir,
    NO_PROXY_VALUE,
    config.tmpfsSizeBytes,
    config.user,
    config.workspaceDir,
    // A Pod that checks out at the mount's root fails on a fresh volume.
    checkoutDirOf(config),
    config.objectStore.bucket,
    config.objectStore.region,
    config.workspaceSizeBytes,
    config.workerServiceAccount,
    config.stopTimeoutSeconds,
    limits,
    config.ephemeralStorageBytes,
    // Only when set, so turning it on replaces running Pods while an
    // install without it keeps the stamps its Pods already carry.
    ...(runtimeClassName === null ? [] : [runtimeClassName]),
    // Likewise: a Pod made without a user namespace is not what the
    // setting promises, so turning it on replaces running Pods.
    ...(config.userNamespace === true ? ["hostUsers=false"] : []),
    // A docker Pod's slot and the rules it was admitted under: a changed
    // value, start script (its ConfigMap is named for its hash), disk
    // command or rule replaces it, and docker turned off leaves none current.
    ...(docker
      ? [
          "docker",
          ...(dockerConfig === null
            ? ["off"]
            : [
                dockerConfig.namespace,
                dockerConfig.image,
                dockerConfig.startConfigMap,
                DOCKER_DISK_COMMAND,
                dockerConfig.diskBytes,
                dockerConfig.memoryBytes,
                dockerConfig.cpus,
                dockerConfig.storageClass,
                dockerConfig.policyDigest,
              ]),
        ]
      : []),
  ]);
}

const NAME_PART = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function namePart(kind: string, value: string): string {
  // Also a label value, so the 63-character bound applies here too.
  if (!NAME_PART.test(value)) {
    throw new Error(
      `${kind} ${value} cannot be used in a Kubernetes name (lowercase letters, digits and '-', at most 63)`,
    );
  }
  return value;
}

/** Deterministic per launch, so a retried create collides instead of doubling. */
export function podNameFor(ref: ExecutionRef, installationId: string): string {
  return `ap-worker-${installationId}-${namePart("Execution id", ref.executionId)}-g${ref.generation}`;
}

/**
 * Per session, so every generation mounts the same tree. Unlike the Docker
 * volume, a removed PVC's name is safe to reuse: its storage is a new
 * volume with nothing of the old one's left on it.
 */
export function workspaceClaimNameFor(
  sessionId: string,
  config: Pick<KubernetesBackendConfig, "installationId" | "volumeNamePrefix">,
): string {
  return `${config.volumeNamePrefix}${config.installationId}-${namePart("Session id", sessionId)}`;
}

/** New for every create: an old Pod's Secret may still be on its way out. */
export function nonceSecretNameFor(podName: string): string {
  return `${podName}-${crypto.randomUUID().slice(0, 8)}`;
}

function baseLabels(
  component: keyof typeof COMPONENTS,
  installationId: string,
): Record<string, string> {
  return {
    [LABELS.partOf]: PART_OF,
    [LABELS.component]: COMPONENTS[component],
    [LABELS.installation]: installationId,
  };
}

export function selectorFor(
  component: keyof typeof COMPONENTS,
  installationId: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return { ...baseLabels(component, installationId), ...extra };
}

/** Session workers: worker Pods but the docker gate's check Pods. */
export function workerSelectorFor(
  installationId: string,
  extra: Record<string, string> = {},
): Record<string, string | null> {
  return {
    ...selectorFor("worker", installationId, extra),
    [LABELS.gate]: null,
  };
}

/** Kubernetes quantity from a CPU count: millicores, refusing what rounds to none. */
export function cpuQuantity(cpus: number): string {
  const millis = Math.round(cpus * 1000);
  if (!Number.isFinite(cpus) || millis < 1) {
    throw new Error(`cpus ${cpus} rounds to no CPU limit`);
  }
  return `${millis}m`;
}

/**
 * The memory a worker Pod requests of `memoryBytes`, what a node counts
 * toward the workers it holds: the configured request, never above the
 * memory itself (a Pod requesting more than its limit is invalid).
 */
export function memoryRequestOf(
  config: Pick<KubernetesBackendConfig, "memoryRequestBytes">,
  memoryBytes: number,
): number {
  return Math.min(config.memoryRequestBytes ?? memoryBytes, memoryBytes);
}

/**
 * The worker Pod. The nonce is not in here: the env entry for it names the
 * Secret that holds it, created right after the Pod and owned by it.
 *
 * `pidsLimit` has no Pod-level field — the bound is the node kubelet's
 * `podPidsLimit`, which the node pool has to set. It stays in the launch
 * spec, so a changed limit still marks a running Pod as another spec.
 *
 * `proxyAddress` is the proxy Service's ClusterIP: the Pod resolves the
 * proxy's name from its hosts file and asks no DNS server anything.
 */
export function podFor(
  config: KubernetesBackendConfig,
  intent: LaunchIntent | WarmLaunchIntent,
  secretName: string,
  bootstrapFingerprint: string,
  proxyAddress: string,
  pvcCapacityBytes?: number,
): Record<string, unknown> {
  const { cpus, memoryBytes, pidsLimit } = intent.resources;
  const docker = intent.docker === true ? dockerOf(config) : null;
  const runtime = podRuntimeFor(intent);
  const runtimeClassName = runtimeClassNameOf(config, runtime);
  // Standard without a name runs on the node's own runtime; highest without
  // one is no Pod at all.
  assertRuntimeInstalled(
    { ...intent, runtime },
    { highest: config.vmRuntimeClassName !== null },
  );
  if (!Number.isSafeInteger(memoryBytes) || memoryBytes < 1) {
    throw new Error(`memoryBytes ${memoryBytes} is not a positive limit`);
  }
  if (!Number.isSafeInteger(pidsLimit) || pidsLimit < 1) {
    throw new Error(`pidsLimit ${pidsLimit} is not a positive limit`);
  }
  const resources = {
    cpu: cpuQuantity(cpus),
    "ephemeral-storage": String(config.ephemeralStorageBytes),
    memory: String(memoryBytes),
  };
  const requests =
    config.memoryRequestBytes === undefined
      ? resources
      : {
          ...resources,
          memory: String(memoryRequestOf(config, memoryBytes)),
        };
  const [uid, gid = uid] = config.user.split(":").map(Number);
  const tmpfs = { medium: "Memory", sizeLimit: String(config.tmpfsSizeBytes) };
  const socketMount = { mountPath: DOCKER_SOCKET_DIR, name: "docker-sock" };
  const diskMount = { mountPath: DOCKER_DISK_DIR, name: "docker-disk" };
  const workerSecurity = {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    privileged: false,
    readOnlyRootFilesystem: true,
    runAsNonRoot: true,
    seccompProfile: { type: "RuntimeDefault" },
  };
  const slotResources = docker && {
    cpu: cpuQuantity(docker.cpus),
    memory: String(docker.memoryBytes),
  };
  // A worker no session was given holds no node: with no work on it the
  // autoscaler may empty the node under it.
  const given =
    intent.sessionId === null ? null : sessionMetadataOf(intent.sessionId);
  const workerEnv = workerEnvironmentFor(
    config,
    intent,
    secretName,
    pvcCapacityBytes,
  );
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      annotations: {
        [ANNOTATIONS.bootstrapFingerprint]: bootstrapFingerprint,
        [ANNOTATIONS.isolation]: isolationStampFor(
          config,
          proxyAddress,
          runtime,
          docker !== null,
        ),
        [ANNOTATIONS.isolationNetwork]: isolationNetworkOf(
          config,
          proxyAddress,
        ),
        ...(intent.launchSpec === null
          ? {}
          : { [ANNOTATIONS.launchSpec]: intent.launchSpec }),
        [ANNOTATIONS.operationId]: intent.operationId,
        [ANNOTATIONS.runtime]: runtime,
        ...(docker === null ? {} : { [ANNOTATIONS.docker]: "true" }),
        ...given?.annotations,
      },
      labels: {
        ...baseLabels("worker", config.installationId),
        [LABELS.executionId]: intent.executionId,
        [LABELS.generation]: String(intent.generation),
        ...given?.labels,
        ...MESH_EXCLUDED_LABELS,
      },
      name: podNameFor(intent, config.installationId),
      namespace: config.namespace,
    },
    spec: {
      // Workers gather on nodes that already run one, so the nodes they
      // leave can empty out instead of each keeping a last idle worker.
      affinity: {
        podAffinity: {
          preferredDuringSchedulingIgnoredDuringExecution: [
            {
              podAffinityTerm: {
                labelSelector: {
                  matchLabels: baseLabels("worker", config.installationId),
                },
                topologyKey: "kubernetes.io/hostname",
              },
              weight: 100,
            },
          ],
        },
      },
      automountServiceAccountToken: false,
      containers: [
        {
          ...(config.command ? { args: config.command } : {}),
          env:
            docker === null
              ? workerEnv
              : [
                  ...workerEnv,
                  {
                    name: "DOCKER_HOST",
                    value: `unix://${DOCKER_SOCKET_DIR}/docker.sock`,
                  },
                ],
          image: intent.image,
          imagePullPolicy: "IfNotPresent",
          name: CONTAINER_NAME,
          // Requests equal to limits: Guaranteed QoS, so a busy node evicts
          // other Pods' burst before a worker's turn. A smaller memory
          // request trades that for more workers on a node.
          resources: { limits: resources, requests },
          securityContext: workerSecurity,
          volumeMounts: [
            { mountPath: config.workspaceDir, name: "workspace" },
            { mountPath: "/tmp", name: "tmp" },
            { mountPath: config.homeDir, name: "home" },
            ...(docker === null ? [] : [socketMount]),
          ],
        },
        ...(docker === null
          ? []
          : [
              {
                command: DOCKER_START_COMMAND,
                env: [
                  // The daemon pulls through the egress proxy too.
                  ...workerEnv.filter((e) => DOCKER_PROXY_ENV.has(e.name)),
                  { name: DOCKER_ENV.socketGid, value: String(gid) },
                ],
                image: docker.image,
                imagePullPolicy: "IfNotPresent",
                name: DOCKER_CONTAINER_NAME,
                resources: { limits: slotResources, requests: slotResources },
                // Root and privileged inside the session's own VM: the VM,
                // not this context, is the boundary. Its seccomp profile is
                // named: left out, the Pod's would read as its own.
                securityContext: {
                  privileged: true,
                  runAsNonRoot: false,
                  runAsUser: 0,
                  seccompProfile: { type: "Unconfined" },
                },
                volumeMounts: [
                  socketMount,
                  diskMount,
                  // The same path, so a bind mount the worker names resolves.
                  { mountPath: config.workspaceDir, name: "workspace" },
                  {
                    mountPath: DOCKER_START_DIR,
                    name: "docker-start",
                    readOnly: true,
                  },
                ],
              },
            ]),
      ],
      // Name lookups are a way out too (a DNS tunnel through the cluster
      // resolver), so the Pod gets no resolver at all.
      dnsConfig: { nameservers: [WORKER_NAMESERVER] },
      dnsPolicy: "None",
      // Service env vars would hand the worker every Service in the
      // namespace; it is told the two it needs.
      enableServiceLinks: false,
      hostAliases: [{ hostnames: [proxyHostOf(config)], ip: proxyAddress }],
      ...(config.userNamespace === true ? { hostUsers: false } : {}),
      ...(config.imagePullSecrets.length === 0
        ? {}
        : {
            imagePullSecrets: config.imagePullSecrets.map((name) => ({
              name,
            })),
          }),
      ...(docker === null
        ? {}
        : {
            initContainers: [
              {
                command: DOCKER_DISK_COMMAND,
                env: [
                  {
                    name: DOCKER_ENV.diskBytes,
                    value: String(docker.diskBytes),
                  },
                ],
                image: intent.image,
                imagePullPolicy: "IfNotPresent",
                name: DOCKER_DISK_CONTAINER_NAME,
                resources: { limits: slotResources, requests: slotResources },
                securityContext: workerSecurity,
                volumeMounts: [diskMount],
              },
            ],
          }),
      ...(Object.keys(config.nodeSelector).length === 0
        ? {}
        : { nodeSelector: config.nodeSelector }),
      ...(config.priorityClasses === undefined
        ? {}
        : {
            priorityClassName:
              intent.forPerson === false
                ? config.priorityClasses.background
                : config.priorityClasses.person,
          }),
      restartPolicy: "Never",
      ...(runtimeClassName === null ? {} : { runtimeClassName }),
      securityContext: {
        fsGroup: gid,
        runAsGroup: gid,
        runAsNonRoot: true,
        runAsUser: uid,
        seccompProfile: { type: "RuntimeDefault" },
      },
      ...(config.workerServiceAccount === null
        ? {}
        : { serviceAccountName: config.workerServiceAccount }),
      terminationGracePeriodSeconds: config.stopTimeoutSeconds,
      ...(config.tolerations.length === 0
        ? {}
        : { tolerations: config.tolerations }),
      volumes: [
        {
          name: "workspace",
          // A Pod's volumes are fixed when it is made: one made before its
          // session has a claim of its own, which the cluster deletes with it.
          ...(intent.warm === true
            ? {
                ephemeral: {
                  volumeClaimTemplate: { spec: workspaceClaimSpecOf(config) },
                },
              }
            : {
                persistentVolumeClaim: {
                  claimName: workspaceClaimNameFor(intent.sessionId, config),
                },
              }),
        },
        { emptyDir: tmpfs, name: "tmp" },
        { emptyDir: tmpfs, name: "home" },
        ...(docker === null
          ? []
          : [
              { emptyDir: { medium: "Memory" }, name: "docker-sock" },
              {
                configMap: { name: docker.startConfigMap },
                name: "docker-start",
              },
              {
                // A file system the init container puts the image file on:
                // no block device reaches the Pod.
                ephemeral: {
                  volumeClaimTemplate: {
                    spec: {
                      accessModes: ["ReadWriteOnce"],
                      resources: {
                        requests: {
                          storage: String(
                            docker.diskBytes + DOCKER_DISK_SLACK_BYTES,
                          ),
                        },
                      },
                      ...(docker.storageClass === null
                        ? {}
                        : { storageClassName: docker.storageClass }),
                      volumeMode: "Filesystem",
                    },
                  },
                },
                name: "docker-disk",
              },
            ]),
      ],
    },
  };
}

/**
 * The nonce's only home besides the worker's env. Owned by the Pod, so the
 * cluster removes it with the Pod however the Pod goes.
 */
export function nonceSecretFor(
  config: KubernetesBackendConfig,
  ref: ExecutionRef,
  pod: { name: string; uid: string },
  secretName: string,
  nonce: string,
): Record<string, unknown> {
  return {
    apiVersion: "v1",
    immutable: true,
    kind: "Secret",
    metadata: {
      labels: {
        ...baseLabels("bootstrap", config.installationId),
        [LABELS.executionId]: ref.executionId,
        [LABELS.generation]: String(ref.generation),
      },
      name: secretName,
      namespace: config.namespace,
      ownerReferences: [
        { apiVersion: "v1", kind: "Pod", name: pod.name, uid: pod.uid },
      ],
    },
    stringData: { [NONCE_KEY]: nonce },
    type: "Opaque",
  };
}

export function workspaceClaimFor(
  config: KubernetesBackendConfig,
  sessionId: string,
): Record<string, unknown> {
  return {
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: {
      annotations: {
        [ANNOTATIONS.gcAge]: "fixed",
        [ANNOTATIONS.workspaceSize]: String(config.workspaceSizeBytes),
      },
      labels: {
        ...baseLabels("workspace", config.installationId),
        [LABELS.sessionId]: sessionId,
      },
      name: workspaceClaimNameFor(sessionId, config),
      namespace: config.namespace,
    },
    spec: workspaceClaimSpecOf(config),
  };
}

function workspaceClaimSpecOf(
  config: KubernetesBackendConfig,
): Record<string, unknown> {
  return {
    accessModes: ["ReadWriteOnce"],
    resources: { requests: { storage: String(config.workspaceSizeBytes) } },
    ...(config.storageClass === null
      ? {}
      : { storageClassName: config.storageClass }),
    volumeMode: "Filesystem",
  };
}

/** What a worker Pod carries once it is a session's: from its start, or when it is given one. */
export function sessionMetadataOf(sessionId: string) {
  return {
    annotations: KEEP_NODE_ANNOTATIONS,
    labels: { [LABELS.sessionId]: sessionId },
  };
}

export function bootstrapFingerprintOf(nonce: string): string {
  return launchNonceFingerprint(hashWorkerToken(nonce));
}

export function proxyHostOf(
  config: Pick<KubernetesBackendConfig, "egressProxyUrl">,
): string {
  return new URL(config.egressProxyUrl).hostname;
}

type EnvVar =
  | { name: string; value: string }
  | {
      name: string;
      valueFrom: { secretKeyRef: { key: string; name: string } };
    };

/** What a worker Pod is told; the same contract as the Docker backend's env. */
export function workerEnvironmentFor(
  config: KubernetesBackendConfig,
  intent: Parameters<typeof workerEnvironmentHead>[1],
  secretName: string,
  pvcCapacityBytes?: number,
): EnvVar[] {
  const plain: Array<[string, string]> = [
    ...workerEnvironmentHead(config, intent),
    [ENV.workspaceDir, checkoutDirOf(config)],
    [ENV.workspaceMountDir, config.workspaceDir],
    [ENV.workspaceQuotaBytes, String(config.workspaceSizeBytes)],
    ...(config.workspaceEnforcedByStorage === true
      ? ([[ENV.workspaceEnforcedByStorage, "true"]] as Array<[string, string]>)
      : []),
    ...(pvcCapacityBytes === undefined
      ? []
      : ([[ENV.workspacePvcCapacityBytes, String(pvcCapacityBytes)]] as Array<
          [string, string]
        >)),
    ...workerEnvironmentTail(config, intent),
  ];
  return [
    {
      name: ENV.bootstrapNonce,
      valueFrom: { secretKeyRef: { key: NONCE_KEY, name: secretName } },
    },
    ...plain.map(([name, value]) => ({ name, value })),
  ];
}

/** The limits a Pod's worker was started with, from its env. */
export function workerLimitsOfPod(pod: Pod): WorkerLimits | null {
  const env = pod.spec.containers.find((c) => c.name === CONTAINER_NAME)?.env;
  const numberIn = (name: string): number => {
    const value = env?.find((e) => e.name === name)?.value;
    return value === undefined ? Number.NaN : Number(value);
  };
  return workerLimitsOf({
    maxTurnSeconds: numberIn(ENV.maxTurnSeconds),
    providerMaxRetries: numberIn(ENV.providerMaxRetries),
  });
}

/** The Secret a Pod's env reads its nonce from, by name. */
export function nonceSecretNameOf(pod: {
  spec: {
    containers: Array<{
      env?: Array<{
        name: string;
        valueFrom?: { secretKeyRef?: { name: string } };
      }>;
    }>;
  };
}): string | null {
  for (const container of pod.spec.containers) {
    for (const entry of container.env ?? []) {
      if (entry.name === ENV.bootstrapNonce) {
        return entry.valueFrom?.secretKeyRef?.name ?? null;
      }
    }
  }
  return null;
}
