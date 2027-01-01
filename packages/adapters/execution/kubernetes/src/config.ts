import { readFileSync } from "node:fs";
import {
  DEFAULT_INSTALLATION_ID,
  DEFAULT_WORKER_USER,
  DEFAULT_WORKSPACE_QUOTA_MB,
  MIN_WORKSPACE_QUOTA_MB,
} from "@werft-ai/contracts/execution";
import {
  integerSetting,
  positiveNumberSetting,
} from "@werft-ai/contracts/settings";
import {
  checkEgressCredentialPort,
  checkGatewayUrl,
  checkObjectStoreAccess,
  checkWorkerDirs,
  checkWorkerUser,
  parseEgressProxyUrl,
} from "@werft-ai/platform";

export type WorkerObjectStoreAccess = { bucket: string; region: string };

/** A toleration as the Pod spec takes it; checked for shape, not meaning. */
export type Toleration = Record<string, unknown>;

export type KubernetesBackendConfig = {
  /** Where worker Pods, their nonce Secrets and workspace PVCs live. */
  namespace: string;
  /**
   * Where they lived before the chart moved them to `namespace`. Read until
   * it holds none of this installation's workers or workspaces; a session
   * whose workspace is still there keeps launching there.
   */
  previousNamespace?: string | null;
  /**
   * Identifies this control host in a namespace other installations may
   * share. Only resources labelled with it are listed, adopted or removed.
   * A DNS label, since it goes into every resource name.
   */
  installationId: string;
  /** Handed to the worker as `WORKER_GATEWAY_URL`. */
  gatewayUrl: string;
  /**
   * The egress proxy's Service, by name: the worker reaches it as
   * `HTTP(S)_PROXY`, and the NetworkPolicy the chart installs is what makes
   * it the only route off the Pod. The backend resolves the name to the
   * Service's one ClusterIP and writes it into the Pod's hosts file, since
   * the Pod has no DNS.
   */
  egressProxyUrl: string;
  egressCredentialPort: number;
  objectStore: WorkerObjectStoreAccess;
  /** Null runs the Pod as the namespace's `default` ServiceAccount. */
  workerServiceAccount: string | null;
  /** Null leaves the PVC to the cluster's default StorageClass. */
  storageClass: string | null;
  imagePullSecrets: string[];
  nodeSelector: Record<string, string>;
  tolerations: Toleration[];
  /**
   * A RuntimeClass the cluster operator made (gVisor, for one) for workers
   * at the standard level; null runs those Pods on the node's default runtime.
   */
  runtimeClassName: string | null;
  /**
   * The RuntimeClass of workers at the highest level; null means the
   * installation has none, and no worker is launched at that level.
   */
  vmRuntimeClassName: string | null;
  /**
   * true sets `hostUsers: false` on the worker Pod, so its root is an
   * unprivileged user on the node. Absent or false leaves the field out.
   */
  userNamespace?: boolean;
  /**
   * The worker container's memory request, held under its launch's memory:
   * the Pod is then Burstable, so a node counts this toward what fits while
   * the worker may still grow to the whole. Absent: the request is the
   * launch's memory, and the Pod Guaranteed.
   */
  memoryRequestBytes?: number;
  /**
   * PriorityClasses the cluster has: `person` names a launch for a person's
   * work (`LaunchIntent.forPerson`), `background` any other. Absent: the Pod
   * names none.
   */
  priorityClasses?: { person: string; background: string };
  /** The workspace PVC's requested size; enforcement depends on storage. */
  workspaceSizeBytes: number;
  /** Operator declaration covering all workspace PVCs, including existing ones. */
  workspaceEnforcedByStorage?: boolean;
  /**
   * The name prefix of workspace PVCs, trailing `-` included. A claim is
   * found by this derived name, which Kubernetes cannot change, so an install
   * whose claims were made under another prefix sets it here.
   */
  volumeNamePrefix: string;
  /**
   * The Pod's `terminationGracePeriodSeconds`, handed to the worker as
   * `WORKER_STOP_GRACE_SEC` so it sizes its drain to fit.
   */
  stopTimeoutSeconds: number;
  /** Deadline for each API server call. */
  requestTimeoutMs: number;
  /** `uid:gid`, numeric and not root. */
  user: string;
  homeDir: string;
  workspaceDir: string;
  /** Size of each memory-backed emptyDir (`/tmp` and HOME). */
  tmpfsSizeBytes: number;
  /**
   * The worker container's `ephemeral-storage` request and limit: node disk
   * outside the PVC and the memory-backed mounts, which with a read-only
   * root is mostly its log. Past it the kubelet evicts the Pod.
   */
  ephemeralStorageBytes: number;
  /** Replaces the image's `CMD` (Pod `args`); tests run a sleeping busybox. */
  command?: string[];
  workerLimits?: { maxTurnSeconds: number; providerMaxRetries: number };
  logFormat?: string | undefined;
  logLevel?: string;
  /** Docker sessions; absent or null while the chart has them off. */
  docker?: DockerSessionConfig | null;
  /**
   * The namespace docker sessions left, turned off or renamed: what is there
   * is still seen, stopped and reclaimed, and nothing is launched there. A
   * session with a workspace there goes on from its last checkpoint.
   */
  previousDockerNamespace?: string | null;
};

/**
 * What a docker session's Pod needs beyond a worker's (`worker.vm.docker`):
 * it runs in a namespace of its own, at the highest level's RuntimeClass,
 * with a privileged docker slot the namespace's admission rules allow there
 * alone.
 */
export type DockerSessionConfig = {
  /** Where docker session Pods, their nonce Secrets and workspace PVCs live. */
  namespace: string;
  /** The docker slot's image by digest, the one the admission rule admits. */
  image: string;
  /**
   * The chart's immutable ConfigMap of the slot's start script, named for its
   * content: the one the admission rule admits.
   */
  startConfigMap: string;
  /** The docker disk: a generic ephemeral volume of this size. */
  diskBytes: number;
  memoryBytes: number;
  cpus: number;
  /** Null leaves the docker disk to the cluster's default StorageClass. */
  storageClass: string | null;
  /** The chart's digest of the docker namespace's policies. */
  policyDigest: string;
  /** The installation's own Services the Docker check must not reach. */
  gateTargets: readonly ClosedService[];
};

/** A Service or host closed to workers, by the name a result shows. */
export type ClosedService = {
  readonly name: string;
  readonly host: string;
  readonly port: number;
};

export const DEFAULT_DOCKER_DISK_MB = 8192;
export const DEFAULT_DOCKER_MEMORY_MB = 2048;
export const DEFAULT_DOCKER_CPUS = 1;

/** Shaped like the process environment so it can be passed straight through. */
export type KubernetesBackendEnvironment = {
  [key: string]: string | undefined;
};

/** Where every Pod finds its own ServiceAccount's namespace. */
export const IN_CLUSTER_NAMESPACE_FILE =
  "/var/run/secrets/kubernetes.io/serviceaccount/namespace";

export const DEFAULT_STOP_TIMEOUT_SECONDS = 120;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_WORKER_EPHEMERAL_STORAGE_MB = 1024;

// RFC 1123 label, kept short: it is part of every Pod, Secret and PVC name.
const INSTALLATION_ID = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;
const DNS_LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const DEFAULT_VOLUME_NAME_PREFIX = "werft-ws-";
// Part of a PVC name, so a DNS label fragment that ends where the id begins.
const VOLUME_NAME_PREFIX = /^[a-z0-9][a-z0-9-]{0,30}-$/;
const DIGEST_IMAGE = /^[^@\s]+@sha256:[a-f0-9]{64}$/;
const DNS_SUBDOMAIN =
  /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

export function kubernetesConfigFromEnv(
  environment: KubernetesBackendEnvironment,
  readNamespaceFile: () => string | null = inClusterNamespace,
): KubernetesBackendConfig {
  const gatewayUrl = required(environment, "WORKER_GATEWAY_URL");
  const egressProxyUrl = required(environment, "EXECUTION_EGRESS_PROXY_URL");
  const namespace =
    nonEmpty(environment.EXECUTION_K8S_NAMESPACE) ?? readNamespaceFile();
  if (namespace === null) {
    throw new Error(
      `EXECUTION_K8S_NAMESPACE is required outside a cluster (no ${IN_CLUSTER_NAMESPACE_FILE})`,
    );
  }
  const quotaMb = integerSetting(environment, "EXECUTION_WORKSPACE_QUOTA_MB", {
    min: 1,
    default: DEFAULT_WORKSPACE_QUOTA_MB,
  });
  if (quotaMb < MIN_WORKSPACE_QUOTA_MB) {
    throw new Error(
      `EXECUTION_WORKSPACE_QUOTA_MB ${quotaMb} is under the ${MIN_WORKSPACE_QUOTA_MB} a checkpoint restore needs`,
    );
  }
  return validateKubernetesConfig({
    docker: dockerFromEnv(environment),
    egressCredentialPort: integerSetting(
      environment,
      "EXECUTION_EGRESS_CREDENTIAL_PORT",
      { default: 3129, max: 65_535, min: 1 },
    ),
    egressProxyUrl,
    ephemeralStorageBytes:
      integerSetting(environment, "EXECUTION_K8S_WORKER_EPHEMERAL_STORAGE_MB", {
        default: DEFAULT_WORKER_EPHEMERAL_STORAGE_MB,
        min: 1,
      }) *
      1024 *
      1024,
    gatewayUrl,
    homeDir: "/home/worker",
    imagePullSecrets: (environment.EXECUTION_K8S_IMAGE_PULL_SECRETS ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
    installationId:
      nonEmpty(environment.EXECUTION_INSTALLATION_ID) ??
      DEFAULT_INSTALLATION_ID,
    ...(nonEmpty(environment.EXECUTION_K8S_WORKER_MEMORY_REQUEST_MB) === null
      ? {}
      : {
          memoryRequestBytes:
            integerSetting(
              environment,
              "EXECUTION_K8S_WORKER_MEMORY_REQUEST_MB",
              { min: 1 },
            ) *
            1024 *
            1024,
        }),
    namespace,
    previousNamespace: nonEmpty(environment.EXECUTION_K8S_PREVIOUS_NAMESPACE),
    previousDockerNamespace: nonEmpty(
      environment.EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE,
    ),
    nodeSelector: jsonSetting(
      environment,
      "EXECUTION_K8S_WORKER_NODE_SELECTOR",
      {},
    ) as Record<string, string>,
    objectStore: {
      bucket: required(environment, "S3_BUCKET"),
      region: required(environment, "AWS_REGION"),
    },
    ...priorityClassesFromEnv(environment),
    requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS,
    runtimeClassName: nonEmpty(environment.EXECUTION_K8S_WORKER_RUNTIME_CLASS),
    stopTimeoutSeconds: DEFAULT_STOP_TIMEOUT_SECONDS,
    storageClass: nonEmpty(environment.EXECUTION_K8S_STORAGE_CLASS),
    tmpfsSizeBytes: 256 * 1024 * 1024,
    tolerations: jsonSetting(
      environment,
      "EXECUTION_K8S_WORKER_TOLERATIONS",
      [],
    ) as Toleration[],
    user: DEFAULT_WORKER_USER,
    vmRuntimeClassName: nonEmpty(
      environment.EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS,
    ),
    userNamespace: booleanFromEnv(
      "EXECUTION_K8S_WORKER_USER_NAMESPACE",
      environment.EXECUTION_K8S_WORKER_USER_NAMESPACE,
    ),
    workerServiceAccount: nonEmpty(
      environment.EXECUTION_K8S_WORKER_SERVICE_ACCOUNT,
    ),
    workspaceDir: "/workspace",
    workspaceEnforcedByStorage: booleanFromEnv(
      "EXECUTION_WORKSPACE_ENFORCED_BY_STORAGE",
      environment.EXECUTION_WORKSPACE_ENFORCED_BY_STORAGE,
    ),
    workspaceSizeBytes: quotaMb * 1024 * 1024,
    volumeNamePrefix:
      nonEmpty(environment.EXECUTION_VOLUME_NAME_PREFIX) ??
      DEFAULT_VOLUME_NAME_PREFIX,
  });
}

/** The invariants every worker Pod relies on, checked once. */
export function validateKubernetesConfig(
  config: KubernetesBackendConfig,
): KubernetesBackendConfig {
  if (!DNS_LABEL.test(config.namespace)) {
    throw new Error(
      `EXECUTION_K8S_NAMESPACE ${config.namespace} is not a namespace name`,
    );
  }
  const previous = config.previousNamespace ?? null;
  if (
    previous !== null &&
    (!DNS_LABEL.test(previous) || previous === config.namespace)
  ) {
    throw new Error(
      `EXECUTION_K8S_PREVIOUS_NAMESPACE ${previous} is not a namespace name other than EXECUTION_K8S_NAMESPACE`,
    );
  }
  if (!INSTALLATION_ID.test(config.installationId)) {
    throw new Error(
      `EXECUTION_INSTALLATION_ID ${config.installationId} must be a lowercase DNS label of at most 32 characters in kubernetes mode`,
    );
  }
  for (const [name, value] of [
    ["EXECUTION_K8S_WORKER_SERVICE_ACCOUNT", config.workerServiceAccount],
    ["EXECUTION_K8S_STORAGE_CLASS", config.storageClass],
    ["EXECUTION_K8S_WORKER_RUNTIME_CLASS", config.runtimeClassName],
    ["EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS", config.vmRuntimeClassName],
    [
      "EXECUTION_K8S_WORKER_PRIORITY_CLASS_PERSON",
      config.priorityClasses?.person ?? null,
    ],
    [
      "EXECUTION_K8S_WORKER_PRIORITY_CLASS_BACKGROUND",
      config.priorityClasses?.background ?? null,
    ],
    ...config.imagePullSecrets.map(
      (secret) => ["EXECUTION_K8S_IMAGE_PULL_SECRETS", secret] as const,
    ),
  ] as const) {
    if (value !== null && !DNS_SUBDOMAIN.test(value)) {
      throw new Error(`${name} ${value} is not a Kubernetes object name`);
    }
  }
  if (
    typeof config.nodeSelector !== "object" ||
    config.nodeSelector === null ||
    Array.isArray(config.nodeSelector) ||
    Object.values(config.nodeSelector).some((v) => typeof v !== "string")
  ) {
    throw new Error(
      "EXECUTION_K8S_WORKER_NODE_SELECTOR must be a JSON object of strings",
    );
  }
  if (
    !Array.isArray(config.tolerations) ||
    config.tolerations.some(
      (t) => typeof t !== "object" || t === null || Array.isArray(t),
    )
  ) {
    throw new Error(
      "EXECUTION_K8S_WORKER_TOLERATIONS must be a JSON array of objects",
    );
  }
  // Pod securityContext takes numbers.
  checkWorkerUser(config.user);
  checkWorkerDirs(config.homeDir, config.workspaceDir);
  checkGatewayUrl(config.gatewayUrl);
  // A Service name is stable across proxy restarts; a Pod address is not,
  // and the NetworkPolicy selects the proxy by label, not by address.
  const proxy = parseEgressProxyUrl(
    config.egressProxyUrl,
    "the proxy Service by a host name",
  );
  checkEgressCredentialPort(config.egressCredentialPort, proxy);
  if (!VOLUME_NAME_PREFIX.test(config.volumeNamePrefix)) {
    throw new Error(
      `EXECUTION_VOLUME_NAME_PREFIX ${config.volumeNamePrefix} must be lowercase letters, digits or "-" and end with "-"`,
    );
  }
  for (const [name, value] of [
    ["workspaceSizeBytes", config.workspaceSizeBytes],
    ["stopTimeoutSeconds", config.stopTimeoutSeconds],
    ["requestTimeoutMs", config.requestTimeoutMs],
    ["tmpfsSizeBytes", config.tmpfsSizeBytes],
    ["ephemeralStorageBytes", config.ephemeralStorageBytes],
    ...(config.memoryRequestBytes === undefined
      ? []
      : [["memoryRequestBytes", config.memoryRequestBytes] as const]),
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`${name} ${value} is not a positive integer`);
    }
  }
  checkObjectStoreAccess(config.objectStore);
  checkDocker(config);
  return config;
}

function inClusterNamespace(): string | null {
  try {
    return readFileSync(IN_CLUSTER_NAMESPACE_FILE, "utf8").trim() || null;
  } catch {
    return null;
  }
}

function jsonSetting(
  environment: KubernetesBackendEnvironment,
  name: string,
  fallback: unknown,
): unknown {
  const raw = nonEmpty(environment[name]);
  if (raw === null) return fallback;
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${name} is not valid JSON`, { cause: error });
  }
}

function required(
  environment: KubernetesBackendEnvironment,
  name: string,
): string {
  const value = nonEmpty(environment[name]);
  if (value === null) throw new Error(`${name} is required`);
  return value;
}

function nonEmpty(value: string | undefined): string | null {
  return value === undefined || value.trim() === "" ? null : value.trim();
}

/**
 * Docker sessions are on while the chart names their namespace; the rest is
 * read only then, so an install without them is never refused over it.
 */
function dockerFromEnv(
  environment: KubernetesBackendEnvironment,
): DockerSessionConfig | null {
  const namespace = nonEmpty(environment.EXECUTION_K8S_DOCKER_NAMESPACE);
  if (namespace === null) return null;
  const MiB = 1024 * 1024;
  return {
    cpus: positiveNumberSetting(environment, "EXECUTION_K8S_DOCKER_CPUS", {
      default: DEFAULT_DOCKER_CPUS,
    }),
    diskBytes:
      integerSetting(environment, "EXECUTION_K8S_DOCKER_DISK_MB", {
        default: DEFAULT_DOCKER_DISK_MB,
        min: 1,
      }) * MiB,
    gateTargets: gateTargetsOf(
      required(environment, "EXECUTION_K8S_DOCKER_GATE_TARGETS"),
    ),
    image: required(environment, "EXECUTION_K8S_DOCKER_IMAGE"),
    memoryBytes:
      integerSetting(environment, "EXECUTION_K8S_DOCKER_MEMORY_MB", {
        default: DEFAULT_DOCKER_MEMORY_MB,
        min: 1,
      }) * MiB,
    namespace,
    policyDigest: required(environment, "EXECUTION_K8S_DOCKER_POLICY_DIGEST"),
    startConfigMap: required(
      environment,
      "EXECUTION_K8S_DOCKER_START_CONFIGMAP",
    ),
    storageClass: nonEmpty(environment.EXECUTION_K8S_DOCKER_STORAGE_CLASS),
  };
}

/** `<name>=<Service>:<port>` each, apart by spaces. */
function gateTargetsOf(value: string): ClosedService[] {
  return value.split(/\s+/).map((entry) => {
    const [, name, host, port] =
      /^([a-z][a-z0-9-]*)=([a-z0-9][a-z0-9.-]*):([1-9]\d{0,4})$/.exec(entry) ??
      [];
    if (!name || !host || Number(port) > 65535) {
      throw new Error(
        `EXECUTION_K8S_DOCKER_GATE_TARGETS ${entry} is not <name>=<Service>:<port>`,
      );
    }
    return { host, name, port: Number(port) };
  });
}

/**
 * A docker namespace of its own, a slot image the admission rule can name,
 * and the highest level's RuntimeClass to run in: without one, every docker
 * Pod would be refused.
 */
function checkDocker(config: KubernetesBackendConfig): void {
  const docker = config.docker ?? null;
  const taken = [config.namespace, config.previousNamespace ?? null];
  for (const [name, value] of [
    ["EXECUTION_K8S_DOCKER_NAMESPACE", docker?.namespace ?? null],
    [
      "EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE",
      config.previousDockerNamespace ?? null,
    ],
  ] as const) {
    if (value === null) continue;
    if (!DNS_LABEL.test(value) || taken.includes(value)) {
      throw new Error(
        `${name} ${value} is not a namespace name of its own, apart from the worker namespaces and each other`,
      );
    }
    taken.push(value);
  }
  if (docker === null) return;
  if (!DIGEST_IMAGE.test(docker.image)) {
    throw new Error(
      "EXECUTION_K8S_DOCKER_IMAGE must name an image by digest, <image>@sha256:<64 hex digits>",
    );
  }
  if (config.vmRuntimeClassName === null) {
    throw new Error(
      "EXECUTION_K8S_DOCKER_NAMESPACE needs EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS: docker sessions run only at the highest level",
    );
  }
  for (const [name, value] of [
    ["EXECUTION_K8S_DOCKER_START_CONFIGMAP", docker.startConfigMap],
    ["EXECUTION_K8S_DOCKER_STORAGE_CLASS", docker.storageClass],
  ] as const) {
    if (value !== null && !DNS_SUBDOMAIN.test(value)) {
      throw new Error(`${name} ${value} is not a Kubernetes object name`);
    }
  }
  for (const [name, value] of [
    ["docker diskBytes", docker.diskBytes],
    ["docker memoryBytes", docker.memoryBytes],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`${name} ${value} is not a positive integer`);
    }
  }
  if (!Number.isFinite(docker.cpus) || docker.cpus <= 0) {
    throw new Error(`docker cpus ${docker.cpus} is not a positive number`);
  }
}

/** Both or neither: a Pod for one kind of work alone would rank nothing. */
function priorityClassesFromEnv(
  environment: KubernetesBackendEnvironment,
): Pick<KubernetesBackendConfig, "priorityClasses"> {
  const person = nonEmpty(
    environment.EXECUTION_K8S_WORKER_PRIORITY_CLASS_PERSON,
  );
  const background = nonEmpty(
    environment.EXECUTION_K8S_WORKER_PRIORITY_CLASS_BACKGROUND,
  );
  if (person === null && background === null) return {};
  if (person === null || background === null) {
    throw new Error(
      "EXECUTION_K8S_WORKER_PRIORITY_CLASS_PERSON and EXECUTION_K8S_WORKER_PRIORITY_CLASS_BACKGROUND are set together",
    );
  }
  return { priorityClasses: { background, person } };
}

function booleanFromEnv(name: string, value: string | undefined): boolean {
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  throw new Error(`${name} must be true or false`);
}
