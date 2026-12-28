// Renders the chart with helm and fails on any manifest that breaks the
// chart's promises: every container hardened, sized and pinned by digest,
// probes on every long-running one, a token only where the scheduler needs
// one, the scheduler Role exactly the kubernetes backend's verbs, worker
// traffic held to the egress proxy (no DNS), the master key only on the api
// and the slack role, slack holding no provider or AWS key and its egress
// held to DNS, HTTPS and the database, and the Ingress routing only the
// api's public paths (the web console's "/" behind an ALB 404 on /internal)
// on an ALB that is not internet-facing, and the test dependency examples kept to the
// chart's defaults. Run from the
// repository root:
// `bun deploy/helm/render-check.ts` (CI's helm-chart job).

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { packageChart } from "../../.github/scripts/chart-package.ts";
import { DEFAULT_DRAIN_CAP_MS } from "../../apps/egress-proxy/src/drain-limits.ts";
import {
  REFUSED,
  RUNTIME_CLASS_NAME_CASES,
  runtimeClassNameCasesMissing,
  visible,
} from "../../packages/adapters/execution/kubernetes/src/testing/runtime-class-names.ts";
import { parseImageRuntime } from "../../packages/runtime-core/src/image-runtime.ts";
import { nextWorkersGate } from "./next-workers-gate.ts";
import {
  checkWorkerDocker,
  withFixedExportKey,
} from "./render-check-docker.ts";
import {
  checkWorkerNamespace,
  NOT_JUDGED,
} from "./render-check-worker-namespace.ts";

// What the api template and values.yaml say, held here so a change to either
// shows as a failed check.
const PRE_STOP_SECONDS = 5;
/** A stopping proxy's reports, before and after its wait for the calls. */
const PROXY_REPORT_SECONDS = 12;
const HELM_DEFAULT_TIMEOUT_SECONDS = 300;
const API_GRACE_SECONDS = 55;
const EGRESS_PROXY_GRACE_SECONDS = 140;

const dir = import.meta.dir;

// The api's shutdown times, read as text: importing shutdown.ts would reach
// the contracts package and with it most of the repository (ci-plan.sh lists
// these two files for the helm job instead).
const deadlineSource = readFileSync(
  join(dir, "../../apps/control-host/src/api/deadline.ts"),
  "utf8",
);
const shutdownSource = readFileSync(
  join(dir, "../../apps/control-host/src/api/shutdown.ts"),
  "utf8",
);
const shutdownMs = (source: string, pattern: RegExp) => {
  const found = source.match(pattern)?.[1];
  if (found === undefined) {
    throw new Error(
      `render-check: ${pattern} matches nothing in the api source`,
    );
  }
  return Number(found.replaceAll("_", ""));
};
const SHUTDOWN_DRAIN_MS =
  shutdownMs(deadlineSource, /export const REQUEST_DEADLINE_MS = ([\d_]+);/) +
  shutdownMs(
    shutdownSource,
    /export const SHUTDOWN_DRAIN_MS = REQUEST_DEADLINE_MS \+ ([\d_]+);/,
  );
const SHUTDOWN_CLOSE_MS = shutdownMs(
  shutdownSource,
  /export const SHUTDOWN_CLOSE_MS = ([\d_]+);/,
);
const SHUTDOWN_FAREWELL_MS = shutdownMs(
  shutdownSource,
  /export const SHUTDOWN_FAREWELL_MS = ([\d_]+);/,
);

const chart = join(dir, "werft");
const ciDigests = join(dir, "ci-digests.yaml");
const awsExample = join(chart, "values-aws.example.yaml");

type ImageDefault = { repository: string; digest: string };

// The fields of rendered objects the checks read.
type RoleRule = { apiGroups?: string[]; resources: string[]; verbs: string[] };
type Port = { port?: number | string; endPort?: number; protocol?: string };
type Peer = {
  podSelector?: { matchLabels?: Record<string, string> };
  namespaceSelector?: unknown;
  ipBlock?: { cidr: string; except?: string[] };
};
type PolicyRule = { ports?: Port[]; to?: Peer[] };
type EnvVar = {
  name: string;
  value?: string;
  valueFrom?: {
    secretKeyRef?: { key: string; optional?: boolean };
    fieldRef?: { fieldPath?: string };
  };
};
// An entry a filter has already held to its secretKeyRef.
type SecretEnvVar = { valueFrom: { secretKeyRef: { key: string } } };
type Container = { env?: EnvVar[] };
type IngressPath = {
  path: string;
  pathType: string;
  backend?: { service?: { name: string; port?: { name?: string } } };
};

type Manifest = {
  kind: string;
  metadata: {
    name: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
  // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
  spec?: any;
  rules?: RoleRule[];
  roleRef?: { name: string };
  subjects?: { kind: string; name: string; namespace?: string }[];
};

// helm template is given no --namespace, so the release is in helm's default.
const RELEASE_NAMESPACE = "default";

function helmTemplateAsMade(
  args: string[],
  source = chart,
): { ok: boolean; out: string } {
  const result = spawnSync("helm", ["template", "ap", source, ...args], {
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  return { ok: result.status === 0, out: result.stdout + result.stderr };
}

function helmTemplate(
  args: string[],
  source = chart,
): { ok: boolean; out: string } {
  const { ok, out } = helmTemplateAsMade(args, source);
  return { ok, out: withFixedExportKey(out) };
}

function render(args: string[], source = chart): Manifest[] {
  const { ok, out } = helmTemplate(args, source);
  if (!ok) throw new Error(`helm template ${args.join(" ")} failed:\n${out}`);
  return (Bun.YAML.parse(out) as (Manifest | null)[]).filter(
    (doc): doc is Manifest => doc !== null,
  );
}

// biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
function podSpecOf(m: Manifest): any {
  switch (m.kind) {
    case "Deployment":
    case "Job":
      return m.spec.template.spec;
    case "CronJob":
      return m.spec.jobTemplate.spec.template.spec;
    default:
      return undefined;
  }
}

const DIGEST_REF = /^[^@\s]+@sha256:[0-9a-f]{64}$/;
const CUT_TURN_RETRY_SINCE = "cut-turn-retry-since";
const ISOLATION_CHECK_VM = "isolation-check-vm";
const SCHEDULER_RULES = {
  pods: ["create", "delete", "get", "list", "patch"],
  "pods/log": ["get"],
  secrets: ["create", "delete", "get", "list"],
  persistentvolumeclaims: ["create", "delete", "get", "list"],
};
const WORKER_LABELS = {
  "app.kubernetes.io/part-of": "werft",
  "app.kubernetes.io/component": "worker",
};

function check(
  label: string,
  manifests: Manifest[],
  scheduler: boolean,
  workerBudget = false,
  separateWorkers = false,
): string[] {
  const errors: string[] = [];
  const fail = (m: Manifest, message: string) =>
    errors.push(`${label}: ${m.kind}/${m.metadata.name}: ${message}`);

  let workloads = 0;
  for (const m of manifests) {
    const pod = podSpecOf(m);
    if (pod === undefined) continue;
    workloads++;
    const component = m.metadata.labels?.["app.kubernetes.io/component"];
    if (pod.securityContext?.seccompProfile?.type !== "RuntimeDefault") {
      fail(m, "pod seccompProfile is not RuntimeDefault");
    }
    if (pod.securityContext?.runAsNonRoot !== true) {
      fail(m, "pod runAsNonRoot is not true");
    }
    const wantsToken = component === "scheduler";
    // The cut-turn-retry-since hook reads its Deployments with its own token.
    const mounts = wantsToken || componentOf(m) === CUT_TURN_RETRY_SINCE;
    // The isolation-check-targets hook patches its one ConfigMap with its own token.
    const hands =
      m.metadata.labels?.["app.kubernetes.io/component"] ===
      "isolation-check-targets";
    // The isolation-check-vm hook makes the second check with its own token.
    const expectMount =
      mounts || hands || componentOf(m) === ISOLATION_CHECK_VM;
    if (pod.automountServiceAccountToken !== expectMount) {
      fail(m, `automountServiceAccountToken is not ${expectMount}`);
    }
    for (const c of [...(pod.initContainers ?? []), ...pod.containers]) {
      const where = `container ${c.name}`;
      const sc = c.securityContext ?? {};
      if (sc.runAsNonRoot !== true) fail(m, `${where}: runAsNonRoot`);
      if (sc.allowPrivilegeEscalation !== false) {
        fail(m, `${where}: allowPrivilegeEscalation`);
      }
      if (sc.readOnlyRootFilesystem !== true) {
        fail(m, `${where}: readOnlyRootFilesystem`);
      }
      if (!sc.capabilities?.drop?.includes("ALL")) {
        fail(m, `${where}: capabilities.drop ALL`);
      }
      if (sc.seccompProfile?.type !== "RuntimeDefault") {
        fail(m, `${where}: seccompProfile RuntimeDefault`);
      }
      if (!c.resources?.requests?.memory || !c.resources?.limits?.memory) {
        fail(m, `${where}: memory request and limit`);
      }
      if (!DIGEST_REF.test(c.image)) {
        fail(m, `${where}: image ${c.image} is not repository@sha256:digest`);
      }
      // Long-running workloads only: a Job's pod has nothing to probe.
      if (m.kind === "Deployment" && !(c.readinessProbe && c.livenessProbe)) {
        fail(m, `${where}: readiness and liveness probes`);
      }
      // A role that waits for the api is not Ready, and a restart ends no wait.
      // The image of the release before knows --health only, so it comes first.
      if (["slack", "scheduler", "reconciler"].includes(componentOf(m) ?? "")) {
        const asked = [c.startupProbe, c.livenessProbe, c.readinessProbe].map(
          (probe) =>
            probe?.exec?.command
              ?.join(" ")
              .match(/--\w+|\|\|/g)
              ?.join(" "),
        );
        const alive = "--health || --alive";
        if (asked.join(", ") !== `${alive}, ${alive}, --health`) {
          fail(m, `${where}: probes ask ${asked.join(", ")}`);
        }
      }
    }
  }
  if (workloads < 5) {
    errors.push(`${label}: only ${workloads} workloads rendered`);
  }

  // checkCutTurnRetrySinceHook holds that hook's Role to its own rule,
  // checkWorkerRuntimeClass the isolation-check-vm hook's, and
  // render-check-worker-namespace.ts the isolation-check-targets hook's.
  const roles = manifests.filter(
    (m) =>
      m.kind === "Role" &&
      m.metadata.labels?.["app.kubernetes.io/component"] !==
        "isolation-check-targets" &&
      componentOf(m) !== ISOLATION_CHECK_VM &&
      componentOf(m) !== CUT_TURN_RETRY_SINCE,
  );
  if (roles.length !== (scheduler ? 1 : 0)) {
    errors.push(
      `${label}: expected ${scheduler ? 1 : 0} Role, got ${roles.length}`,
    );
  }
  for (const role of roles) {
    const got: Record<string, string[]> = {};
    for (const rule of role.rules ?? []) {
      if (JSON.stringify(rule.apiGroups) !== '[""]') {
        fail(role, `rule outside the core API group: ${JSON.stringify(rule)}`);
      }
      for (const resource of rule.resources) {
        got[resource] = [...(got[resource] ?? []), ...rule.verbs].sort();
      }
    }
    if (JSON.stringify(got) !== JSON.stringify(SCHEDULER_RULES)) {
      fail(role, `rules ${JSON.stringify(got)} are not the contract's`);
    }
  }
  const schedulers = manifests.filter(
    (m) =>
      m.kind === "Deployment" &&
      m.metadata.labels?.["app.kubernetes.io/component"] === "scheduler",
  );
  if (schedulers.length !== (scheduler ? 1 : 0)) {
    errors.push(`${label}: expected ${scheduler ? 1 : 0} scheduler Deployment`);
  }
  for (const m of schedulers) {
    const variables: { name: string; value?: string }[] =
      podSpecOf(m).containers[0].env ?? [];
    const backend = variables.find((v) => v.name === "EXECUTION_BACKEND");
    if (backend?.value !== "kubernetes") {
      fail(m, "EXECUTION_BACKEND is not kubernetes");
    }
    const disk = variables.find(
      (v) => v.name === "EXECUTION_K8S_WORKER_EPHEMERAL_STORAGE_MB",
    );
    if (!/^[1-9]\d*$/.test(disk?.value ?? "")) {
      fail(m, "worker ephemeral-storage is not a positive MB count");
    }
  }

  // Worker Pods have no controller, so the budget takes only a whole-number
  // minAvailable; one at the int32 top allows no eviction at all. Off by
  // default: it stalls a node drain. The api's and the egress proxy's budgets
  // are checked by checkAvailability.
  const budgets = manifests.filter(
    (m) =>
      m.kind === "PodDisruptionBudget" &&
      !["api", "egress-proxy"].includes(
        m.spec.selector?.matchLabels?.["app.kubernetes.io/component"],
      ),
  );
  const wantBudgets = scheduler && workerBudget ? 1 : 0;
  if (budgets.length !== wantBudgets) {
    errors.push(
      `${label}: expected ${wantBudgets} PodDisruptionBudget, got ${budgets.length}`,
    );
  }
  for (const budget of budgets) {
    const selector = budget.spec.selector?.matchLabels ?? {};
    const want = {
      ...WORKER_LABELS,
      "werft.installation": selector["werft.installation"],
    };
    if (
      !selector["werft.installation"] ||
      JSON.stringify(Object.entries(selector).sort()) !==
        JSON.stringify(Object.entries(want).sort()) ||
      // Launches only: the isolation check's Pod has the labels above.
      JSON.stringify(budget.spec.selector.matchExpressions) !==
        '[{"key":"werft.session-execution-id","operator":"Exists"}]'
    ) {
      fail(budget, `selector ${JSON.stringify(budget.spec.selector)}`);
    }
    if (
      budget.spec.minAvailable !== 2147483647 ||
      budget.spec.maxUnavailable !== undefined
    ) {
      fail(budget, "must allow no worker eviction (minAvailable 2147483647)");
    }
  }

  const workerPolicy = manifests.find(
    (m) =>
      m.kind === "NetworkPolicy" &&
      m.spec.podSelector?.matchLabels?.["app.kubernetes.io/component"] ===
        "worker",
  );
  if (workerPolicy === undefined) {
    errors.push(`${label}: no worker NetworkPolicy`);
  } else {
    const spec = workerPolicy.spec;
    const selector = spec.podSelector.matchLabels;
    for (const [key, value] of Object.entries(WORKER_LABELS)) {
      if (selector[key] !== value) fail(workerPolicy, `selector ${key}`);
    }
    if (!selector["werft.installation"]) {
      fail(workerPolicy, "selector has no installation label");
    }
    if (
      JSON.stringify([...spec.policyTypes].sort()) !== '["Egress","Ingress"]' ||
      (spec.ingress ?? []).length !== 0
    ) {
      fail(workerPolicy, "must deny all ingress and restrict egress");
    }
    const targets = (spec.egress ?? []).map((rule: PolicyRule) => ({
      component:
        rule.to?.[0]?.podSelector?.matchLabels?.[
          "app.kubernetes.io/component"
        ] ?? rule.to?.[0]?.podSelector?.matchLabels?.["k8s-app"],
      namespaceSelector: rule.to?.[0]?.namespaceSelector,
      ports: (rule.ports ?? []).map((p) => `${p.protocol}/${p.port}`),
      peers: rule.to?.length ?? 0,
    }));
    const expected = [
      {
        component: "egress-proxy",
        // The proxy is in the release namespace, so workers of a namespace of
        // their own name that one namespace: `{}` would be every namespace,
        // and another name a namespace the proxy is not in.
        namespaceSelector: separateWorkers
          ? {
              matchLabels: { "kubernetes.io/metadata.name": RELEASE_NAMESPACE },
            }
          : undefined,
        ports: ["TCP/3128", "TCP/3129"],
        peers: 1,
      },
    ];
    const dns = (spec.egress ?? []).some((rule: PolicyRule) =>
      // No port is every port.
      ((rule.ports ?? [{}]) as { port?: number }[]).some(
        (p) => p.port === undefined || p.port === 53,
      ),
    );
    if (dns) {
      fail(workerPolicy, "egress reaches DNS: a query is a way out");
    }
    if (JSON.stringify(targets) !== JSON.stringify(expected)) {
      fail(workerPolicy, `egress ${JSON.stringify(targets)}`);
    }
  }

  const apiPolicy = manifests.find(
    (m) =>
      m.kind === "NetworkPolicy" &&
      m.spec.podSelector?.matchLabels?.["app.kubernetes.io/component"] ===
        "api",
  );
  const authorizerRule = apiPolicy?.spec.ingress?.find((rule: PolicyRule) =>
    rule.ports?.some((p) => p.port === 3100),
  );
  if (
    authorizerRule?.from?.length !== 1 ||
    authorizerRule.from[0].podSelector?.matchLabels?.[
      "app.kubernetes.io/component"
    ] !== "egress-proxy"
  ) {
    errors.push(`${label}: api 3100 must admit the egress proxy alone`);
  }
  for (const service of manifests.filter((m) => m.kind === "Service")) {
    if (
      // A Service may carry nothing: the conversation runtime's has no port.
      (service.spec.ports ?? []).some((p: Port) => p.port === 3100) &&
      service.spec.type !== "ClusterIP"
    ) {
      fail(service, "the authorizer must stay ClusterIP");
    }
  }
  // /internal is the api's 3200 alone: its own ClusterIP Service, the proxy
  // the one peer, and where every gateway URL points.
  const internalRule = apiPolicy?.spec.ingress?.find((rule: PolicyRule) =>
    rule.ports?.some((p) => p.port === 3200),
  );
  if (
    internalRule?.from?.length !== 1 ||
    internalRule.from[0].podSelector?.matchLabels?.[
      "app.kubernetes.io/component"
    ] !== "egress-proxy" ||
    internalRule.ports?.length !== 1
  ) {
    errors.push(`${label}: api 3200 must admit the egress proxy alone`);
  }
  const internalServices = manifests.filter(
    (m) =>
      m.kind === "Service" &&
      (m.spec.ports ?? []).some((p: Port) => p.port === 3200),
  );
  const internalService = internalServices[0];
  if (
    internalServices.length !== 1 ||
    internalService.spec.type !== "ClusterIP" ||
    internalService.spec.ports.map((p: Port) => p.port).join() !== "3200,4319"
  ) {
    errors.push(
      `${label}: exactly one ClusterIP Service carries 3200, with the telemetry ingest and nothing else`,
    );
  } else {
    const gateway = `http://${internalService.metadata.name}:3200`;
    for (const m of manifests.filter((m) => m.kind === "Deployment")) {
      for (const container of podSpecOf(m).containers) {
        for (const variable of container.env ?? []) {
          if (
            variable.name === "WORKER_GATEWAY_URL" &&
            variable.value !== gateway
          ) {
            fail(m, `WORKER_GATEWAY_URL is not ${gateway}`);
          }
        }
      }
    }
  }
  return errors;
}

const OBJECT_STORE_KEYS = ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"];
const IRSA_ROLE = "eks.amazonaws.com/role-arn";

/**
 * Static S3 keys reach the api and its object store jobs exactly when `keys`, and
 * no other workload ever. Without them the api's ServiceAccount must carry
 * an IRSA role, or nothing could sign the object store.
 */
function checkObjectStoreKeys(
  label: string,
  manifests: Manifest[],
  keys: boolean,
): string[] {
  const errors: string[] = [];
  const holders = CHECKPOINT_STORAGE_HOLDERS;
  for (const m of manifests) {
    const pod = podSpecOf(m);
    if (pod === undefined) continue;
    const component = m.metadata.labels?.["app.kubernetes.io/component"] ?? "";
    for (const c of [...(pod.initContainers ?? []), ...pod.containers]) {
      const names = new Set((c.env ?? []).map((v: { name: string }) => v.name));
      const got = OBJECT_STORE_KEYS.filter((name) => names.has(name));
      const want = keys && holders.includes(component) ? OBJECT_STORE_KEYS : [];
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        errors.push(
          `${label}: ${m.kind}/${m.metadata.name}: container ${c.name} has AWS keys ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`,
        );
      }
    }
  }
  const apiAccount = manifests.find(
    (m) =>
      m.kind === "ServiceAccount" &&
      m.metadata.labels?.["app.kubernetes.io/component"] === "api",
  ) as
    | (Manifest & { metadata: { annotations?: Record<string, string> } })
    | undefined;
  if (!keys && !apiAccount?.metadata.annotations?.[IRSA_ROLE]) {
    errors.push(
      `${label}: no static keys and no IRSA role on the api ServiceAccount`,
    );
  }
  return errors;
}

// What checkpointStorageConfigFromEnv (apps/control-host/src/api/
// checkpoints.ts) reads, by the values key that sets it. The api and its
// object store jobs must read one bucket, mode and set of keys, or a job holds,
// releases, archives or purges objects the api does not read.
const CHECKPOINT_STORAGE_ENV: Record<string, string> = {
  S3_BUCKET: "config.checkpoints.bucket",
  AWS_REGION: "config.aws.region",
  AWS_ENDPOINT_URL: "config.aws.endpointUrl",
  AWS_ACCESS_KEY_ID: "secrets.objectStoreKeys",
  AWS_SECRET_ACCESS_KEY: "secrets.objectStoreKeys",
  CHECKPOINT_OBJECT_STORE: "config.checkpoints.objectStore",
  CHECKPOINT_OBJECT_PROTECTION: "config.checkpoints.protection",
  CHECKPOINT_OBJECT_ENCRYPTION_CHECK: "config.checkpoints.encryptionCheck",
  CHECKPOINT_OBJECTS_LOST: "config.checkpoints.objectsLost",
  INSTALLATION_PROFILE: "config.installation.profile",
};
const CHECKPOINT_STORAGE_HOLDERS = [
  "api",
  "reconciler",
  "checkpoint-gc",
  "session-archive",
  "session-purge",
];

function checkCheckpointStorage(
  label: string,
  manifests: Manifest[],
  want: Record<string, string>,
): string[] {
  const errors: string[] = [];
  const rendered = new Map<string, string>();
  for (const m of manifests) {
    const component = m.metadata.labels?.["app.kubernetes.io/component"] ?? "";
    const pod = podSpecOf(m);
    if (pod === undefined || !CHECKPOINT_STORAGE_HOLDERS.includes(component)) {
      continue;
    }
    const env: EnvVar[] = (pod.containers[0].env ?? []).filter(
      (v: EnvVar) => v.name in CHECKPOINT_STORAGE_ENV,
    );
    const names = env.map((v) => v.name);
    if (new Set(names).size !== names.length) {
      errors.push(
        `${label}: ${component} sets a checkpoint storage variable twice: ${names.join(", ")}`,
      );
    }
    for (const [name, value] of Object.entries(want)) {
      const got = env.findLast((v) => v.name === name)?.value;
      if (got !== value) {
        errors.push(`${label}: ${component} ${name} is ${got}, not ${value}`);
      }
    }
    rendered.set(
      component,
      JSON.stringify(
        env
          .map((v) => [v.name, v.value ?? v.valueFrom])
          .sort(([a], [b]) => String(a).localeCompare(String(b))),
      ),
    );
  }
  const api = rendered.get("api");
  for (const component of CHECKPOINT_STORAGE_HOLDERS) {
    const got = rendered.get(component);
    if (got === undefined) {
      errors.push(`${label}: no ${component} rendered`);
    } else if (got !== api) {
      errors.push(
        `${label}: ${component} reads checkpoint storage ${got}, the api ${api}`,
      );
    }
  }
  return errors;
}

const SECRET_KEY = "PLATFORM_SECRET_KEY";

const SECRET_KEY_HOLDERS = ["api", "slack"];

function checkSecretKey(
  label: string,
  manifests: Manifest[],
  slack: boolean,
): string[] {
  const errors: string[] = [];
  const holders: Record<string, number> = { api: 0, slack: 0 };
  for (const m of manifests) {
    const pod = podSpecOf(m);
    if (pod === undefined) continue;
    const component = m.metadata.labels?.["app.kubernetes.io/component"] ?? "";
    for (const c of [...(pod.initContainers ?? []), ...pod.containers]) {
      const entry = (c.env ?? []).find((v: EnvVar) => v.name === SECRET_KEY);
      if (entry === undefined) continue;
      const where = `${label}: ${m.kind}/${m.metadata.name}: container ${c.name}`;
      if (!SECRET_KEY_HOLDERS.includes(component) || c.name !== component) {
        errors.push(`${where} has ${SECRET_KEY}`);
        continue;
      }
      holders[component] = (holders[component] ?? 0) + 1;
      if (
        entry.valueFrom?.secretKeyRef === undefined ||
        entry.valueFrom.secretKeyRef.optional === true
      ) {
        errors.push(`${where}: ${SECRET_KEY} is not a required secretKeyRef`);
      }
    }
  }
  const want: Record<string, number> = { api: 1, slack: slack ? 1 : 0 };
  for (const holder of SECRET_KEY_HOLDERS) {
    if (holders[holder] !== want[holder]) {
      errors.push(
        `${label}: ${SECRET_KEY} is on ${holders[holder]} ${holder} containers, expected ${want[holder]}`,
      );
    }
  }
  return errors;
}

/** The two that connect as the tables' owner; every other workload is werft_app. */
const OWNER_DATABASE_COMPONENTS = ["migrate", "upgrade-check"];
/** The default render's werft_app workloads, in render order (metrics off). */
const APP_DATABASE_APPS = [
  "api",
  "reconciler",
  "scheduler",
  "slack",
  "checkpoint-gc",
  "session-archive",
  "session-purge",
  "cut-turn-retry-since",
];

/**
 * Who connects to the database as whom: `apps` are the components, in render
 * order, whose DATABASE_URL is the Secret's APP_DATABASE_URL (role werft_app).
 * The owner's key reaches migrate and the upgrade check alone, and migrate
 * checks the apps' key first, then prepares the role between the migration
 * and the carry.
 */
function checkAppDatabase(
  label: string,
  manifests: Manifest[],
  apps: string[],
): string[] {
  const errors: string[] = [];
  const onApp: string[] = [];
  for (const m of manifests) {
    const pod = podSpecOf(m);
    if (pod === undefined) continue;
    const component = componentOf(m);
    const owner = OWNER_DATABASE_COMPONENTS.includes(component);
    for (const c of [...(pod.initContainers ?? []), ...pod.containers]) {
      const where = `${label}: ${m.kind}/${m.metadata.name}: container ${c.name}`;
      const env: EnvVar[] = c.env ?? [];
      const keyOf = (name: string) =>
        env.find((v) => v.name === name)?.valueFrom?.secretKeyRef;
      const url = keyOf("DATABASE_URL");
      if (url === undefined) continue;
      const want = owner ? "DATABASE_URL" : "APP_DATABASE_URL";
      if (url.key !== want || url.optional === true) {
        errors.push(
          `${where}: DATABASE_URL is ${url.optional ? "optional " : ""}key ${url.key}, not ${want}`,
        );
      }
      if (!owner) onApp.push(component);
      const reads = env.flatMap((v) => v.valueFrom?.secretKeyRef?.key ?? []);
      if (!owner && reads.includes("DATABASE_URL")) {
        errors.push(`${where}: reads the owner's DATABASE_URL`);
      }
      if (component !== "migrate") continue;
      const app = keyOf("APP_DATABASE_URL");
      if (app?.key !== "APP_DATABASE_URL" || app.optional !== true) {
        errors.push(
          `${where}: APP_DATABASE_URL is not the optional key APP_DATABASE_URL`,
        );
      }
      const script: string = (c.args ?? []).join(" ");
      let from = 0;
      const inOrder = [
        "packages/db/src/app-role.ts --check &&",
        "installation-config-carry.ts --before-migrate &&",
        "db:migrate",
        "packages/db/src/app-role.ts",
        "installation-config-carry.ts",
        "packages/db/src/sessions/audit-export-key.ts",
      ].every((step) => {
        const at = script.indexOf(step, from);
        from = at + step.length;
        return at >= 0;
      });
      if (!inOrder) {
        errors.push(
          `${where}: does not check the snapshot carry and the apps' key before the migration and run the role step between the migration and the carry`,
        );
      }
    }
  }
  if (JSON.stringify(onApp) !== JSON.stringify(apps)) {
    errors.push(
      `${label}: werft_app connects ${JSON.stringify(onApp)}, not ${JSON.stringify(apps)}`,
    );
  }
  return errors;
}

/**
 * The audit export's key: made anew by each render as a hook Secret between
 * the ExternalSecret (-10) and migrate, and given as an optional read-only
 * file to migrate and the reconciler alone. No other Pod names the Secret.
 */
function checkAuditExportKey(label: string, args: string[]): string[] {
  const errors: string[] = [];
  const fail = (message: string) =>
    errors.push(`${label}: audit export key: ${message}`);
  const renders = [0, 1].map(
    () =>
      Bun.YAML.parse(helmTemplateAsMade(args).out) as (
        | (Manifest & { stringData?: Record<string, string> })
        | null
      )[],
  );
  const [first, second] = renders.map((manifests) =>
    manifests.find(
      (m) => m?.kind === "Secret" && componentOf(m) === "audit-export-key",
    ),
  );
  if (!first || !second) return [`${label}: audit export key: no Secret`];
  const key = first.stringData?.key ?? "";
  if (!/^[A-Za-z0-9]{64}$/.test(key) || key === second.stringData?.key) {
    fail("not 64 letters and digits made anew by each render");
  }
  const hook = first.metadata.annotations ?? {};
  const migrate = renders[0]?.find((m) => m && componentOf(m) === "migrate");
  const weight = Number(hook["helm.sh/hook-weight"]);
  if (
    hook["helm.sh/hook"] !== "pre-install,pre-upgrade" ||
    hook["helm.sh/hook-delete-policy"] !== "before-hook-creation" ||
    !(weight > -10) ||
    !(
      weight <
      Number(
        migrate?.metadata.annotations?.["helm.sh/hook-weight"] ?? Number.NaN,
      )
    )
  ) {
    fail("not a hook run between the ExternalSecret and migrate");
  }
  const step = "packages/db/src/sessions/audit-export-key.ts";
  if (
    !JSON.stringify(migrate).includes(
      `if [ -e ${step} ]; then bun run ${step}; fi`,
    )
  ) {
    fail("migrate does not pass over the step in an image without its file");
  }
  const readers: string[] = [];
  for (const m of renders[0] ?? []) {
    if (!m || m === first) continue;
    if (!JSON.stringify(m).includes(first.metadata.name)) continue;
    const component = componentOf(m);
    readers.push(component);
    const pod = podSpecOf(m);
    const volume = pod?.volumes?.find(
      (v: { secret?: { secretName?: string } }) =>
        v.secret?.secretName === first.metadata.name,
    );
    const mount = pod?.containers?.[0]?.volumeMounts?.find(
      (each: { name: string }) => each.name === volume?.name,
    );
    if (
      volume?.secret.optional !== true ||
      mount?.mountPath !== "/run/werft/audit-export" ||
      mount.readOnly !== true
    ) {
      fail(`${component} does not mount it as an optional read-only file`);
    }
  }
  if (readers.sort().join() !== "migrate,reconciler") {
    fail(`given to ${readers.join() || "nobody"}, not migrate and reconciler`);
  }
  return errors;
}

const SLACK_EGRESS = ["UDP/53", "TCP/53", "TCP/443", "TCP/5432", "TCP/4319"];
const SLACK_SECRETS = ["APP_DATABASE_URL", SECRET_KEY];

function checkSlack(
  label: string,
  manifests: Manifest[],
  enabled: boolean,
): string[] {
  const errors: string[] = [];
  const want = enabled ? 1 : 0;
  const ofSlack = (kind: string) =>
    manifests.filter(
      (m) =>
        m.kind === kind &&
        m.metadata.labels?.["app.kubernetes.io/component"] === "slack",
    );
  for (const kind of ["Deployment", "NetworkPolicy", "ServiceAccount"]) {
    const got = ofSlack(kind).length;
    if (got !== want) {
      errors.push(`${label}: expected ${want} slack ${kind}, got ${got}`);
    }
  }
  for (const m of ofSlack("Deployment")) {
    const where = `${label}: ${m.kind}/${m.metadata.name}`;
    const pod = podSpecOf(m);
    if (pod.serviceAccountName !== m.metadata.name) {
      errors.push(
        `${where}: runs as ${pod.serviceAccountName}, not its own service account ${m.metadata.name}`,
      );
    }
    for (const c of [...(pod.initContainers ?? []), ...pod.containers]) {
      const secrets = (c.env ?? [])
        .filter((v: EnvVar) => v.valueFrom?.secretKeyRef !== undefined)
        .map((v: SecretEnvVar) => v.valueFrom.secretKeyRef.key as string);
      const extra = secrets.filter((key) => !SLACK_SECRETS.includes(key));
      if (extra.length > 0 || (c.envFrom ?? []).length > 0) {
        errors.push(
          `${where}: container ${c.name} holds Secret keys ${JSON.stringify(extra)} beyond ${JSON.stringify(SLACK_SECRETS)}`,
        );
      }
    }
  }
  for (const policy of ofSlack("NetworkPolicy")) {
    const spec = policy.spec;
    const ports = (spec.egress ?? []).flatMap((rule: PolicyRule) => {
      if (rule.ports === undefined) return ["any port"];
      return rule.ports.map((p) => `${p.protocol}/${p.port}`);
    });
    if (
      JSON.stringify(spec.policyTypes) !== '["Egress"]' ||
      JSON.stringify(ports) !== JSON.stringify(SLACK_EGRESS)
    ) {
      errors.push(
        `${label}: NetworkPolicy/${policy.metadata.name}: egress ${JSON.stringify(ports)} is not ${JSON.stringify(SLACK_EGRESS)}`,
      );
    }
  }
  return errors;
}

/**
 * A role given to the api and slack ServiceAccounts reaches the api, its jobs
 * and slack, and no other Pod, beside static object store keys or without
 * them, and with the External Secrets Operator writing the Secret.
 */
function checkApiAndSlackRoles(keys: boolean): string[] {
  const label = `api and slack roles (static keys ${keys ? "on" : "off"})`;
  const role = (component: string) =>
    `arn:aws:iam::123456789012:role/${component}`;
  const manifests = render([
    "-f",
    ciDigests,
    "-f",
    awsExample,
    "--set",
    `secrets.objectStoreKeys=${keys}`,
    ...["api", "slack"].flatMap((component) => [
      "--set-json",
      `serviceAccounts.${component}.annotations=${JSON.stringify({ [IRSA_ROLE]: role(component) })}`,
    ]),
  ]);
  const errors = [
    ...checkObjectStoreKeys(label, manifests, keys),
    ...checkSlack(label, manifests, true),
  ];
  const componentOf = (m: Manifest) =>
    m.metadata.labels?.["app.kubernetes.io/component"] ?? "";
  const roles = new Map(
    manifests
      .filter((m) => m.kind === "ServiceAccount")
      .map((m) => [
        m.metadata.name,
        (m.metadata as { annotations?: Record<string, string> }).annotations?.[
          IRSA_ROLE
        ],
      ]),
  );
  const given: Record<string, string[]> = {};
  for (const m of manifests) {
    const got = roles.get(podSpecOf(m)?.serviceAccountName);
    if (got !== undefined) given[got] = [...(given[got] ?? []), componentOf(m)];
  }
  const want = {
    [role("api")]: ["api", "checkpoint-gc", "session-archive", "session-purge"],
    [role("slack")]: ["slack"],
  };
  for (const [name, components] of Object.entries(want)) {
    const got = (given[name] ?? []).sort();
    if (JSON.stringify(got) !== JSON.stringify(components)) {
      errors.push(
        `${label}: ${name} reaches ${JSON.stringify(got)}, not ${JSON.stringify(components)}`,
      );
    }
  }
  const others = Object.keys(given).filter((name) => !(name in want));
  if (others.length > 0) errors.push(`${label}: also given ${others.join()}`);
  if (!manifests.some((m) => m.kind === "ExternalSecret")) {
    errors.push(`${label}: no ExternalSecret rendered`);
  }
  return errors;
}

const ENROLL_TOKEN_VOLUME = "enroll-token";
const API_OWN_ACCOUNT_VOLUME = "own-account";

// All the conversation runtime's container is given: where the api and the
// proxy are.
const CONVERSATION_RUNTIME_ENV = [
  "CONVERSATION_TOPICS_DIR",
  "WORKER_GATEWAY_URL",
  "WORKER_EGRESS_CREDENTIAL_URL",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "NODE_USE_ENV_PROXY",
  "LOG_FORMAT",
  "LOG_LEVEL",
];

/**
 * The conversation runtime, rendered only when it is on: one replica
 * held as a worker Pod is (the egress proxy alone, no resolver, nothing in),
 * with no Secret key and no volume that outlives it: it enrols for its bearer.
 */
function checkConversationRuntime(
  label: string,
  manifests: Manifest[],
  enabled: boolean,
): string[] {
  const errors: string[] = [];
  const componentOf = (m: Manifest) =>
    m.metadata.labels?.["app.kubernetes.io/component"];
  const ofRuntime = (kind: string) =>
    manifests.filter(
      (m) => m.kind === kind && componentOf(m) === "conversation-runtime",
    );
  const want = enabled ? 1 : 0;
  for (const kind of ["Deployment", "NetworkPolicy", "Service"]) {
    const got = ofRuntime(kind).length;
    if (got !== want) {
      errors.push(
        `${label}: expected ${want} conversation runtime ${kind}, got ${got}`,
      );
    }
  }
  // Its Pod reports no address of its own: a name that answers with it,
  // unready or not, and carries nothing to it is how the API holds its
  // address off a private upstream (checkComponentHosts holds the name to
  // the list).
  for (const service of ofRuntime("Service")) {
    if (
      service.spec.clusterIP !== "None" ||
      service.spec.publishNotReadyAddresses !== true ||
      service.spec.ports !== undefined ||
      service.spec.selector?.["app.kubernetes.io/component"] !==
        "conversation-runtime"
    ) {
      errors.push(
        `${label}: the conversation runtime's Service is not headless over its own Pods, unready ones included, with no port`,
      );
    }
  }
  const api = manifests.find(
    (m) => m.kind === "Deployment" && componentOf(m) === "api",
  );
  const apiEnv: EnvVar[] =
    api === undefined ? [] : (podSpecOf(api).containers[0].env ?? []);
  if (apiEnv.some((v) => v.name.startsWith("CONVERSATION_RUNTIME_TOKEN"))) {
    errors.push(`${label}: the api is handed a shared runtime bearer`);
  }
  // The api reads who it is off its own account token, which its Pod keeps
  // unmounted by default: a volume of the token and the cluster's CA, there
  // exactly when the runtime is.
  const apiPod = api === undefined ? undefined : podSpecOf(api);
  const ownAccount = (apiPod?.volumes ?? []).find(
    (volume: { name: string }) => volume.name === API_OWN_ACCOUNT_VOLUME,
  );
  if ((ownAccount !== undefined) !== enabled) {
    errors.push(
      `${label}: the api ${enabled ? "lacks" : "holds"} its own account token volume`,
    );
  }
  if (ownAccount !== undefined) {
    const sources: Array<{
      serviceAccountToken?: {
        audience?: string;
        path?: string;
        expirationSeconds?: number;
      };
      configMap?: { name?: string };
    }> = ownAccount.projected?.sources ?? [];
    const mount = (apiPod.containers[0].volumeMounts ?? []).find(
      (m: { name: string }) => m.name === API_OWN_ACCOUNT_VOLUME,
    );
    if (
      sources.length !== 2 ||
      sources[0]?.serviceAccountToken?.audience !== undefined ||
      sources[0]?.serviceAccountToken?.path !== "token" ||
      sources[0]?.serviceAccountToken?.expirationSeconds !== 3600 ||
      sources[1]?.configMap?.name !== "kube-root-ca.crt" ||
      mount?.mountPath !== "/var/run/secrets/kubernetes.io/serviceaccount" ||
      mount.readOnly !== true
    ) {
      errors.push(
        `${label}: the api's own account volume is not its token (default audience) and the cluster's CA, read-only where the api reads them`,
      );
    }
  }
  // The enrolment socket's folder is a Compose volume. No Pod of this chart
  // mounts anything there, so no other Pod can reach a socket the api opens,
  // and the api opens none where nothing is mounted.
  for (const m of manifests) {
    const pod = podSpecOf(m);
    for (const c of [
      ...(pod?.initContainers ?? []),
      ...(pod?.containers ?? []),
    ]) {
      for (const mount of c.volumeMounts ?? []) {
        if (
          typeof mount.mountPath === "string" &&
          mount.mountPath.startsWith("/run/werft-conversation-runtime")
        ) {
          errors.push(
            `${label}: ${m.kind}/${m.metadata.name} container ${c.name} mounts ${mount.mountPath}, the enrolment socket's folder`,
          );
        }
      }
    }
  }
  // The runtime's own service account is there exactly when it is.
  const accounts = manifests.filter(
    (m) =>
      m.kind === "ServiceAccount" && componentOf(m) === "conversation-runtime",
  );
  if (accounts.length !== want) {
    errors.push(
      `${label}: expected ${want} conversation runtime ServiceAccount, got ${accounts.length}`,
    );
  }
  const proxyPolicy = manifests.find(
    (m) =>
      m.kind === "NetworkPolicy" &&
      m.spec.podSelector?.matchLabels?.["app.kubernetes.io/component"] ===
        "egress-proxy",
  );
  const admitted = (proxyPolicy?.spec.ingress ?? []).some(
    (rule: { from?: Peer[] }) =>
      (rule.from ?? []).some(
        (peer) =>
          peer.podSelector?.matchLabels?.["app.kubernetes.io/component"] ===
          "conversation-runtime",
      ),
  );
  if (admitted !== enabled) {
    errors.push(
      `${label}: the egress proxy ${enabled ? "does not admit" : "admits"} the conversation runtime`,
    );
  }
  for (const m of ofRuntime("Deployment")) {
    const where = `${label}: ${m.kind}/${m.metadata.name}`;
    const pod = podSpecOf(m);
    if (m.spec.replicas !== 1) errors.push(`${where}: replicas is not 1`);
    if (pod.dnsPolicy !== "None") {
      errors.push(`${where}: has a resolver: a query is a way out`);
    }
    // Its own account, which the api tells from every other by name.
    if (pod.serviceAccountName !== m.metadata.name) {
      errors.push(
        `${where}: runs as ${pod.serviceAccountName}, not its own service account ${m.metadata.name}`,
      );
    }
    for (const volume of pod.volumes ?? []) {
      if (volume.name === ENROLL_TOKEN_VOLUME) {
        // The one token it carries, made out to enrolment alone.
        const sources: Array<{
          serviceAccountToken?: {
            audience?: string;
            path?: string;
            expirationSeconds?: number;
          };
        }> = volume.projected?.sources ?? [];
        const token = sources[0]?.serviceAccountToken;
        if (
          sources.length !== 1 ||
          token?.audience !== "werft-conversation-runtime" ||
          token.path !== "token" ||
          token.expirationSeconds !== 3600
        ) {
          errors.push(
            `${where}: volume ${volume.name} is not one service account token for the audience of enrolment`,
          );
        }
      } else if (volume.emptyDir === undefined) {
        errors.push(`${where}: volume ${volume.name} is not an emptyDir`);
      }
    }
    const enrollMount = (pod.containers[0].volumeMounts ?? []).find(
      (mount: { name: string }) => mount.name === ENROLL_TOKEN_VOLUME,
    );
    if (
      enrollMount?.mountPath !==
        "/var/run/secrets/werft/conversation-runtime" ||
      enrollMount.readOnly !== true
    ) {
      errors.push(
        `${where}: the enrolment token is not mounted read-only where the runtime reads it`,
      );
    }
    // The worker image declares /workspace a volume: unmasked, the container
    // runtime hands the Pod a writable one of its own.
    const workspace = (pod.containers[0].volumeMounts ?? []).find(
      (mount: { mountPath: string }) => mount.mountPath === "/workspace",
    );
    if (workspace?.readOnly !== true) {
      errors.push(`${where}: /workspace is not masked read-only`);
    }
    for (const c of [...(pod.initContainers ?? []), ...pod.containers]) {
      const env: EnvVar[] = c.env ?? [];
      const names = env.map((v) => v.name);
      if (JSON.stringify(names) !== JSON.stringify(CONVERSATION_RUNTIME_ENV)) {
        errors.push(
          `${where}: container ${c.name} env ${JSON.stringify(names)} is not ${JSON.stringify(CONVERSATION_RUNTIME_ENV)}`,
        );
      }
      const secrets = env
        .filter((v) => v.valueFrom !== undefined)
        .map((v) => v.valueFrom?.secretKeyRef?.key);
      if (secrets.length > 0 || (c.envFrom ?? []).length > 0) {
        errors.push(
          `${where}: container ${c.name} reads ${JSON.stringify(secrets)} from the cluster, not nothing`,
        );
      }
      const proxy = env.find((v) => v.name === "HTTP_PROXY")?.value ?? "";
      // The Service's address by its variable: the Pod cannot look a name up.
      if (
        !/^http:\/\/\$\([A-Z0-9_]+_EGRESS_PROXY_SERVICE_HOST\):3128$/.test(
          proxy,
        )
      ) {
        errors.push(
          `${where}: HTTP_PROXY ${proxy} is not the proxy Service's address`,
        );
      }
    }
  }
  for (const policy of ofRuntime("NetworkPolicy")) {
    const spec = policy.spec;
    const egress = (spec.egress ?? []).map((rule: PolicyRule) => ({
      to: (rule.to ?? []).map(
        (peer) =>
          peer.podSelector?.matchLabels?.["app.kubernetes.io/component"],
      ),
      ports: (rule.ports ?? []).map((p) => `${p.protocol}/${p.port}`),
    }));
    if (
      JSON.stringify([...spec.policyTypes].sort()) !== '["Egress","Ingress"]' ||
      (spec.ingress ?? []).length !== 0 ||
      JSON.stringify(egress) !==
        '[{"to":["egress-proxy"],"ports":["TCP/3128","TCP/3129"]}]'
    ) {
      errors.push(
        `${label}: NetworkPolicy/${policy.metadata.name}: must deny all ingress and reach the egress proxy alone, got ${JSON.stringify(egress)}`,
      );
    }
  }
  return errors;
}

const WORKER_IMAGE_ROLES = ["api", "slack", "scheduler"];

/**
 * The api and slack judge release spec pins by the worker images' runtimes and the
 * scheduler picks each session's image by them: all three get the same
 * values, and only the scheduler, which launches on it, the previous image.
 */
function checkWorkerImages(
  label: string,
  manifests: Manifest[],
  want: {
    runtime?: string;
    previousRuntime?: string;
    previousImage?: string;
    /** The scheduler's WORKER_IMAGE, checked only when given. */
    image?: string;
    /** images.workers: WORKER_IMAGES on all three, and no WORKER_IMAGE. */
    list?: string;
  },
): string[] {
  const errors: string[] = [];
  for (const role of WORKER_IMAGE_ROLES) {
    const deployments = manifests.filter(
      (m) =>
        m.kind === "Deployment" &&
        m.metadata.labels?.["app.kubernetes.io/component"] === role,
    );
    if (deployments.length !== 1) {
      errors.push(`${label}: expected 1 ${role} Deployment`);
      continue;
    }
    const [deployment] = deployments as [Manifest];
    const env = new Map<string, string>(
      podSpecOf(deployment)
        .containers.flatMap((c: Container) => c.env ?? [])
        .map((v: EnvVar) => [v.name, v.value]),
    );
    const expected: [string, string | undefined][] = [
      ["WORKER_IMAGE_RUNTIME", want.runtime],
      ["WORKER_IMAGE_PREVIOUS_RUNTIME", want.previousRuntime],
      [
        "WORKER_IMAGE_PREVIOUS",
        role === "scheduler" ? want.previousImage : undefined,
      ],
      ["WORKER_IMAGES", want.list],
      ...(want.list === undefined
        ? []
        : [["WORKER_IMAGE", undefined] as [string, undefined]]),
      ...(want.image === undefined
        ? []
        : [
            ["WORKER_IMAGE", role === "scheduler" ? want.image : undefined] as [
              string,
              string | undefined,
            ],
          ]),
    ];
    for (const [name, value] of expected) {
      if (env.get(name) !== value) {
        errors.push(
          `${label}: ${role} ${name} is ${JSON.stringify(env.get(name))}, not ${JSON.stringify(value)}`,
        );
      }
    }
  }
  return errors;
}

// The api's public mounts (apps/control-host/src/api/app.ts). /internal is
// the workers' gateway and must never be reachable from the load balancer.
const PUBLIC_PATHS = [
  "Prefix /v1",
  "Prefix /v1/slack/events",
  "Prefix /v1/slack/interactions",
  "Prefix /docs",
  "Exact /healthz",
  "Exact /readyz",
];
// With the web console on, "/" would match /internal too, so an ALB
// fixed-response 404 on /internal has to come first. The controller ranks
// the longer Prefix first anyway; the spec order holds that on its face.
// Any other controller sends it on, to a port that has no /internal route.
const OTHER_CONSOLE_PATHS = [...PUBLIC_PATHS, "Prefix /"];
const CONSOLE_PATHS = ["Prefix /internal", ...OTHER_CONSOLE_PATHS];
const ALB_ACTION = "alb.ingress.kubernetes.io/actions.";
const BLOCK_ACTION = {
  type: "fixed-response",
  fixedResponseConfig: { contentType: "text/plain", statusCode: "404" },
};
// Extra conditions, rewrites, a shared group's earlier rules or another
// controller can each send /internal past the 404 to the api.
const ROUTE_OVERRIDE =
  /^(alb\.ingress\.kubernetes\.io\/(actions|conditions|transforms|group)\.|kubernetes\.io\/ingress\.class$)/;

function blocksInternal(
  annotations: Record<string, string>,
  path: IngressPath,
): boolean {
  const service = path.backend?.service;
  if (
    path.path !== "/internal" ||
    path.pathType !== "Prefix" ||
    service?.port?.name !== "use-annotation"
  ) {
    return false;
  }
  try {
    const action = JSON.parse(annotations[`${ALB_ACTION}${service.name}`]);
    return Bun.deepEquals(action, BLOCK_ACTION, true);
  } catch {
    return false;
  }
}

function checkIngress(
  label: string,
  manifests: Manifest[],
  enabled: boolean,
  console = enabled,
): string[] {
  const errors: string[] = [];
  const ingresses = manifests.filter((m) => m.kind === "Ingress");
  if (ingresses.length !== (enabled ? 1 : 0)) {
    errors.push(
      `${label}: expected ${enabled ? 1 : 0} Ingress, got ${ingresses.length}`,
    );
  }
  for (const ingress of ingresses) {
    const fail = (message: string) =>
      errors.push(`${label}: Ingress/${ingress.metadata.name}: ${message}`);
    // The Ingress carries the api Service's name; its "http" port is 3000.
    const api = ingress.metadata.name;
    const apiService = manifests.find(
      (m) => m.kind === "Service" && m.metadata.name === api,
    );
    const httpPort = apiService?.spec.ports?.find(
      (port: { name: string }) => port.name === "http",
    );
    if (httpPort?.port !== 3000) {
      fail(`Service/${api} has no "http" port 3000`);
    }
    const annotations = ingress.metadata.annotations ?? {};
    if (annotations["alb.ingress.kubernetes.io/scheme"] === "internet-facing") {
      fail("the ALB scheme is internet-facing; the entrance is in-house only");
    }
    if (ingress.spec.defaultBackend !== undefined) {
      fail("a default backend routes every path");
    }
    const alb = ingress.spec.ingressClassName === "alb";
    if (console && !ingress.spec.ingressClassName) {
      fail("the console needs an ingressClassName");
    }
    const blockAction = alb ? `${ALB_ACTION}block-internal` : undefined;
    for (const key of Object.keys(annotations)) {
      if (console && key !== blockAction && ROUTE_OVERRIDE.test(key)) {
        fail(`${key} can route /internal past the 404`);
      }
    }
    for (const rule of ingress.spec.rules ?? []) {
      const paths: IngressPath[] = rule.http?.paths ?? [];
      let blocked = false;
      for (const path of paths) {
        if (alb && blocksInternal(annotations, path)) {
          blocked = true;
          continue;
        }
        const { path: p } = path;
        const service = path.backend?.service;
        if (service?.name !== api || service?.port?.name !== "http") {
          fail(`${p} does not route to Service/${api} port http`);
        }
        if (
          ("/internal/".startsWith(p) || p.startsWith("/internal")) &&
          !blocked &&
          !(console && !alb && p === "/")
        ) {
          fail(`${p} routes /internal`);
        }
      }
      const onConsole = alb ? CONSOLE_PATHS : OTHER_CONSOLE_PATHS;
      const want = console ? onConsole : PUBLIC_PATHS;
      const got = paths.map((p) => `${p.pathType} ${p.path}`);
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        fail(`paths ${JSON.stringify(got)} are not ${JSON.stringify(want)}`);
      }
    }
  }
  return errors;
}

/**
 * The metrics workload renders only when enabled: one replica replaced with
 * Recreate (a second would be a duplicate scrape target), a ClusterIP
 * Service and a headless one for the API's component list, DATABASE_URL its one Secret key, and a NetworkPolicy admitting
 * the metrics port alone.
 */
function checkMetrics(
  label: string,
  manifests: Manifest[],
  enabled: boolean,
  networkPolicy: boolean,
): string[] {
  const errors: string[] = [];
  const ofMetrics = (kind: string) =>
    manifests.filter(
      (m) =>
        m.kind === kind &&
        m.metadata.labels?.["app.kubernetes.io/component"] === "metrics",
    );
  const want = (kind: string) =>
    !enabled
      ? 0
      : kind === "NetworkPolicy" && !networkPolicy
        ? 0
        : kind === "Service"
          ? 2
          : 1;
  for (const kind of ["Deployment", "Service", "NetworkPolicy"]) {
    const got = ofMetrics(kind).length;
    if (got !== want(kind)) {
      errors.push(
        `${label}: expected ${want(kind)} metrics ${kind}, got ${got}`,
      );
    }
  }
  for (const m of ofMetrics("Deployment")) {
    const where = `${label}: ${m.kind}/${m.metadata.name}`;
    if (m.spec.replicas !== 1 || m.spec.strategy?.type !== "Recreate") {
      errors.push(`${where}: not one replica replaced with Recreate`);
    }
    for (const c of podSpecOf(m).containers) {
      const secrets = (c.env ?? [])
        .filter((v: EnvVar) => v.valueFrom?.secretKeyRef !== undefined)
        .map((v: SecretEnvVar) => v.valueFrom.secretKeyRef.key as string);
      if (JSON.stringify(secrets) !== '["APP_DATABASE_URL"]') {
        errors.push(
          `${where}: container ${c.name} holds Secret keys ${JSON.stringify(secrets)}`,
        );
      }
    }
  }
  const metricsPods = ofMetrics("Service").filter(
    (m) =>
      m.spec.clusterIP === "None" &&
      m.spec.publishNotReadyAddresses === true &&
      m.spec.selector?.["app.kubernetes.io/component"] === "metrics",
  );
  if (metricsPods.length !== (enabled ? 1 : 0)) {
    errors.push(
      `${label}: expected ${enabled ? 1 : 0} headless metrics Service, unready Pods included, got ${metricsPods.length}`,
    );
  }
  for (const service of ofMetrics("Service")) {
    const headless = service.spec.clusterIP === "None";
    if (
      headless
        ? !service.metadata.name.endsWith("-metrics-pods")
        : service.spec.type !== "ClusterIP"
    ) {
      errors.push(
        `${label}: Service/${service.metadata.name} is not ClusterIP`,
      );
    }
  }
  for (const policy of ofMetrics("NetworkPolicy")) {
    const ports = (policy.spec.ingress ?? []).flatMap((rule: PolicyRule) =>
      (rule.ports ?? [{}]).map((p: Port) => `${p.protocol}/${p.port}`),
    );
    if (
      JSON.stringify(policy.spec.policyTypes) !== '["Ingress"]' ||
      JSON.stringify(ports) !== '["TCP/9464"]'
    ) {
      errors.push(
        `${label}: NetworkPolicy/${policy.metadata.name}: ingress ${JSON.stringify(ports)} is not the metrics port alone`,
      );
    }
  }
  return errors;
}

// Renders that must fail, each with the message that says why.
const componentOf = (m: Manifest) =>
  m.metadata.labels?.["app.kubernetes.io/component"];

/**
 * The api's own /metrics renders only when api.metrics is on: METRICS_PORT
 * and a `metrics` container port on the api, a ClusterIP Service of its own,
 * and a NetworkPolicy rule for that port alone. The public and /internal
 * Services never carry it.
 */
function checkApiMetrics(
  label: string,
  manifests: Manifest[],
  enabled: boolean,
  networkPolicy: boolean,
): string[] {
  const errors: string[] = [];
  const port = 9464;
  const isApi = (m: Manifest) =>
    m.metadata.labels?.["app.kubernetes.io/component"] === "api";
  const api = manifests.find((m) => m.kind === "Deployment" && isApi(m));
  const container = api
    ? podSpecOf(api).containers.find((c: { name: string }) => c.name === "api")
    : undefined;
  const env = (container?.env ?? []).find(
    (v: EnvVar) => v.name === "METRICS_PORT",
  );
  const containerPort = (container?.ports ?? []).find(
    (p: { name?: string }) => p.name === "metrics",
  );
  if (enabled !== (env?.value === String(port))) {
    errors.push(`${label}: api METRICS_PORT is ${JSON.stringify(env?.value)}`);
  }
  if (enabled !== (containerPort?.containerPort === port)) {
    errors.push(`${label}: api metrics container port is wrong`);
  }
  const metricsServices = manifests.filter(
    (m) =>
      m.kind === "Service" &&
      isApi(m) &&
      (m.spec.ports ?? []).some((p: Port) => p.port === port),
  );
  if (metricsServices.length !== (enabled ? 1 : 0)) {
    errors.push(
      `${label}: expected ${enabled ? 1 : 0} api Service carrying ${port}, got ${metricsServices.length}`,
    );
  }
  for (const service of metricsServices) {
    if (
      !service.metadata.name.endsWith("-api-metrics") ||
      service.spec.type !== "ClusterIP" ||
      service.spec.ports.length !== 1
    ) {
      errors.push(
        `${label}: Service/${service.metadata.name} must be the ClusterIP -api-metrics Service with ${port} alone`,
      );
    }
  }
  const policy = manifests.find(
    (m) =>
      m.kind === "NetworkPolicy" &&
      m.spec.podSelector?.matchLabels?.["app.kubernetes.io/component"] ===
        "api",
  );
  const rules = (policy?.spec.ingress ?? []).filter((rule: PolicyRule) =>
    rule.ports?.some((p) => p.port === port),
  );
  if (rules.length !== (enabled && networkPolicy ? 1 : 0)) {
    errors.push(
      `${label}: api NetworkPolicy has ${rules.length} rules for ${port}`,
    );
  }
  for (const rule of rules) {
    if (rule.ports?.length !== 1) {
      errors.push(
        `${label}: api NetworkPolicy rule for ${port} admits other ports`,
      );
    }
  }
  return errors;
}

// The upgrade check gates the migration, so it must run first, on upgrades
// only, once, and see nothing but the database and the release's own values.
/**
 * The hook that writes cut_turn_retry_since: its Role may get the rendered
 * control-host Deployments and the egress proxy's by name and nothing else,
 * and it waits on each of them; its Job alone mounts
 * that ServiceAccount's token, and it waits the longest grace of them.
 */
function checkCutTurnRetrySinceHook(
  label: string,
  manifests: Manifest[],
  expected: { deployments: string[]; grace: number },
): string[] {
  const errors: string[] = [];
  const mine = manifests.filter((m) => componentOf(m) === CUT_TURN_RETRY_SINCE);
  const kinds = mine.map((m) => m.kind).sort();
  if (
    JSON.stringify(kinds) !==
    JSON.stringify(["Job", "Role", "RoleBinding", "ServiceAccount"])
  ) {
    return [`${label}: cut-turn-retry-since renders ${kinds.join(", ")}`];
  }
  const fail = (message: string) =>
    errors.push(`${label}: cut-turn-retry-since: ${message}`);
  for (const m of mine) {
    if (
      m.metadata.annotations?.["helm.sh/hook"] !== "post-install,post-upgrade"
    ) {
      fail(`${m.kind} is not a post-install,post-upgrade hook`);
    }
  }
  const role = mine.find((m) => m.kind === "Role");
  if (
    JSON.stringify(role?.rules) !==
    JSON.stringify([
      {
        apiGroups: ["apps"],
        resources: ["deployments"],
        resourceNames: expected.deployments,
        verbs: ["get"],
      },
    ])
  ) {
    fail(
      `Role rules ${JSON.stringify(role?.rules)} are not get on the Deployments`,
    );
  }
  const binding = mine.find((m) => m.kind === "RoleBinding");
  const account = mine.find((m) => m.kind === "ServiceAccount");
  if (
    binding?.roleRef?.name !== role?.metadata.name ||
    JSON.stringify(binding?.subjects?.map((s) => [s.kind, s.name])) !==
      JSON.stringify([["ServiceAccount", account?.metadata.name]])
  ) {
    fail("RoleBinding does not bind the hook's Role to its ServiceAccount");
  }
  const job = mine.find((m) => m.kind === "Job");
  const pod = job === undefined ? undefined : podSpecOf(job);
  if (pod?.serviceAccountName !== account?.metadata.name) {
    fail("Job does not run as the hook's ServiceAccount");
  }
  for (const m of manifests) {
    if (m === job) continue;
    if (podSpecOf(m)?.serviceAccountName === account?.metadata.name) {
      fail(`${m.kind}/${m.metadata.name} runs as the hook's ServiceAccount`);
    }
  }
  const args: string[] = pod?.containers?.[0]?.args ?? [];
  const named = args.flatMap((arg, i) =>
    args[i - 1] === "--deployment" ? [arg] : [],
  );
  if (JSON.stringify(named) !== JSON.stringify(expected.deployments)) {
    fail(
      `waits on ${named.join(", ")}, not ${expected.deployments.join(", ")}`,
    );
  }
  const grace = args[args.indexOf("--grace-seconds") + 1];
  if (!args.includes("--after-rollout") || grace !== String(expected.grace)) {
    fail(`waits ${grace} s of grace after the rollout, not ${expected.grace}`);
  }
  return errors;
}

function checkUpgradeHook(
  label: string,
  manifests: Manifest[],
  scheduler: boolean,
  approved: string[],
): string[] {
  const errors: string[] = [];
  const checks = manifests.filter((m) => componentOf(m) === "upgrade-check");
  if (!scheduler) {
    if (checks.length > 0) {
      errors.push(`${label}: the upgrade check renders with no scheduler`);
    }
    return errors;
  }
  const [job] = checks;
  const migrate = manifests.find((m) => componentOf(m) === "migrate");
  if (checks.length !== 1 || job?.kind !== "Job" || migrate === undefined) {
    return [`${label}: expected one upgrade-check Job beside the migrate Job`];
  }
  const fail = (message: string) =>
    errors.push(`${label}: Job/${job.metadata.name}: ${message}`);
  const hook = job.metadata.annotations ?? {};
  if (hook["helm.sh/hook"] !== "pre-upgrade") {
    fail(`hook is ${hook["helm.sh/hook"]}, not pre-upgrade alone`);
  }
  const weight = Number(hook["helm.sh/hook-weight"]);
  const migrateWeight = Number(
    migrate.metadata.annotations?.["helm.sh/hook-weight"],
  );
  if (!(weight < migrateWeight)) {
    fail(
      `hook weight ${weight} does not run before migrate (${migrateWeight})`,
    );
  }
  if (job.spec?.backoffLimit !== 0) fail("backoffLimit is not 0");
  const env: { name: string; value?: string; valueFrom?: unknown }[] =
    job.spec.template.spec.containers[0].env;
  const secrets = env.filter((e) => e.valueFrom !== undefined);
  if (secrets.map((e) => e.name).join() !== "DATABASE_URL") {
    fail(`secret env ${secrets.map((e) => e.name).join()}, not DATABASE_URL`);
  }
  const value = (name: string) => env.find((e) => e.name === name)?.value;
  // lookup reads nothing under `helm template`, which the CLI refuses.
  for (const name of [
    "WORKER_IMAGES",
    "WORKER_IMAGE",
    "WORKER_IMAGE_RUNTIME",
    "WORKER_IMAGE_PREVIOUS",
    "WORKER_IMAGE_PREVIOUS_RUNTIME",
    "WORKER_GATEWAY_URL",
  ]) {
    if (value(`UPGRADE_DEPLOYED_${name}`) !== "") {
      fail(`UPGRADE_DEPLOYED_${name} is not empty without a cluster`);
    }
  }
  // Either value of it opens a path that skips a comparison.
  if (value("UPGRADE_DEPLOYED_STATE") !== "") {
    fail("UPGRADE_DEPLOYED_STATE is not empty without a cluster");
  }
  if (
    value("WORKER_IMAGES") === undefined &&
    !DIGEST_REF.test(value("WORKER_IMAGE") ?? "")
  ) {
    fail("WORKER_IMAGE is not the target worker digest");
  }
  // It must judge the images the target scheduler will launch on, and the
  // gateway address it will give them.
  const schedulerDeployment = manifests.find(
    (m) => m.kind === "Deployment" && componentOf(m) === "scheduler",
  );
  const schedulerEnv: { name: string; value?: string }[] =
    schedulerDeployment === undefined
      ? []
      : podSpecOf(schedulerDeployment).containers[0].env;
  for (const name of [
    "WORKER_IMAGES",
    "WORKER_IMAGE",
    "WORKER_IMAGE_PREVIOUS",
    "WORKER_IMAGE_RUNTIME",
    "WORKER_IMAGE_PREVIOUS_RUNTIME",
  ]) {
    const want = schedulerEnv.find((e) => e.name === name)?.value;
    if (value(name) !== want) {
      fail(`${name} is ${value(name)}, the scheduler's is ${want}`);
    }
  }
  // config.limits and scheduler.extraEnv can name it again after the chart's
  // own entry, and a container takes the last.
  const gateway = schedulerEnv.findLast(
    (e) => e.name === "WORKER_GATEWAY_URL",
  )?.value;
  if (value("WORKER_GATEWAY_URL") !== gateway) {
    fail(
      `WORKER_GATEWAY_URL is ${value("WORKER_GATEWAY_URL")}, the scheduler ends up with ${gateway}`,
    );
  }
  // The egress proxy gives calls to that address a line of their own, so it
  // must be told the address workers are handed and no other.
  const proxyDeployment = manifests.find(
    (m) => m.kind === "Deployment" && componentOf(m) === "egress-proxy",
  );
  const proxyEnv: { name: string; value?: string }[] =
    proxyDeployment === undefined
      ? []
      : podSpecOf(proxyDeployment).containers[0].env;
  const proxyGateway = proxyEnv.findLast(
    (e) => e.name === "WORKER_GATEWAY_URL",
  )?.value;
  if (proxyGateway !== gateway) {
    errors.push(
      `${label}: the egress proxy's WORKER_GATEWAY_URL is ${proxyGateway}, the scheduler ends up with ${gateway}`,
    );
  }
  if (value("UPGRADE_APPROVED_SESSIONS") !== JSON.stringify(approved)) {
    fail(
      `UPGRADE_APPROVED_SESSIONS is ${value("UPGRADE_APPROVED_SESSIONS")}, not ${JSON.stringify(approved)}`,
    );
  }
  return errors;
}

const LISTED_RUNTIME = { engine: "claude", sdkVersion: "1", cliVersion: "1" };
const listedWorker = (fields: Record<string, unknown> = {}) => ({
  repository: "reg/worker",
  digest: `sha256:${"5".repeat(64)}`,
  runtime: LISTED_RUNTIME,
  releasedAt: "2026-11-10T00:00:00Z",
  ...fields,
});
// ci-digests.yaml fills images.worker, which the chart refuses beside a list.
// Helm merges a map into the default, so only null would clear a runtime.
const listInstead = (workers: unknown) => [
  "--set",
  "images.worker.digest=",
  "--set-json",
  "images.worker.runtime=null",
  "--set-json",
  `images.workers=${JSON.stringify(workers)}`,
];
const CODEX_LISTED = listedWorker({
  repository: "reg/codex",
  digest: `sha256:${"e".repeat(64)}`,
  runtime: { engine: "codex", sdkVersion: "1", cliVersion: "1" },
  releasedAt: "2026-11-12T00:00:00Z",
});
// The names the api judges the isolation levels by, each with the way out the
// chart's refusal names (a RegExp source). The way out is read from the
// helper's own list, so the two texts cannot drift; a name the helper no
// longer lists fails here.
const reservedHelper = readFileSync(
  join(dir, "werft/templates/_helpers.tpl"),
  "utf8",
);
const ISOLATION_ENV = [
  "EXECUTION_BACKEND",
  "EXECUTION_K8S_WORKER_RUNTIME_CLASS",
  "EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS",
  "EXECUTION_WORKER_LOWEST_ISOLATION",
  "EXECUTION_K8S_DOCKER_NAMESPACE",
  "EXECUTION_K8S_ISOLATION_CHECK_JOB",
].map((name): [string, string] => {
  const fix = reservedHelper.match(
    new RegExp(`^\\s*"${name}" "([^"]+)"$`, "m"),
  );
  if (fix?.[1] === undefined) {
    throw new Error(`render-check: _helpers.tpl lists no way out for ${name}`);
  }
  return [name, fix[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")];
});
const ISOLATION_ENV_PLACES = [
  "api.extraEnv",
  "scheduler.extraEnv",
  "config.limits",
] as const;
const MUST_FAIL: [string, string[], RegExp][] = [
  ["default values (no digests)", [], /digest must be sha256/],
  [
    "a lowest worker level that is not a level",
    ["-f", ciDigests, "--set", "worker.lowestIsolation=Standard"],
    /worker\.lowestIsolation must be reduced, standard or highest \(got "Standard"\)/,
  ],
  [
    "a Codex worker image",
    [
      "-f",
      ciDigests,
      "--set-json",
      'images.worker.runtime={"engine":"codex","sdkVersion":"1","cliVersion":"1"}',
    ],
    /images\.worker\.runtime\.engine is codex, which no control host installs any more: set images\.worker to the target release's Claude image from its files\/release-images\.json, repository, digest and runtime together; where an earlier values file set images\.worker\.runtime, pass images\.worker\.runtime: null in a file between it and the new image/,
  ],
  [
    "a Codex image as images.workerPrevious",
    [
      "-f",
      ciDigests,
      "--set-json",
      `images.worker.runtime=${JSON.stringify(LISTED_RUNTIME)}`,
      "--set-json",
      'images.workerPrevious.runtime={"engine":"codex","sdkVersion":"1","cliVersion":"1"}',
      "--set",
      `images.workerPrevious.digest=sha256:${"e".repeat(64)}`,
    ],
    /images\.workerPrevious\.runtime\.engine is codex, which no control host installs any more: set images\.workerPrevious to a Claude image, repository, digest and runtime together, or empty it \(digest: "", runtime: null\); where an earlier values file set images\.workerPrevious\.runtime, pass images\.workerPrevious\.runtime: null in a file between it and the new image/,
  ],
  // Both slots in one message, each with its fix: fixing the one named first
  // would stop at the other.
  [
    "Codex images as images.worker and images.workerPrevious",
    [
      "-f",
      ciDigests,
      "--set-json",
      'images.worker.runtime={"engine":"codex","sdkVersion":"1","cliVersion":"1"}',
      "--set-json",
      'images.workerPrevious.runtime={"engine":"codex","sdkVersion":"1","cliVersion":"1"}',
      "--set",
      `images.workerPrevious.digest=sha256:${"e".repeat(64)}`,
    ],
    /images\.worker\.runtime\.engine is codex, which no control host installs any more: set images\.worker to the target release's Claude image .* so its keys do not merge in\. images\.workerPrevious\.runtime\.engine is codex, which no control host installs any more: set images\.workerPrevious to a Claude image/,
  ],
  // The conversation runtime's own single-image check, scheduler and slack
  // off so it answers first (serviceaccounts.yaml is the first template to ask
  // whether the runtime is on): both slots, each with its fix.
  [
    "the conversation runtime on Codex images.worker and images.workerPrevious",
    [
      "-f",
      ciDigests,
      "--set",
      "conversationRuntime.enabled=true,scheduler.enabled=false,slack.enabled=false",
      "--set-json",
      'images.worker.runtime={"engine":"codex","sdkVersion":"1","cliVersion":"1"}',
      "--set-json",
      'images.workerPrevious.runtime={"engine":"codex","sdkVersion":"1","cliVersion":"1"}',
      "--set",
      `images.workerPrevious.digest=sha256:${"e".repeat(64)}`,
    ],
    /templates\/serviceaccounts\.yaml:.*images\.worker\.runtime\.engine is codex, which no control host installs any more: set images\.worker to the target release's Claude image .* so its keys do not merge in\. images\.workerPrevious\.runtime\.engine is codex, which no control host installs any more: set images\.workerPrevious to a Claude image/,
  ],
  ...[false, true].map((retracted): [string, string[], RegExp] => [
    `a${retracted ? " retracted" : ""} Codex image listed beside Claude's`,
    [
      "-f",
      ciDigests,
      ...listInstead([listedWorker(), { ...CODEX_LISTED, retracted }]),
    ],
    /images\.workers lists Codex images, which no control host installs any more \(images\.workers\[1\]\): delete every Codex entry, retracted or not; if no unretracted Claude image is left, add the target release's Claude image from its files\/release-images\.json/,
  ]),
  // Every Codex entry in one message: deleting only the first would stop at
  // the next.
  [
    "two Codex images listed beside Claude's",
    [
      "-f",
      ciDigests,
      ...listInstead([
        listedWorker(),
        CODEX_LISTED,
        {
          ...CODEX_LISTED,
          digest: `sha256:${"f".repeat(64)}`,
          releasedAt: "2026-11-01T00:00:00Z",
          retracted: true,
        },
      ]),
    ],
    /images\.workers lists Codex images, which no control host installs any more \(images\.workers\[1\], images\.workers\[2\]\): delete every Codex entry, retracted or not; if no unretracted Claude image is left, add the target release's Claude image from its files\/release-images\.json/,
  ],
  // With the Codex image gone only a retracted Claude one is left, which the
  // conversation runtime cannot run on: the message asks for an unretracted one.
  // Scheduler and slack off, the conversation runtime's own check answers
  // first (the api's would otherwise give the same words).
  [
    "the conversation runtime on a Codex image beside a retracted Claude one",
    [
      "-f",
      ciDigests,
      "--set",
      "conversationRuntime.enabled=true,scheduler.enabled=false,slack.enabled=false",
      ...listInstead([CODEX_LISTED, listedWorker({ retracted: true })]),
    ],
    /templates\/serviceaccounts\.yaml:.*images\.workers lists Codex images, which no control host installs any more \(images\.workers\[0\]\): delete every Codex entry, retracted or not; if no unretracted Claude image is left, add the target release's Claude image from its files\/release-images\.json/,
  ],
  // codexSandbox went with the Codex engine: a value that still asks for its
  // profile is refused with the fix, not dropped without a word.
  ...["installer", "external"].flatMap(
    (provider): [string, string[], RegExp][] => [
      [
        `codexSandbox.provider=${provider}`,
        ["-f", ciDigests, "--set", `codexSandbox.provider=${provider}`],
        new RegExp(
          `codexSandbox\\.provider ${provider} is removed with the Codex engine: delete codexSandbox from the values, or set codexSandbox\\.provider: disabled, then upgrade`,
        ),
      ],
      // Off made no difference to a provider the chart no longer has.
      [
        `codexSandbox.enabled=false with provider ${provider}`,
        [
          "-f",
          ciDigests,
          "--set",
          `codexSandbox.enabled=false,codexSandbox.provider=${provider}`,
        ],
        new RegExp(`codexSandbox\\.provider ${provider} is removed`),
      ],
      // Beside a key an earlier chart already refused, provider: disabled would
      // not do: the message says to delete the block.
      [
        `codexSandbox.provider=${provider} with installer.enabled`,
        [
          "-f",
          ciDigests,
          "--set",
          `codexSandbox.provider=${provider},codexSandbox.installer.enabled=true`,
        ],
        /codexSandbox\.installer\.enabled is removed with the Codex engine: delete codexSandbox from the values, then upgrade/,
      ],
      [
        `codexSandbox.provider=${provider} with localhostProfile`,
        [
          "-f",
          ciDigests,
          "--set",
          `codexSandbox.provider=${provider},codexSandbox.localhostProfile=werft/codex-sandbox.json`,
        ],
        /codexSandbox\.localhostProfile is removed with the Codex engine: delete codexSandbox from the values, then upgrade/,
      ],
    ],
  ),
  ...["true", "false"].map((on): [string, string[], RegExp] => [
    `codexSandbox.installer.enabled=${on}`,
    [
      "-f",
      ciDigests,
      "--set",
      `codexSandbox.provider=disabled,codexSandbox.installer.enabled=${on}`,
    ],
    /codexSandbox\.installer\.enabled is removed with the Codex engine: delete codexSandbox from the values, then upgrade/,
  ]),
  [
    "codexSandbox.localhostProfile",
    [
      "-f",
      ciDigests,
      "--set",
      "codexSandbox.localhostProfile=werft/codex-sandbox.json",
    ],
    /codexSandbox\.localhostProfile is removed with the Codex engine: delete codexSandbox from the values, then upgrade/,
  ],
  [
    "the console with no controller named",
    [
      "-f",
      ciDigests,
      "--set",
      "ingress.enabled=true",
      "--set",
      "ingress.hosts[0].host=agent-platform.example.com",
      "--set",
      "ingress.console.enabled=true",
    ],
    /ingress\.console\.enabled needs ingress\.className: name the controller/,
  ],
  ...[
    "alb.ingress.kubernetes.io/conditions.block-internal",
    "alb.ingress.kubernetes.io/conditions.ap-werft-api",
    "alb.ingress.kubernetes.io/transforms.ap-werft-api",
    "alb.ingress.kubernetes.io/actions.block-internal",
    "alb.ingress.kubernetes.io/group.name",
    "kubernetes.io/ingress.class",
  ].map((key): [string, string[], RegExp] => [
    `${key} with the console on`,
    [
      "-f",
      ciDigests,
      "-f",
      awsExample,
      "--set",
      "ingress.console.enabled=true",
      "--set-string",
      `ingress.annotations.${key.replaceAll(".", "\\.")}=x`,
    ],
    /ingress\.annotations must not set .* while ingress\.console\.enabled/,
  ]),
  [
    "a tag-only image",
    [
      "-f",
      ciDigests,
      "--set",
      "images.controlHost.repository=example/control-host:1.0",
    ],
    /must not carry a tag or digest/,
  ],
  [
    "a malformed digest",
    ["-f", ciDigests, "--set", "images.egressProxy.digest=sha256:abc"],
    /digest must be sha256/,
  ],
  [
    "an installation id that is no label value",
    ["-f", ciDigests, "--set", "installationId=not/a/label"],
    /installationId must be a Kubernetes label value/,
  ],
  [
    "a previous worker image without its runtime",
    [
      "-f",
      ciDigests,
      "--set-json",
      'images.worker.runtime={"engine":"claude","sdkVersion":"0.3.280","cliVersion":"2.1.280","profileDigestScheme":1}',
      "--set",
      `images.workerPrevious.digest=sha256:${"4".repeat(64)}`,
    ],
    /images\.workerPrevious\.runtime is required/,
  ],
  [
    "a previous worker runtime without its image",
    [
      "-f",
      ciDigests,
      "--set-json",
      'images.worker.runtime={"engine":"claude","sdkVersion":"0.3.280","cliVersion":"2.1.280","profileDigestScheme":1}',
      "--set-json",
      'images.workerPrevious.runtime={"engine":"claude","sdkVersion":"0.3.270","cliVersion":"2.1.270","profileDigestScheme":1}',
    ],
    /images\.workerPrevious\.digest is required/,
  ],
  [
    "a previous worker image without the current one's runtime",
    [
      "-f",
      ciDigests,
      "--set",
      `images.workerPrevious.digest=sha256:${"4".repeat(64)}`,
      "--set-json",
      'images.workerPrevious.runtime={"engine":"claude","sdkVersion":"0.3.270","cliVersion":"2.1.270","profileDigestScheme":1}',
    ],
    /images\.workerPrevious needs images\.worker\.runtime/,
  ],
  [
    "a worker runtime missing its CLI version",
    [
      "-f",
      ciDigests,
      "--set-json",
      'images.worker.runtime={"engine":"claude","sdkVersion":"0.3.280","profileDigestScheme":1}',
    ],
    /images\.worker\.runtime\.cliVersion must be a non-empty string/,
  ],
  [
    "a worker runtime naming an engine the platform does not have",
    [
      "-f",
      ciDigests,
      "--set-json",
      'images.worker.runtime={"engine":"claude-agent-sdk","sdkVersion":"0.3.280","cliVersion":"2.1.280","profileDigestScheme":1}',
    ],
    /images\.worker\.runtime\.engine must be one of: claude/,
  ],
  [
    "a previous worker runtime with a scheme of zero",
    [
      "-f",
      ciDigests,
      "--set-json",
      'images.worker.runtime={"engine":"claude","sdkVersion":"0.3.280","cliVersion":"2.1.280","profileDigestScheme":1}',
      "--set",
      `images.workerPrevious.digest=sha256:${"4".repeat(64)}`,
      "--set-json",
      'images.workerPrevious.runtime={"engine":"claude","sdkVersion":"0.3.270","cliVersion":"2.1.270","profileDigestScheme":0}',
    ],
    /images\.workerPrevious\.runtime\.profileDigestScheme must be a positive integer/,
  ],
  ...[
    "api.extraEnv.INSTALLATION_COMPONENT_HOSTS=x",
    "api.extraEnv.INSTALLATION_COMPONENT_HOSTS=",
    "config.limits.INSTALLATION_COMPONENT_HOSTS=x",
  ].map((set): [string, string[], RegExp] => [
    `INSTALLATION_COMPONENT_HOSTS through ${set.split(/[.=]/).slice(0, 2).join(".")}`,
    ["-f", ciDigests, "--set", set],
    /INSTALLATION_COMPONENT_HOSTS must not be set through extraEnv or config\.limits/,
  ]),
  ...[
    "api.extraEnv.INSTALLATION_REPORTING_HOSTS=x",
    "api.extraEnv.INSTALLATION_REPORTING_HOSTS=",
    "config.limits.INSTALLATION_REPORTING_HOSTS=x",
  ].map((set): [string, string[], RegExp] => [
    `INSTALLATION_REPORTING_HOSTS through ${set.split(/[.=]/).slice(0, 2).join(".")}`,
    ["-f", ciDigests, "--set", set],
    /INSTALLATION_REPORTING_HOSTS must not be set through extraEnv or config\.limits/,
  ]),
  ...[
    "api.extraEnv.INSTALLATION_PROXY_ADDRESSES_URL=http://elsewhere:3129",
    "api.extraEnv.INSTALLATION_PROXY_ADDRESSES_URL=",
    "config.limits.INSTALLATION_PROXY_ADDRESSES_URL=x",
  ].map((set): [string, string[], RegExp] => [
    `INSTALLATION_PROXY_ADDRESSES_URL through ${set.split(/[.=]/).slice(0, 2).join(".")}`,
    ["-f", ciDigests, "--set", set],
    /INSTALLATION_PROXY_ADDRESSES_URL must not be set through extraEnv or config\.limits/,
  ]),
  // Compose's alone: here no scheduler reads another Pod's addresses, and
  // an API given it would wait on a report that never comes.
  ...[
    "api.extraEnv.INSTALLATION_INSPECTED_SERVICES=maintenance",
    "scheduler.extraEnv.INSTALLATION_INSPECTED_SERVICES=maintenance",
    "config.limits.INSTALLATION_INSPECTED_SERVICES=x",
  ].map((set): [string, string[], RegExp] => [
    `INSTALLATION_INSPECTED_SERVICES through ${set.split(/[.=]/).slice(0, 2).join(".")}`,
    ["-f", ciDigests, "--set", set],
    /INSTALLATION_INSPECTED_SERVICES must not be set through extraEnv or config\.limits/,
  ]),
  ...[
    "scheduler.extraEnv.WORKER_IMAGE=reg/worker@sha256:x",
    "scheduler.extraEnv.WORKER_IMAGES=x",
    "api.extraEnv.WORKER_IMAGE_RUNTIME=x",
    "config.limits.WORKER_IMAGE_PREVIOUS=reg/worker@sha256:x",
    "scheduler.enabled=false,api.extraEnv.WORKER_IMAGE_RUNTIME=x",
  ].map((set): [string, string[], RegExp] => [
    `a worker image variable through ${set.split(/[.=]/).slice(0, 2).join(".")}`,
    ["-f", ciDigests, "--set", set],
    /must not be set through extraEnv or config\.limits/,
  ]),
  // The api judges the isolation levels by these; one set for it or for the
  // scheduler alone would have it offer a level no worker runs under. An
  // empty one counts: the scheduler's extraEnv comes last and would blank
  // the name the api still holds.
  ...ISOLATION_ENV.flatMap(([name, fix]) =>
    ISOLATION_ENV_PLACES.flatMap((place) =>
      ["x", ""].map((value): [string, string[], RegExp] => [
        `${name}=${value} through ${place}`,
        ["-f", ciDigests, "--set", `${place}.${name}=${value}`],
        new RegExp(
          `: ${name} must not be set through api\\.extraEnv, scheduler\\.extraEnv or config\\.limits; ${fix}$`,
          "m",
        ),
      ]),
    ),
  ),
  // Values an earlier chart read: kept, they would leave a key undelivered
  // without a word.
  [
    "secrets.catalogEnv",
    ["-f", ciDigests, "--set", "secrets.catalogEnv={ANTHROPIC_API_KEY}"],
    /secrets\.catalogEnv is removed/,
  ],
  [
    "an empty secrets.catalogEnv",
    ["-f", ciDigests, "--set-json", "secrets.catalogEnv=[]"],
    /secrets\.catalogEnv is removed/,
  ],
  ...["true", "false"].map((on): [string, string[], RegExp] => [
    `secrets.bootstrapToken=${on}`,
    ["-f", ciDigests, "--set", `secrets.bootstrapToken=${on}`],
    /secrets\.bootstrapToken is removed/,
  ]),
  [
    "config.aws.secretsManagerEndpointUrl",
    [
      "-f",
      ciDigests,
      "--set",
      "config.aws.secretsManagerEndpointUrl=http://secrets:4566",
    ],
    /config\.aws\.secretsManagerEndpointUrl is removed/,
  ],
  // The api's extraEnv came after its checkpoint settings and won there
  // alone: the jobs and the scheduler kept the chart's.
  ...[
    "api.extraEnv.CHECKPOINT_OBJECT_STORE=disabled",
    "api.extraEnv.S3_BUCKET=other",
    "api.extraEnv.CHECKPOINT_OBJECT_ENCRYPTION_CHECK=warn",
    "api.extraEnv.CHECKPOINT_OBJECTS_LOST=forget",
    "api.extraEnv.INSTALLATION_PROFILE=test",
    "scheduler.extraEnv.S3_BUCKET=other",
    "reconciler.extraEnv.AWS_REGION=us-east-1",
    "slack.extraEnv.AWS_ENDPOINT_URL=http://store:9000",
    "egressProxy.extraEnv.CHECKPOINT_OBJECT_PROTECTION=unversioned",
    "metrics.extraEnv.AWS_ACCESS_KEY_ID=x",
    "config.limits.CHECKPOINT_OBJECT_STORE=disabled",
  ].map((set): [string, string[], RegExp] => {
    const name = /([A-Z0-9_]+)=/.exec(set)?.[1] ?? "";
    return [
      `${name} through ${set.split(/[.=]/).slice(0, 2).join(".")}`,
      ["-f", ciDigests, "--set", set],
      new RegExp(
        `${name} must not be set through extraEnv or config\\.limits; set ${CHECKPOINT_STORAGE_ENV[name]?.replaceAll(".", "\\.")}`,
      ),
    ];
  }),
  // With no endpoint or keys set, the SDK reads these itself: a store or a
  // signer for one role alone.
  ...[
    "api.extraEnv.AWS_ENDPOINT_URL_S3=http://store:9000",
    "api.extraEnv.AWS_ROLE_ARN=arn:aws:iam::1:role/other",
    "scheduler.extraEnv.AWS_PROFILE=other",
    "api.extraEnv.CHECKPOINT_OBJECT_LATER=x",
  ].map((set): [string, string[], RegExp] => [
    `${set.split("=")[0]}`,
    ["-f", ciDigests, "--set", set],
    /must not be set through extraEnv or config\.limits; the api, its object store jobs and the scheduler share one AWS environment/,
  ]),
  [
    "images.workers beside images.worker",
    [
      "-f",
      ciDigests,
      "--set-json",
      `images.workers=[{"repository":"reg/worker","digest":"sha256:${"5".repeat(64)}","runtime":{"engine":"claude","sdkVersion":"1","cliVersion":"1"},"releasedAt":"2026-11-10T00:00:00Z"}]`,
    ],
    /images\.workers replaces images\.worker and images\.workerPrevious/,
  ],
  // Each one the readers' workerImageListFromEnv also refuses: the chart must
  // not render a list every process then fails to start on.
  ...(
    [
      ["not a list", { a: 1 }, /images\.workers must be a list/],
      [
        "an unknown field",
        [listedWorker({ tag: "x" })],
        /images\.workers\[0\] has unknown field\(s\): tag/,
      ],
      [
        "no runtime",
        [listedWorker({ runtime: undefined })],
        /images\.workers\[0\]\.runtime is required/,
      ],
      [
        "a bad runtime",
        [listedWorker({ runtime: { ...LISTED_RUNTIME, engine: "gemini" } })],
        /images\.workers\[0\]\.runtime\.engine must be one of/,
      ],
      [
        "a release time that is not a string",
        [listedWorker({ releasedAt: 20261110 })],
        /images\.workers\[0\]\.releasedAt must be/,
      ],
      [
        "a release time that is not a time",
        [listedWorker({ releasedAt: "oops" })],
        /images\.workers\[0\]\.releasedAt "oops" is not an RFC 3339 time/,
      ],
      [
        "a release time in a two-digit year",
        [listedWorker({ releasedAt: "0099-11-10T00:00:00Z" })],
        /is not an RFC 3339 time/,
      ],
      [
        "release times finer than a millisecond",
        [
          listedWorker({ releasedAt: "2026-11-10T00:00:00.0002Z" }),
          listedWorker({
            digest: `sha256:${"6".repeat(64)}`,
            releasedAt: "2026-11-10T00:00:00.0001Z",
          }),
        ],
        /images\.workers\[0\]\.releasedAt .* is not an RFC 3339 time/,
      ],
      [
        "a release time out of range",
        [listedWorker({ releasedAt: "2026-02-30T00:00:00Z" })],
        /is not an RFC 3339 time/,
      ],
      [
        "the older image first",
        [
          listedWorker({ releasedAt: "2026-10-01T00:00:00Z" }),
          listedWorker({ digest: `sha256:${"6".repeat(64)}` }),
        ],
        /images\.workers\[1\]\.releasedAt .* is not before the claude image above it/,
      ],
      [
        "one release time twice",
        [listedWorker(), listedWorker({ digest: `sha256:${"6".repeat(64)}` })],
        /images\.workers\[1\]\.releasedAt .* is not before/,
      ],
      [
        "one digest twice",
        [listedWorker(), listedWorker({ releasedAt: "2026-10-01T00:00:00Z" })],
        /images\.workers\[1\]\.digest .* is listed twice/,
      ],
      [
        "three images",
        ["5", "6", "7"].map((digit, index) =>
          listedWorker({
            digest: `sha256:${digit.repeat(64)}`,
            releasedAt: `2026-1${2 - index}-01T00:00:00Z`,
          }),
        ),
        /images\.workers lists 3 unretracted claude images: at most 2/,
      ],
      [
        "three unretracted beside a retracted one",
        ["5", "6", "7", "8"].map((digit, index) =>
          listedWorker({
            digest: `sha256:${digit.repeat(64)}`,
            releasedAt: `2026-0${9 - index}-01T00:00:00Z`,
            ...(index === 3 ? { retracted: true } : {}),
          }),
        ),
        /images\.workers lists 3 unretracted claude images: at most 2/,
      ],
      [
        "retracted as text",
        [listedWorker({ retracted: "true" })],
        /images\.workers\[0\]\.retracted must be true or false/,
      ],
      [
        "a repository no reference allows",
        [listedWorker({ repository: "bad repo" })],
        /images\.workers\[0\]\.repository: "bad repo@sha256:.*" is not an image reference/,
      ],
      [
        "no digest",
        [listedWorker({ digest: undefined })],
        /images\.workers\[0\]\.digest must be sha256/,
      ],
    ] as const
  ).map(([what, workers, error]): [string, string[], RegExp] => [
    `images.workers with ${what}`,
    ["-f", ciDigests, ...listInstead(workers)],
    error,
  ]),
  ...(
    [
      [
        "api.autoscaling",
        "maxReplicas=1",
        /api\.autoscaling\.maxReplicas \(1\) must not be below minReplicas \(2\)/,
      ],
      [
        "api.autoscaling",
        "minReplicas=0",
        /api\.autoscaling\.minReplicas must be a positive integer \(got 0\)/,
      ],
      [
        "api.autoscaling",
        "targetCPUUtilizationPercentage=1.5",
        /api\.autoscaling\.targetCPUUtilizationPercentage must be a positive integer \(got 1\.5\)/,
      ],
      [
        "api.autoscaling",
        "maxReplicas=null",
        /api\.autoscaling\.maxReplicas must be a positive integer/,
      ],
      [
        "api.podDisruptionBudget",
        "maxUnavailable=0",
        /api\.podDisruptionBudget\.maxUnavailable must be a positive integer \(got 0\)/,
      ],
      [
        "egressProxy.podDisruptionBudget",
        "maxUnavailable=0",
        /egressProxy\.podDisruptionBudget\.maxUnavailable must be a positive integer \(got 0\)/,
      ],
    ] as const
  ).map(([option, value, error]): [string, string[], RegExp] => [
    `${option} on with ${value}`,
    [
      "-f",
      ciDigests,
      "--set",
      `${option}.enabled=true`,
      "--set",
      `${option}.${value}`,
    ],
    error,
  ]),
  ...["0", "-1", "1.5"].map((value): [string, string[], RegExp] => [
    `conversation runtime replicas ${value}`,
    ["-f", ciDigests, "--set", `conversationRuntime.replicas=${value}`],
    /conversationRuntime\.replicas must be a positive integer/,
  ]),
  [
    "api.autoscaling on with no api CPU request",
    [
      "-f",
      ciDigests,
      "--set",
      "api.autoscaling.enabled=true",
      "--set",
      "api.resources.requests.cpu=null",
    ],
    /api\.autoscaling needs api\.resources\.requests\.cpu/,
  ],
  [
    "a worker memory request above worker.memoryMb",
    ["-f", ciDigests, "--set", "worker.memoryRequestMb=4609"],
    /worker\.memoryRequestMb must be a whole number from 1 to worker\.memoryMb \(4608\), not 4609/,
  ],
  // --set reads 1.5 as a string and --set-json (like a values file) as a
  // number; the chart refuses both.
  ...["--set", "--set-json"].flatMap((flag) =>
    ["-1", "0", "1.5"].map((value): [string, string[], RegExp] => [
      `a worker memory request of ${value} by ${flag}`,
      ["-f", ciDigests, flag, `worker.memoryRequestMb=${value}`],
      new RegExp(
        `worker\\.memoryRequestMb must be a whole number from 1 to worker\\.memoryMb \\(4608\\), not ${value.replace(".", "\\.")}`,
      ),
    ]),
  ),
];

const awsRender = (...args: string[]) =>
  render(["-f", ciDigests, "-f", awsExample, ...args]);
const consoleRender = () => awsRender("--set", "ingress.console.enabled=true");
const slackOff = render(["-f", ciDigests, "--set", "slack.enabled=false"]);
/**
 * The egress proxy's own egress. A model endpoint registered as on the
 * internal network is dialled from the proxy, so by default it reaches DNS
 * and every TCP port but the database's and the metrics listeners' (and
 * networkPolicy.egressProxy.denyPorts), on every address but
 * exceptCidrs. With restrict off its egress is open, as it was.
 */
function checkProxyEgress(
  label: string,
  manifests: Manifest[],
  expected: { restricted: boolean; denied: number[]; except?: string[] },
): string[] {
  const found: string[] = [];
  const policy = manifests.find(
    (m) =>
      m.kind === "NetworkPolicy" &&
      m.spec.podSelector?.matchLabels?.["app.kubernetes.io/component"] ===
        "egress-proxy",
  );
  if (policy === undefined) return [`${label}: no egress proxy NetworkPolicy`];
  const fail = (message: string) =>
    found.push(`${label}: NetworkPolicy/${policy.metadata.name}: ${message}`);
  const types = JSON.stringify([...policy.spec.policyTypes].sort());
  const rules: PolicyRule[] = policy.spec.egress ?? [];
  if (!expected.restricted) {
    if (types !== '["Ingress"]' || rules.length !== 0) {
      fail("restrict off must leave the proxy's egress open");
    }
    return found;
  }
  if (types !== '["Egress","Ingress"]') {
    fail(`policyTypes ${types} do not hold the proxy's egress`);
  }
  const admits = (protocol: string, port: number) =>
    rules.some((rule) =>
      // No port is every port.
      (rule.ports ?? [{}]).some(
        (p) =>
          p.port === undefined ||
          ((p.protocol ?? "TCP") === protocol &&
            Number(p.port) <= port &&
            port <= (p.endPort ?? Number(p.port))),
      ),
    );
  for (const port of expected.denied) {
    if (admits("TCP", port)) fail(`egress reaches TCP ${port}`);
  }
  // DNS, the authorizer and the gateway, the object store, a model server.
  for (const port of [53, 80, 443, 3100, 3200, 4000, 4566, 11434, 65535]) {
    if (!admits("TCP", port)) fail(`egress does not reach TCP ${port}`);
  }
  if (!admits("UDP", 53)) fail("egress does not reach DNS over UDP");
  if (admits("UDP", 5432)) fail("egress reaches UDP beyond DNS");
  // Every rule, the DNS one too: a rule without the exception would reach
  // an excepted address on its ports.
  for (const rule of rules) {
    const held = (rule.to ?? []).flatMap((peer) => peer.ipBlock?.except ?? []);
    if (
      JSON.stringify([...held].sort()) !==
      JSON.stringify([...(expected.except ?? [])].sort())
    ) {
      fail(`an egress rule excepts ${JSON.stringify(held)}`);
    }
    // Each family's whole range, or the other family would be shut by naming one.
    const cidrs = (rule.to ?? []).map((peer) => peer.ipBlock?.cidr);
    if (
      (expected.except ?? []).length > 0 &&
      JSON.stringify(cidrs) !== '["0.0.0.0/0","::/0"]'
    ) {
      fail(`egress names ${JSON.stringify(cidrs)}, not both address families`);
    }
  }
  return found;
}

/**
 * What the API holds a private upstream off by name: each Service of its
 * own the chart renders, among them a headless one that answers with every
 * api Pod, then the operator's. A name with no Service behind it would not
 * resolve, and the API then refuses every such connection's call.
 */
function checkPrivateDenyHosts(
  label: string,
  manifests: Manifest[],
  given: string[],
): string[] {
  const found: string[] = [];
  const api = manifests.find(
    (m) => m.kind === "Deployment" && m.metadata.name === "ap-werft-api",
  );
  const value: string | undefined = api?.spec.template.spec.containers[0].env
    // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
    .find((e: any) => e.name === "EGRESS_PRIVATE_DENY_HOSTS")?.value;
  const services = manifests.filter(
    (m) =>
      m.kind === "Service" &&
      m.spec.selector?.["app.kubernetes.io/component"] === "api",
  );
  const own = services.map((m) => m.metadata.name).sort();
  const listed = (value ?? "").split(",");
  if (
    JSON.stringify(listed.slice(0, own.length).sort()) !==
      JSON.stringify(own) ||
    JSON.stringify(listed.slice(own.length)) !== JSON.stringify(given)
  ) {
    found.push(
      `${label}: EGRESS_PRIVATE_DENY_HOSTS is ${value}, not the api Services ${own.join(",")} then ${given.join(",")}`,
    );
  }
  const pods = services.filter((m) => m.spec.clusterIP === "None");
  if (
    pods.length !== 1 ||
    pods[0]?.spec.publishNotReadyAddresses !== true ||
    !listed.includes(pods[0]?.metadata.name ?? "")
  ) {
    found.push(
      `${label}: no one headless api Service, unready Pods included, among the denied hosts`,
    );
  }
  return found;
}

/**
 * What the API always holds a private upstream off: every Service the chart
 * renders, the egress proxy's among them with a headless one that answers
 * with every proxy Pod. A Service left out is one a workspace MCP server
 * could be registered at.
 */
function checkComponentHosts(label: string, manifests: Manifest[]): string[] {
  const found: string[] = [];
  const api = manifests.find(
    (m) => m.kind === "Deployment" && m.metadata.name === "ap-werft-api",
  );
  const value: string | undefined = api?.spec.template.spec.containers[0].env
    // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
    .find((e: any) => e.name === "INSTALLATION_COMPONENT_HOSTS")?.value;
  const services = manifests
    .filter((m) => m.kind === "Service")
    .map((m) => m.metadata.name)
    .sort();
  if (
    JSON.stringify((value ?? "").split(",").sort()) !== JSON.stringify(services)
  ) {
    found.push(
      `${label}: INSTALLATION_COMPONENT_HOSTS is ${value}, not every Service ${services.join(",")}`,
    );
  }
  const proxyPods = manifests.filter(
    (m) =>
      m.kind === "Service" &&
      m.spec.clusterIP === "None" &&
      m.spec.selector?.["app.kubernetes.io/component"] === "egress-proxy",
  );
  if (
    proxyPods.length !== 1 ||
    proxyPods[0]?.spec.publishNotReadyAddresses !== true
  ) {
    found.push(
      `${label}: no one headless egress-proxy Service, unready Pods included`,
    );
  }
  // The scheduler, the reconciler and Slack report their addresses too, and
  // the API holds them off, but it waits on no report of theirs: they have
  // no Service to be seen by. That is sound only while nothing can be sent
  // to them: no container port, no Service, and the no-ingress policy on
  // their Pods. One of the three gone, they need a headless Service in the
  // reporting list, as the api and the proxy have.
  const noIngress = manifests.find(
    (m) =>
      m.kind === "NetworkPolicy" && m.metadata.name === "ap-werft-no-ingress",
  )?.spec;
  // The policy as it selects, not as it is spelled: it lets nothing in,
  // and a Pod is under it by its labels.
  const letsNothingIn =
    noIngress?.policyTypes?.includes("Ingress") === true &&
    Array.isArray(noIngress.ingress) &&
    noIngress.ingress.length === 0;
  // A label selector as Kubernetes reads one.
  // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
  const selects = (selector: any, labels: Record<string, string>): boolean =>
    Object.entries(selector?.matchLabels ?? {}).every(
      ([key, value]) => labels[key] === value,
    ) &&
    // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
    (selector?.matchExpressions ?? []).every((e: any) => {
      const has = Object.hasOwn(labels, e.key);
      if (e.operator === "In") return has && e.values.includes(labels[e.key]);
      if (e.operator === "NotIn")
        return !has || !e.values.includes(labels[e.key]);
      return e.operator === "Exists" ? has : !has;
    });
  const underNoIngress = (labels: Record<string, string>): boolean =>
    letsNothingIn && selects(noIngress?.podSelector, labels);
  for (const component of ["scheduler", "reconciler", "slack"]) {
    const workloads = manifests.filter(
      (m) =>
        m.kind === "Deployment" &&
        m.metadata.labels?.["app.kubernetes.io/component"] === component,
    );
    const ports = workloads.flatMap((m) =>
      // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
      m.spec.template.spec.containers.flatMap((c: any) => c.ports ?? []),
    );
    const labels: Record<string, string> =
      workloads[0]?.spec.template.metadata?.labels ?? {};
    // By what selects its Pods, whatever labels the selector goes by.
    const services = manifests.filter(
      (m) =>
        m.kind === "Service" &&
        Object.keys(m.spec.selector ?? {}).length > 0 &&
        selects({ matchLabels: m.spec.selector }, labels),
    );
    // Policies add up: one that lets something in opens what the
    // no-ingress one closes.
    const opened = manifests.filter(
      (m) =>
        m.kind === "NetworkPolicy" &&
        (m.spec.ingress ?? []).length > 0 &&
        selects(m.spec.podSelector, labels),
    );
    const closed = underNoIngress(labels) && opened.length === 0;
    if (
      workloads.length !== 1 ||
      ports.length > 0 ||
      services.length > 0 ||
      !closed
    ) {
      found.push(
        `${label}: ${component} is not one Deployment with no container port, no Service and the no-ingress policy alone on its Pods (${workloads.length} Deployments, ${ports.length} ports, ${services.length} Services, under the policy: ${underNoIngress(labels)}, policies that let in: ${opened.map((m) => m.metadata.name).join(",") || "none"}); the API waits on no address report of it`,
      );
    }
  }
  // The names that answer with Pods are the ones whose every Pod reports
  // its own addresses: the headless api and egress-proxy Services, both in
  // the list above. One left out is a Pod whose other addresses nothing
  // waits to learn.
  const reporting: string | undefined =
    api?.spec.template.spec.containers[0].env
      // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
      .find((e: any) => e.name === "INSTALLATION_REPORTING_HOSTS")?.value;
  // Each as name=component, the component the Service's Pods report as: a
  // name answers only with Pods of its own component.
  const headless = manifests
    .filter(
      (m) =>
        m.kind === "Service" &&
        m.spec.clusterIP === "None" &&
        ["api", "egress-proxy"].includes(
          m.spec.selector?.["app.kubernetes.io/component"],
        ),
    )
    .map(
      (m) =>
        `${m.metadata.name}=${m.spec.selector["app.kubernetes.io/component"]}`,
    )
    .sort();
  if (
    headless.length !== 2 ||
    JSON.stringify((reporting ?? "").split(",").sort()) !==
      JSON.stringify(headless)
  ) {
    found.push(
      `${label}: INSTALLATION_REPORTING_HOSTS is ${reporting}, not the headless api and egress-proxy Services with their components ${headless.join(",")}`,
    );
  }
  // The API asks every proxy Pod for the addresses it holds at that moment:
  // at the headless proxy name, which answers with each Pod, on the port
  // the proxy's credential listener is given. Asked at the load-balanced
  // Service it would hear one Pod of several.
  const asks: string | undefined = api?.spec.template.spec.containers[0].env
    // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
    .find((e: any) => e.name === "INSTALLATION_PROXY_ADDRESSES_URL")?.value;
  const credentialPort: string | undefined = manifests
    .find(
      (m) =>
        m.kind === "Deployment" &&
        m.metadata.labels?.["app.kubernetes.io/component"] === "egress-proxy",
    )
    ?.spec.template.spec.containers[0].env // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
    .find((e: any) => e.name === "EGRESS_CREDENTIAL_PORT")?.value;
  const asked = `http://${proxyPods[0]?.metadata.name}:${credentialPort}`;
  if (credentialPort === undefined || asks !== asked) {
    found.push(
      `${label}: INSTALLATION_PROXY_ADDRESSES_URL is ${asks}, not the headless egress-proxy Service on the credential port (${asked})`,
    );
  }
  // And the proxy's policy lets the API in for that question alone: on the
  // credential port, never the forward one. Read as it admits, not as it is
  // spelled: a rule with no peer admits every Pod, a peer with no Pod
  // selector every Pod of the namespaces or addresses it names, a rule
  // with no port every port, and a port may be the start of a range.
  const apiLabels: Record<string, string> =
    api?.spec.template.metadata.labels ?? {};
  // Every policy that holds the proxy's Pods, by what it selects: what one
  // of them admits is admitted.
  const proxyLabels: Record<string, string> =
    manifests.find(
      (m) =>
        m.kind === "Deployment" &&
        m.metadata.labels?.["app.kubernetes.io/component"] === "egress-proxy",
    )?.spec.template.metadata.labels ?? {};
  const fromApi = manifests
    .filter(
      (m) =>
        m.kind === "NetworkPolicy" &&
        // Left out or empty, a policy is one of ingress.
        (m.spec.policyTypes?.length
          ? m.spec.policyTypes
          : ["Ingress"]
        ).includes("Ingress") &&
        selects(m.spec.podSelector, proxyLabels),
    )
    .flatMap((m) => m.spec.ingress ?? [])
    // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
    .filter((rule: { from?: any[] }) => {
      const peers = rule.from ?? [];
      return (
        peers.length === 0 ||
        peers.some(
          (peer) =>
            peer.podSelector === undefined ||
            selects(peer.podSelector, apiLabels),
        )
      );
    })
    .flatMap((rule: { ports?: Port[] }) =>
      (rule.ports?.length ? rule.ports : [{} as Port]).map((p) =>
        p.port === undefined
          ? "every port"
          : `${p.protocol ?? "TCP"}/${p.port}${p.endPort === undefined || p.endPort === Number(p.port) ? "" : `-${p.endPort}`}`,
      ),
    );
  if (JSON.stringify(fromApi) !== JSON.stringify([`TCP/${credentialPort}`])) {
    found.push(
      `${label}: the egress proxy's policy admits the API on ${fromApi.join(",") || "nothing"}, not on the credential port alone`,
    );
  }
  return found;
}

/**
 * The headless Services this list added stay within Kubernetes' 63
 * characters at the longest fullname the chart makes (50), both metrics on.
 */
function checkServiceNameLength(): string[] {
  const release = "r".repeat(50);
  const result = spawnSync(
    "helm",
    [
      "template",
      release,
      chart,
      "-f",
      ciDigests,
      "--set",
      "api.metrics.enabled=true",
      "--set",
      "metrics.enabled=true",
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    return [`long release name: render failed: ${result.stderr.slice(0, 300)}`];
  }
  // The names this list made; -api-authorizer passed 63 before it.
  return [
    ...result.stdout.matchAll(/^kind: Service\nmetadata:\n {2}name: (\S+)/gm),
  ]
    .map((match) => match[1] as string)
    .filter((name) => /-(proxy|metrics)-pods$/.test(name) && name.length > 63)
    .map((name) => `long release name: Service ${name} passes 63 characters`);
}

const errors = [
  ...checkServiceNameLength(),
  ...checkCutTurnRetrySinceHook("default", render(["-f", ciDigests]), {
    deployments: [
      "ap-werft-api",
      "ap-werft-reconciler",
      "ap-werft-egress-proxy",
      "ap-werft-scheduler",
      "ap-werft-slack",
    ],
    grace: EGRESS_PROXY_GRACE_SECONDS,
  }),
  ...checkCutTurnRetrySinceHook(
    "scheduler and slack off, metrics on",
    render([
      "-f",
      ciDigests,
      "--set",
      "scheduler.enabled=false",
      "--set",
      "slack.enabled=false",
      "--set",
      "metrics.enabled=true",
      "--set",
      `metrics.terminationGracePeriodSeconds=${API_GRACE_SECONDS}`,
    ]),
    {
      deployments: [
        "ap-werft-api",
        "ap-werft-reconciler",
        "ap-werft-egress-proxy",
        "ap-werft-metrics",
      ],
      grace: EGRESS_PROXY_GRACE_SECONDS,
    },
  ),
  ...check("default", render(["-f", ciDigests]), true),
  ...check("slack off", slackOff, true),
  ...check(
    "scheduler off",
    render(["-f", ciDigests, "--set", "scheduler.enabled=false"]),
    false,
  ),
  ...check(
    "worker budget on",
    render([
      "-f",
      ciDigests,
      "--set",
      "scheduler.workerDisruptionBudget.enabled=true",
    ]),
    true,
    true,
  ),
  // The budget belongs to the scheduler's file: no scheduler, no budget.
  ...check(
    "worker budget on, scheduler off",
    render([
      "-f",
      ciDigests,
      "--set",
      "scheduler.enabled=false,scheduler.workerDisruptionBudget.enabled=true",
    ]),
    false,
  ),
  ...check("aws example", render(["-f", ciDigests, "-f", awsExample]), true),
  ...check(
    "aws example, scheduler off",
    render([
      "-f",
      ciDigests,
      "-f",
      awsExample,
      "--set",
      "scheduler.enabled=false",
    ]),
    false,
  ),
  ...checkCheckpointStorage("default", render(["-f", ciDigests]), {
    CHECKPOINT_OBJECT_STORE: "s3",
    CHECKPOINT_OBJECT_ENCRYPTION_CHECK: "enforce",
    CHECKPOINT_OBJECTS_LOST: "refuse",
    INSTALLATION_PROFILE: "production",
  }),
  ...checkCheckpointStorage("aws example", awsRender(), {
    CHECKPOINT_OBJECT_STORE: "s3",
  }),
  ...checkCheckpointStorage(
    "checkpoint storage values",
    render([
      "-f",
      ciDigests,
      "--set",
      "config.checkpoints.objectStore=disabled",
      "--set",
      "config.checkpoints.encryptionCheck=warn",
      "--set",
      "config.checkpoints.protection=unversioned",
      "--set",
      "config.checkpoints.bucket=other",
      "--set",
      "config.aws.endpointUrl=http://store:9000",
      "--set",
      "config.checkpoints.objectsLost=forget",
      "--set",
      "config.installation.profile=test",
    ]),
    {
      CHECKPOINT_OBJECT_STORE: "disabled",
      CHECKPOINT_OBJECT_ENCRYPTION_CHECK: "warn",
      CHECKPOINT_OBJECTS_LOST: "forget",
      INSTALLATION_PROFILE: "test",
      CHECKPOINT_OBJECT_PROTECTION: "unversioned",
      S3_BUCKET: "other",
      AWS_ENDPOINT_URL: "http://store:9000",
    },
  ),
];
for (const declaration of [undefined, false, true]) {
  const manifests = render([
    "-f",
    ciDigests,
    ...(declaration === undefined
      ? []
      : ["--set", `worker.workspace.enforcedByStorage=${declaration}`]),
  ]);
  const scheduler = manifests.find(
    (m) =>
      m.kind === "Deployment" &&
      m.metadata.labels?.["app.kubernetes.io/component"] === "scheduler",
  );
  const env: { name: string; value?: string }[] =
    scheduler === undefined ? [] : podSpecOf(scheduler).containers[0].env;
  if (
    env.find(
      (entry) => entry.name === "EXECUTION_WORKSPACE_ENFORCED_BY_STORAGE",
    )?.value !== String(declaration ?? false)
  ) {
    errors.push(
      `workspace storage declaration ${declaration}: scheduler env did not preserve the boolean`,
    );
  }
}
// Settings left in values go to the migrate Job alone, to be named as
// ignored, the source the api's env let win first: a 0 in api.extraEnv is a
// value, not unset.
{
  const manifests = render([
    "-f",
    ciDigests,
    "--set-json",
    'api.extraEnv={"SESSION_TOKEN_LIMIT":0}',
    "--set-json",
    'config.limits={"EXECUTION_SLOT_LIMIT":10,"MAX_TURN_SECONDS":3600,"PROVIDER_MAX_RETRIES":2,"SESSION_TOKEN_LIMIT":5000,"SESSION_COST_LIMIT_USD":9}',
    "--set",
    "api.workspaceEnforce=fail",
    "--set",
    "slack.enabled=true",
    "--set",
    "metrics.enabled=true",
  ]);
  const envOf = (component: string) => {
    const m = manifests.find(
      (x) => componentOf(x) === component && podSpecOf(x) !== undefined,
    );
    if (m === undefined) {
      errors.push(`carried settings: no ${component} workload rendered`);
      return new Map<string, string | undefined>();
    }
    const env: { name: string; value?: string }[] =
      podSpecOf(m).containers[0].env;
    return new Map(env.map((e) => [e.name, e.value]));
  };
  const carried = envOf("migrate");
  const want = {
    SESSION_TOKEN_LIMIT: "0",
    SESSION_COST_LIMIT_USD: "9",
    WORKSPACE_ENFORCE: "fail",
    MAX_TURN_SECONDS: "3600",
    PROVIDER_MAX_RETRIES: "2",
  };
  for (const [name, value] of Object.entries(want)) {
    if (carried.get(name) !== value) {
      errors.push(
        `carried settings: migrate ${name} is ${carried.get(name)}, not ${value}`,
      );
    }
  }
  for (const role of ["scheduler", "slack", "metrics"]) {
    for (const name of [...Object.keys(want), "STORAGE_LIMIT_BYTES"]) {
      if (envOf(role).has(name)) {
        errors.push(`carried settings: ${role} still gets ${name}`);
      }
    }
  }
  for (const name of [
    "SESSION_COST_LIMIT_USD",
    "WORKSPACE_ENFORCE",
    "MAX_TURN_SECONDS",
    "PROVIDER_MAX_RETRIES",
  ]) {
    if (envOf("api").has(name)) {
      errors.push(`carried settings: api still gets ${name}`);
    }
  }
}
// Every role that sends telemetry, and the proxy that carries the workers',
// is told one address, the api's ingest: on its internal Service, or where
// api.extraEnv says. Only the api is told where it is sent on to.
for (const ingest of ["http://api:4319", undefined]) {
  const manifests = render([
    "-f",
    ciDigests,
    "--set-json",
    `api.extraEnv=${JSON.stringify({
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.example.com:4318",
      ...(ingest === undefined ? {} : { TRACE_INGEST_URL: ingest }),
    })}`,
  ]);
  const value = ingest ?? "http://ap-werft-api-internal:4319";
  for (const role of [
    "api",
    "slack",
    "scheduler",
    "reconciler",
    "egress-proxy",
  ]) {
    const workload = manifests.find(
      (x) => componentOf(x) === role && podSpecOf(x) !== undefined,
    );
    const env: { name: string; value?: string }[] =
      workload === undefined ? [] : podSpecOf(workload).containers[0].env;
    const named = env.filter(
      (e) =>
        e.name === "TRACE_INGEST_URL" ||
        (role !== "api" && e.name.startsWith("OTEL_")),
    );
    const expected = [{ name: "TRACE_INGEST_URL", value }];
    if (JSON.stringify(named) !== JSON.stringify(expected)) {
      errors.push(
        `telemetry ingest: ${role} gets ${JSON.stringify(named)}, not ${JSON.stringify(expected)}`,
      );
    }
  }
  // The public Service may be a load balancer: the port stands on it only
  // for an operator whose own address may name it.
  const withIngest = manifests
    .filter(
      (x) =>
        x.kind === "Service" &&
        x.spec.ports?.some((p: { port: number }) => p.port === 4319),
    )
    .map((x) => x.metadata.name)
    .sort();
  const expectedServices = [
    ...(ingest === undefined ? [] : ["ap-werft-api"]),
    "ap-werft-api-internal",
  ];
  if (JSON.stringify(withIngest) !== JSON.stringify(expectedServices)) {
    errors.push(
      `telemetry ingest: on the Services ${withIngest.join(", ")}, not ${expectedServices.join(", ")}`,
    );
  }
  // The other roles reach that one port of the api.
  const apiPolicy = manifests.find(
    (x) => x.kind === "NetworkPolicy" && x.metadata.name === "ap-werft-api",
  );
  type Rule = {
    from?: { podSelector?: { matchLabels?: Record<string, string> } }[];
    ports: { port: number }[];
  };
  const rules: Rule[] = apiPolicy?.spec.ingress ?? [];
  for (const role of ["slack", "scheduler", "reconciler"]) {
    const ports = rules
      .filter((rule) =>
        rule.from?.some(
          (peer) =>
            peer.podSelector?.matchLabels?.["app.kubernetes.io/component"] ===
            role,
        ),
      )
      .flatMap((rule) => rule.ports.map((p) => p.port));
    if (JSON.stringify(ports) !== "[4319]") {
      errors.push(
        `telemetry ingest: ${role} reaches the api's ports ${ports.join(", ") || "none"}, not 4319 alone`,
      );
    }
  }
}
// The slack role begins turns' traces, so it samples as the api does; where
// they are sent, and with which headers, only the api is told.
{
  const kept = {
    OTEL_TRACES_EXPORTER: "otlp",
    OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.example.com:4318",
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT:
      "http://collector.example.com:4318/v1/traces",
    OTEL_EXPORTER_OTLP_PROTOCOL: "http/protobuf",
    OTEL_EXPORTER_OTLP_HEADERS: "x-team=werft",
    OTEL_EXPORTER_OTLP_TRACES_HEADERS: "x-signal=traces",
    TRACE_TENANT_HEADER: "X-Scope-OrgID: {workspace_id}",
    TRACE_TENANT_HEADERS_FILE: "/etc/werft/trace-tenants.json",
    TRACE_INSTALL_TENANT: "install",
    OTEL_SERVICE_NAME: "werft-api-eu",
    TRACE_CONTENT_MODE: "metadata",
  };
  const exported = {
    OTEL_TRACES_SAMPLER: "traceidratio",
    OTEL_TRACES_SAMPLER_ARG: "0.5",
  };
  const manifests = render([
    "-f",
    ciDigests,
    "--set-json",
    `api.extraEnv=${JSON.stringify({ ...exported, ...kept })}`,
  ]);
  const slack = manifests.find(
    (x) => componentOf(x) === "slack" && podSpecOf(x) !== undefined,
  );
  const env: { name: string; value?: string }[] =
    slack === undefined ? [] : podSpecOf(slack).containers[0].env;
  const got = new Map(env.map((e) => [e.name, e.value]));
  for (const [name, value] of Object.entries(exported)) {
    if (got.get(name) !== value) {
      errors.push(
        `slack traces: slack ${name} is ${got.get(name)}, not ${value}`,
      );
    }
  }
  for (const name of Object.keys(kept)) {
    if (got.has(name)) errors.push(`slack traces: slack gets ${name}`);
  }
  const off = render(["-f", ciDigests]).find(
    (x) => componentOf(x) === "slack" && podSpecOf(x) !== undefined,
  );
  const offEnv: { name: string }[] =
    off === undefined ? [] : podSpecOf(off).containers[0].env;
  if (offEnv.some((e) => e.name.startsWith("OTEL_"))) {
    errors.push("slack traces: slack gets an OTEL_ key the api was not given");
  }
}
// The worker limits reach migrate, to be named as ignored, as the scheduler
// read them, which started the workers: its extraEnv over config.limits; the
// api's extraEnv never reached a worker.
{
  const manifests = render([
    "-f",
    ciDigests,
    "--set-json",
    'scheduler.extraEnv={"MAX_TURN_SECONDS":600}',
    "--set-json",
    'api.extraEnv={"MAX_TURN_SECONDS":900,"PROVIDER_MAX_RETRIES":5}',
    "--set-json",
    'config.limits={"EXECUTION_SLOT_LIMIT":10,"MAX_TURN_SECONDS":3600,"PROVIDER_MAX_RETRIES":1}',
  ]);
  const migrate = manifests.find(
    (x) => componentOf(x) === "migrate" && podSpecOf(x) !== undefined,
  );
  const env: { name: string; value?: string }[] =
    migrate === undefined ? [] : podSpecOf(migrate).containers[0].env;
  const carried = new Map(env.map((e) => [e.name, e.value]));
  for (const [name, value] of Object.entries({
    MAX_TURN_SECONDS: "600",
    PROVIDER_MAX_RETRIES: "1",
  })) {
    if (carried.get(name) !== value) {
      errors.push(
        `carried worker limits: migrate ${name} is ${carried.get(name)}, not ${value}`,
      );
    }
  }
}
// The archive settings reach migrate, to be named as ignored, from
// sessionArchive alone, which was all its CronJob read: an explicit 0 and
// false are values, the api's extraEnv never reached it, and an unset key
// sends nothing. The CronJob reads them from the console, so it gets neither.
for (const [label, args, want] of [
  ["unset", [], {}],
  [
    "0 and false",
    [
      "--set",
      "sessionArchive.afterDays=0",
      "--set",
      "sessionArchive.dryRun=false",
      "--set-json",
      'api.extraEnv={"SESSION_ARCHIVE_AFTER_DAYS":90}',
    ],
    { SESSION_ARCHIVE_AFTER_DAYS: "0", SESSION_ARCHIVE_DRY_RUN: "false" },
  ],
  [
    "a value it refuses",
    ["--set", "sessionArchive.afterDays=45.5"],
    { SESSION_ARCHIVE_AFTER_DAYS: "45.5" },
  ],
] as const) {
  const manifests = render(["-f", ciDigests, ...args]);
  const envOf = (component: string) => {
    const m = manifests.find(
      (x) => componentOf(x) === component && podSpecOf(x) !== undefined,
    );
    const env: { name: string; value?: string }[] =
      m === undefined ? [] : podSpecOf(m).containers[0].env;
    return new Map(env.map((e) => [e.name, e.value]));
  };
  const carried = envOf("migrate");
  const archive = envOf("session-archive");
  for (const name of [
    "SESSION_ARCHIVE_AFTER_DAYS",
    "SESSION_ARCHIVE_DRY_RUN",
  ]) {
    const value = (want as Record<string, string>)[name];
    if (carried.get(name) !== value) {
      errors.push(
        `carried archive settings (${label}): migrate ${name} is ${carried.get(name)}, not ${value}`,
      );
    }
    if (archive.has(name)) {
      errors.push(
        `carried archive settings (${label}): the CronJob still gets ${name}`,
      );
    }
  }
  if (archive.size === 0) {
    errors.push(`carried archive settings (${label}): no CronJob rendered`);
  }
}
// The workspace TTLs reach migrate, to be named as ignored, as the scheduler
// read them: its extraEnv over config.limits, never the api's. Migrate
// names nothing for an explicit "". scheduler.extraEnv still reaches
// the scheduler verbatim, where nothing reads it; config.limits no longer
// does.
for (const [label, args, want, passedThrough] of [
  ["unset", [], {}, []],
  [
    "scheduler sources",
    [
      "--set-json",
      'scheduler.extraEnv={"EXECUTION_WORKSPACE_STOPPED_TTL_SEC":0}',
      "--set-json",
      'api.extraEnv={"EXECUTION_WORKSPACE_PAUSED_TTL_SEC":5}',
      "--set-json",
      'config.limits={"EXECUTION_SLOT_LIMIT":10,"EXECUTION_WORKSPACE_STOPPED_TTL_SEC":3600,"EXECUTION_WORKSPACE_PAUSED_TTL_SEC":7200}',
    ],
    {
      EXECUTION_WORKSPACE_STOPPED_TTL_SEC: "0",
      EXECUTION_WORKSPACE_PAUSED_TTL_SEC: "7200",
    },
    ["EXECUTION_WORKSPACE_STOPPED_TTL_SEC"],
  ],
  [
    "an explicit empty value",
    [
      "--set-json",
      'scheduler.extraEnv={"EXECUTION_WORKSPACE_PAUSED_TTL_SEC":""}',
    ],
    { EXECUTION_WORKSPACE_PAUSED_TTL_SEC: "" },
    ["EXECUTION_WORKSPACE_PAUSED_TTL_SEC"],
  ],
] as const) {
  const manifests = render(["-f", ciDigests, ...args]);
  const envOf = (component: string) => {
    const m = manifests.find(
      (x) => componentOf(x) === component && podSpecOf(x) !== undefined,
    );
    const env: { name: string; value?: string }[] =
      m === undefined ? [] : podSpecOf(m).containers[0].env;
    return new Map(env.map((e) => [e.name, e.value]));
  };
  const carried = envOf("migrate");
  const scheduler = envOf("scheduler");
  for (const name of [
    "EXECUTION_WORKSPACE_STOPPED_TTL_SEC",
    "EXECUTION_WORKSPACE_PAUSED_TTL_SEC",
  ]) {
    const value = (want as Record<string, string>)[name];
    if (carried.get(name) !== value) {
      errors.push(
        `carried workspace TTLs (${label}): migrate ${name} is ${carried.get(name)}, not ${value}`,
      );
    }
    if (
      scheduler.has(name) !==
      (passedThrough as readonly string[]).includes(name)
    ) {
      errors.push(
        `carried workspace TTLs (${label}): the scheduler ${scheduler.has(name) ? "still gets" : "lost its extraEnv"} ${name}`,
      );
    }
  }
}
// The workspace GC age and the three switches reach migrate, to be named as
// ignored, as their roles read them: the GC age as the scheduler did
// (extraEnv, config.limits, then worker.workspace.gcMinAgeSec), the link
// closing as the slack role did (extraEnv, then config.limits), the
// reconciler dry run from its extraEnv alone and the checkpoint GC one from
// checkpointGc.dryRun alone; the api's extraEnv reached none of them. The
// scheduler and the CronJob get no values' line any more; an extraEnv line
// is the operator's own.
{
  const SWITCH_NAMES = [
    "EXECUTION_WORKSPACE_GC_MIN_AGE_SEC",
    "CHECKPOINT_GC_DRY_RUN",
    "RECONCILER_DRY_RUN",
    "SLACK_ROLE_CLOSE_LINKS",
  ];
  for (const [label, args, want, roleWant] of [
    ["unset", [], {}, { scheduler: undefined, checkpoint: undefined }],
    [
      "the chart values",
      [
        "--set",
        "worker.workspace.gcMinAgeSec=600",
        "--set",
        "checkpointGc.dryRun=true",
      ],
      {
        EXECUTION_WORKSPACE_GC_MIN_AGE_SEC: "600",
        CHECKPOINT_GC_DRY_RUN: "true",
      },
      { scheduler: undefined, checkpoint: undefined },
    ],
    [
      "role sources",
      [
        "--set",
        "worker.workspace.gcMinAgeSec=600",
        "--set-json",
        'scheduler.extraEnv={"EXECUTION_WORKSPACE_GC_MIN_AGE_SEC":0}',
        "--set-json",
        'slack.extraEnv={"SLACK_ROLE_CLOSE_LINKS":true}',
        "--set-json",
        'reconciler.extraEnv={"RECONCILER_DRY_RUN":"1"}',
        "--set-json",
        'api.extraEnv={"CHECKPOINT_GC_DRY_RUN":true,"SLACK_ROLE_CLOSE_LINKS":false}',
        "--set-json",
        'config.limits={"EXECUTION_SLOT_LIMIT":10,"EXECUTION_WORKSPACE_GC_MIN_AGE_SEC":7200,"SLACK_ROLE_CLOSE_LINKS":false}',
      ],
      {
        EXECUTION_WORKSPACE_GC_MIN_AGE_SEC: "0",
        RECONCILER_DRY_RUN: "1",
        SLACK_ROLE_CLOSE_LINKS: "true",
      },
      { scheduler: "0", checkpoint: undefined },
    ],
    [
      "config.limits alone",
      [
        "--set-json",
        'config.limits={"EXECUTION_SLOT_LIMIT":10,"EXECUTION_WORKSPACE_GC_MIN_AGE_SEC":7200,"SLACK_ROLE_CLOSE_LINKS":false,"RECONCILER_DRY_RUN":true}',
      ],
      {
        EXECUTION_WORKSPACE_GC_MIN_AGE_SEC: "7200",
        SLACK_ROLE_CLOSE_LINKS: "false",
      },
      { scheduler: undefined, checkpoint: undefined },
    ],
    [
      "an explicit empty GC age",
      [
        "--set-json",
        'scheduler.extraEnv={"EXECUTION_WORKSPACE_GC_MIN_AGE_SEC":""}',
      ],
      { EXECUTION_WORKSPACE_GC_MIN_AGE_SEC: "" },
      { scheduler: "", checkpoint: undefined },
    ],
  ] as const) {
    const manifests = render(["-f", ciDigests, ...args]);
    const envOf = (component: string) => {
      const m = manifests.find(
        (x) => componentOf(x) === component && podSpecOf(x) !== undefined,
      );
      const env: { name: string; value?: string }[] =
        m === undefined ? [] : podSpecOf(m).containers[0].env;
      return env;
    };
    const carried = envOf("migrate");
    for (const name of SWITCH_NAMES) {
      const got = carried.filter((e) => e.name === name).map((e) => e.value);
      const value = (want as Record<string, string>)[name];
      if (got.length !== (value === undefined ? 0 : 1) || got[0] !== value) {
        errors.push(
          `carried switches (${label}): migrate ${name} is ${JSON.stringify(got)}, not ${value}`,
        );
      }
    }
    // Kubernetes takes the last of two same-named entries, as the old
    // roles did.
    for (const [component, name, value] of [
      ["scheduler", "EXECUTION_WORKSPACE_GC_MIN_AGE_SEC", roleWant.scheduler],
      ["checkpoint-gc", "CHECKPOINT_GC_DRY_RUN", roleWant.checkpoint],
    ] as const) {
      const env = envOf(component);
      if (env.length === 0) {
        errors.push(`carried switches (${label}): no ${component} rendered`);
      }
      const got = env.filter((e) => e.name === name).at(-1)?.value;
      if (got !== value) {
        errors.push(
          `carried switches (${label}): ${component} ${name} is ${got}, not ${value}`,
        );
      }
    }
  }
}
// The event replay size and the trace content and ingest sizes go to migrate
// from where the API read them: api.extraEnv, then config.limits. The API
// keeps its own extraEnv lines.
{
  const TRACE_NAMES = [
    "SSE_REPLAY_MAX_BYTES",
    "TRACE_CONTENT_MODE",
    "TRACE_CONTENT_MAX_BYTES",
    "TRACE_INGEST_MAX_REQUEST_BYTES",
    "TRACE_INGEST_MAX_BYTES_PER_MIN",
    "TRACE_MAX_BYTES_PER_TRACE",
  ];
  for (const [label, args, want, apiContentMode] of [
    ["unset", [], {}, undefined],
    [
      "api.extraEnv over config.limits",
      [
        "--set-json",
        'api.extraEnv={"SSE_REPLAY_MAX_BYTES":65536,"TRACE_CONTENT_MODE":"metadata","TRACE_INGEST_MAX_REQUEST_BYTES":"2097152"}',
        "--set-json",
        'config.limits={"EXECUTION_SLOT_LIMIT":10,"SSE_REPLAY_MAX_BYTES":1024,"TRACE_CONTENT_MAX_BYTES":1000,"TRACE_INGEST_MAX_BYTES_PER_MIN":"1048576","TRACE_MAX_BYTES_PER_TRACE":"4194304"}',
      ],
      {
        SSE_REPLAY_MAX_BYTES: "65536",
        TRACE_CONTENT_MODE: "metadata",
        TRACE_CONTENT_MAX_BYTES: "1000",
        TRACE_INGEST_MAX_REQUEST_BYTES: "2097152",
        TRACE_INGEST_MAX_BYTES_PER_MIN: "1048576",
        TRACE_MAX_BYTES_PER_TRACE: "4194304",
      },
      "metadata",
    ],
    [
      "explicit empty values",
      [
        "--set-json",
        'api.extraEnv={"SSE_REPLAY_MAX_BYTES":"","TRACE_CONTENT_MODE":""}',
      ],
      { SSE_REPLAY_MAX_BYTES: "", TRACE_CONTENT_MODE: "" },
      "",
    ],
  ] as const) {
    const manifests = render(["-f", ciDigests, ...args]);
    const envOf = (component: string) => {
      const m = manifests.find(
        (x) => componentOf(x) === component && podSpecOf(x) !== undefined,
      );
      const env: { name: string; value?: string }[] =
        m === undefined ? [] : podSpecOf(m).containers[0].env;
      return env;
    };
    const carried = envOf("migrate");
    for (const name of TRACE_NAMES) {
      const got = carried.filter((e) => e.name === name).map((e) => e.value);
      const value = (want as Record<string, string>)[name];
      if (got.length !== (value === undefined ? 0 : 1) || got[0] !== value) {
        errors.push(
          `carried trace sizes (${label}): migrate ${name} is ${JSON.stringify(got)}, not ${value}`,
        );
      }
    }
    const api = envOf("api");
    if (api.length === 0) {
      errors.push(`carried trace sizes (${label}): no api rendered`);
    }
    const got = api
      .filter((e) => e.name === "TRACE_CONTENT_MODE")
      .at(-1)?.value;
    if (got !== apiContentMode) {
      errors.push(
        `carried trace sizes (${label}): api TRACE_CONTENT_MODE is ${got}, not ${apiContentMode}`,
      );
    }
  }
}
// The Slack waits go to migrate from where the slack role read them:
// slack.extraEnv, then config.limits, and for the input hold then
// slack.inputHoldSec; the package age from where the API did. The slack role
// is handed its own extraEnv alone.
{
  const NAMES = [
    "SLACK_ROLE_INPUT_HOLD_SEC",
    "SLACK_ROLE_TASK_REPLY_WAIT_SEC",
    "PACKAGES_MIN_RELEASE_AGE_DAYS",
  ];
  for (const [label, args, want, slackHold] of [
    ["unset", [], {}, undefined],
    [
      "slack.inputHoldSec alone",
      ["--set", "slack.inputHoldSec=7200"],
      { SLACK_ROLE_INPUT_HOLD_SEC: "7200" },
      undefined,
    ],
    [
      "config.limits over slack.inputHoldSec",
      [
        "--set",
        "slack.inputHoldSec=7200",
        "--set-json",
        'config.limits={"SLACK_ROLE_INPUT_HOLD_SEC":900,"PACKAGES_MIN_RELEASE_AGE_DAYS":3}',
      ],
      {
        SLACK_ROLE_INPUT_HOLD_SEC: "900",
        PACKAGES_MIN_RELEASE_AGE_DAYS: "3",
      },
      undefined,
    ],
    [
      "extraEnv over config.limits",
      [
        "--set",
        "slack.inputHoldSec=7200",
        "--set-json",
        'slack.extraEnv={"SLACK_ROLE_INPUT_HOLD_SEC":600,"SLACK_ROLE_TASK_REPLY_WAIT_SEC":"45"}',
        "--set-json",
        'config.limits={"SLACK_ROLE_INPUT_HOLD_SEC":900,"SLACK_ROLE_TASK_REPLY_WAIT_SEC":60,"PACKAGES_MIN_RELEASE_AGE_DAYS":3}',
        "--set-json",
        'api.extraEnv={"PACKAGES_MIN_RELEASE_AGE_DAYS":14}',
      ],
      {
        SLACK_ROLE_INPUT_HOLD_SEC: "600",
        SLACK_ROLE_TASK_REPLY_WAIT_SEC: "45",
        PACKAGES_MIN_RELEASE_AGE_DAYS: "14",
      },
      "600",
    ],
    [
      "explicit empty values",
      [
        "--set-json",
        'slack.extraEnv={"SLACK_ROLE_INPUT_HOLD_SEC":"","SLACK_ROLE_TASK_REPLY_WAIT_SEC":""}',
        "--set-json",
        'api.extraEnv={"PACKAGES_MIN_RELEASE_AGE_DAYS":""}',
      ],
      {
        SLACK_ROLE_INPUT_HOLD_SEC: "",
        SLACK_ROLE_TASK_REPLY_WAIT_SEC: "",
        PACKAGES_MIN_RELEASE_AGE_DAYS: "",
      },
      "",
    ],
  ] as const) {
    const manifests = render(["-f", ciDigests, ...args]);
    const envOf = (component: string) => {
      const m = manifests.find(
        (x) => componentOf(x) === component && podSpecOf(x) !== undefined,
      );
      const env: { name: string; value?: string }[] =
        m === undefined ? [] : podSpecOf(m).containers[0].env;
      return env;
    };
    const carried = envOf("migrate");
    for (const name of NAMES) {
      const got = carried.filter((e) => e.name === name).map((e) => e.value);
      const value = (want as Record<string, string>)[name];
      if (got.length !== (value === undefined ? 0 : 1) || got[0] !== value) {
        errors.push(
          `carried Slack waits and package age (${label}): migrate ${name} is ${JSON.stringify(got)}, not ${value}`,
        );
      }
    }
    const slack = envOf("slack");
    if (slack.length === 0) {
      errors.push(
        `carried Slack waits and package age (${label}): no slack rendered`,
      );
    }
    const got = slack
      .filter((e) => e.name === "SLACK_ROLE_INPUT_HOLD_SEC")
      .at(-1)?.value;
    if (got !== slackHold) {
      errors.push(
        `carried Slack waits and package age (${label}): slack SLACK_ROLE_INPUT_HOLD_SEC is ${got}, not ${slackHold}`,
      );
    }
  }
}
errors.push(
  ...checkUpgradeHook("default", render(["-f", ciDigests]), true, []),
  ...checkUpgradeHook(
    "approved sessions",
    render([
      "-f",
      ciDigests,
      "--set-json",
      'upgrade.approvedSessions=["s-1","s-2"]',
    ]),
    true,
    ["s-1", "s-2"],
  ),
  ...checkUpgradeHook(
    "scheduler off",
    render(["-f", ciDigests, "--set", "scheduler.enabled=false"]),
    false,
    [],
  ),
  // The gateway address the check compares is the one the scheduler ends up
  // with, wherever the values name it.
  ...[
    ["config.limits.WORKER_GATEWAY_URL=http://limits:3200"],
    ["scheduler.extraEnv.WORKER_GATEWAY_URL=http://extra:3200"],
    [
      "config.limits.WORKER_GATEWAY_URL=http://limits:3200",
      "scheduler.extraEnv.WORKER_GATEWAY_URL=http://extra:3200",
    ],
    ["scheduler.extraEnv.WORKER_GATEWAY_URL="],
  ].flatMap((values) =>
    checkUpgradeHook(
      `gateway address (${values.join(", ")})`,
      render(["-f", ciDigests, ...values.flatMap((v) => ["--set", v])]),
      true,
      [],
    ),
  ),
  ...checkObjectStoreKeys("default", render(["-f", ciDigests]), true),
  ...checkObjectStoreKeys(
    "aws example",
    render(["-f", ciDigests, "-f", awsExample]),
    false,
  ),
  ...checkSecretKey("default", render(["-f", ciDigests]), true),
  ...checkSecretKey(
    "aws example",
    render(["-f", ciDigests, "-f", awsExample]),
    true,
  ),
  ...checkSecretKey("slack off", slackOff, false),
  ...checkAppDatabase("default", render(["-f", ciDigests]), APP_DATABASE_APPS),
  ...checkAppDatabase(
    "aws example",
    render(["-f", ciDigests, "-f", awsExample]),
    APP_DATABASE_APPS,
  ),
  ...checkAppDatabase(
    "slack off",
    slackOff,
    APP_DATABASE_APPS.filter((app) => app !== "slack"),
  ),
  ...checkAuditExportKey("default", ["-f", ciDigests]),
  ...checkAuditExportKey("aws example", ["-f", ciDigests, "-f", awsExample]),
  ...checkSlack("default", render(["-f", ciDigests]), true),
  ...checkSlack(
    "aws example",
    render(["-f", ciDigests, "-f", awsExample]),
    true,
  ),
  ...checkSlack("slack off", slackOff, false),
  ...checkApiAndSlackRoles(false),
  ...checkApiAndSlackRoles(true),
  ...checkIngress("default", render(["-f", ciDigests]), false),
  ...checkIngress(
    "default, ingress on",
    render([
      "-f",
      ciDigests,
      "--set",
      "ingress.enabled=true",
      "--set",
      "ingress.hosts[0].host=agent-platform.example.com",
    ]),
    true,
    false,
  ),
  ...checkIngress("aws example", awsRender(), true, false),
  ...checkIngress("aws example, console on", consoleRender(), true, true),
  ...["traefik", "nginx"].flatMap((name) =>
    checkIngress(
      `console on ${name}`,
      render([
        "-f",
        ciDigests,
        "--set",
        "ingress.enabled=true,ingress.console.enabled=true",
        "--set",
        `ingress.className=${name}`,
        "--set",
        "ingress.hosts[0].host=agent-platform.example.com",
      ]),
      true,
      true,
    ),
  ),
);
// The chart cannot render these, so break a good render by hand.
const CONSOLE_BREAKS: [string, (ingress: Manifest) => void, string][] = [
  [
    "no /internal rule",
    (ingress) => ingress.spec.rules[0].http.paths.shift(),
    "/ routes /internal",
  ],
  [
    "/ ahead of /internal",
    ({ spec }) =>
      spec.rules[0].http.paths.unshift(spec.rules[0].http.paths.pop()),
    "/ routes /internal",
  ],
  [
    "no fixed-response action",
    ({ metadata }) => {
      for (const key of Object.keys(metadata.annotations ?? {})) {
        if (key.startsWith(ALB_ACTION)) delete metadata.annotations?.[key];
      }
    },
    "/internal routes /internal",
  ],
  [
    "a fixed-response the ALB refuses",
    ({ metadata }) => {
      for (const key of Object.keys(metadata.annotations ?? {})) {
        if (key.startsWith(ALB_ACTION) && metadata.annotations) {
          metadata.annotations[key] = metadata.annotations[key].replace(
            "text/plain",
            "invalid",
          );
        }
      }
    },
    "/internal routes /internal",
  ],
  [
    "a fixed-response with a body over the ALB's limit",
    ({ metadata }) => {
      if (metadata.annotations) {
        metadata.annotations[`${ALB_ACTION}block-internal`] = JSON.stringify({
          ...BLOCK_ACTION,
          fixedResponseConfig: {
            ...BLOCK_ACTION.fixedResponseConfig,
            messageBody: "x".repeat(1025),
          },
        });
      }
    },
    "/internal routes /internal",
  ],
  [
    "the ALB's own 404 on another controller",
    ({ spec }) => {
      spec.ingressClassName = "nginx";
    },
    "/internal routes /internal",
  ],
  [
    "no controller named",
    ({ spec }) => {
      delete spec.ingressClassName;
    },
    "the console needs an ingressClassName",
  ],
  ...[
    "alb.ingress.kubernetes.io/conditions.block-internal",
    "alb.ingress.kubernetes.io/conditions.ap-werft-api",
    "alb.ingress.kubernetes.io/transforms.ap-werft-api",
    "alb.ingress.kubernetes.io/group.order",
    "kubernetes.io/ingress.class",
  ].map((key): [string, (ingress: Manifest) => void, string] => [
    key,
    ({ metadata }) => {
      metadata.annotations = { ...metadata.annotations, [key]: "x" };
    },
    `${key} can route /internal past the 404`,
  ]),
  [
    "/ on another Service",
    ({ spec }) => {
      spec.rules[0].http.paths.at(-1).backend.service.name = "elsewhere";
    },
    "/ does not route to Service/ap-werft-api port http",
  ],
];
for (const [name, breakIngress, expected] of CONSOLE_BREAKS) {
  const manifests = consoleRender();
  manifests.filter((m) => m.kind === "Ingress").forEach(breakIngress);
  if (!checkIngress(name, manifests, true).some((e) => e.endsWith(expected))) {
    errors.push(`a console Ingress with ${name} was not refused`);
  }
}
const exposed = checkIngress(
  "aws example, internet-facing",
  render([
    "-f",
    ciDigests,
    "-f",
    awsExample,
    "--set-string",
    "ingress.annotations.alb\\.ingress\\.kubernetes\\.io/scheme=internet-facing",
  ]),
  true,
);
if (!exposed.some((error) => error.includes("internet-facing;"))) {
  errors.push("an internet-facing ALB scheme was not refused");
}
// No container is handed a BOOTSTRAP_TOKEN: the first owner comes from a
// setup link.
for (const m of render(["-f", ciDigests])) {
  const pod = podSpecOf(m);
  if (pod === undefined) continue;
  for (const c of [...(pod.initContainers ?? []), ...pod.containers]) {
    if (
      (c.env ?? []).some((v: { name: string }) =>
        v.name.startsWith("BOOTSTRAP_TOKEN"),
      )
    ) {
      errors.push(
        `${m.kind}/${m.metadata.name}: container ${c.name} has BOOTSTRAP_TOKEN`,
      );
    }
  }
}
const metricsOn = render(["-f", ciDigests, "--set", "metrics.enabled=true"]);
const metricsOnNoPolicy = render([
  "-f",
  ciDigests,
  "--set",
  "metrics.enabled=true",
  "--set",
  "networkPolicy.enabled=false",
]);
const metricsOnAws = render([
  "-f",
  ciDigests,
  "-f",
  awsExample,
  "--set",
  "metrics.enabled=true",
]);
errors.push(
  ...check("metrics on", metricsOn, true),
  ...check("aws example, metrics on", metricsOnAws, true),
  ...checkObjectStoreKeys("metrics on", metricsOn, true),
  ...checkSecretKey("metrics on", metricsOn, true),
  ...checkAppDatabase("metrics on", metricsOn, [
    "api",
    "metrics",
    ...APP_DATABASE_APPS.slice(1),
  ]),
  ...checkMetrics("default", render(["-f", ciDigests]), false, true),
  ...checkMetrics("metrics on", metricsOn, true, true),
  ...checkMetrics(
    "metrics on, no network policy",
    metricsOnNoPolicy,
    true,
    false,
  ),
  ...checkMetrics("aws example, metrics on", metricsOnAws, true, true),
  ...checkApiMetrics("default", render(["-f", ciDigests]), false, true),
  ...checkApiMetrics(
    "api metrics on",
    render(["-f", ciDigests, "--set", "api.metrics.enabled=true"]),
    true,
    true,
  ),
  ...checkApiMetrics(
    "api metrics on, no network policy",
    render([
      "-f",
      ciDigests,
      "--set",
      "api.metrics.enabled=true",
      "--set",
      "networkPolicy.enabled=false",
    ]),
    true,
    false,
  ),
);
errors.push(
  ...checkProxyEgress("default", render(["-f", ciDigests]), {
    restricted: true,
    denied: [5432, 9464],
  }),
  ...checkProxyEgress(
    "aws example",
    render(["-f", ciDigests, "-f", awsExample]),
    {
      restricted: true,
      denied: [5432, 9464],
    },
  ),
  ...checkProxyEgress(
    "proxy egress, ports and addresses of the operator's",
    render([
      "-f",
      ciDigests,
      "--set",
      "networkPolicy.slack.databasePort=6432",
      "--set",
      "api.metrics.port=9465",
      "--set",
      "metrics.port=9100",
      "--set",
      "networkPolicy.egressProxy.denyPorts={6379,1,65534}",
      "--set",
      "networkPolicy.egressProxy.exceptCidrs={10.20.0.0/16,fd00:20::/64}",
    ]),
    {
      restricted: true,
      denied: [6432, 9465, 9100, 6379, 1, 65534],
      except: ["10.20.0.0/16", "fd00:20::/64"],
    },
  ),
  ...checkProxyEgress(
    "proxy egress, restrict off",
    render([
      "-f",
      ciDigests,
      "--set",
      "networkPolicy.egressProxy.restrict=false",
    ]),
    { restricted: false, denied: [] },
  ),
  ...checkPrivateDenyHosts("default", render(["-f", ciDigests]), []),
  ...checkComponentHosts("component hosts, default", render(["-f", ciDigests])),
  ...checkComponentHosts(
    "component hosts, both metrics on",
    render([
      "-f",
      ciDigests,
      "--set",
      "api.metrics.enabled=true",
      "--set",
      "metrics.enabled=true",
    ]),
  ),
  ...checkPrivateDenyHosts(
    "private deny hosts, api metrics and the operator's",
    render([
      "-f",
      ciDigests,
      "--set",
      "api.metrics.enabled=true",
      "--set",
      "config.egress.privateDenyHosts=vip.internal\\,172.30.64.1",
    ]),
    ["vip.internal", "172.30.64.1"],
  ),
);
// DNS is how the proxy finds every upstream: it is not a port to deny, by
// any of the values the denied ports come from.
for (const value of [
  "networkPolicy.egressProxy.denyPorts={53}",
  "networkPolicy.slack.databasePort=53",
]) {
  const { ok, out } = helmTemplate(["-f", ciDigests, "--set", value]);
  if (ok || !out.includes("53 is DNS")) {
    errors.push(`proxy egress: ${value} is taken, and the DNS rule opens it`);
  }
}
const CURRENT_RUNTIME = {
  engine: "claude",
  sdkVersion: "0.3.280",
  cliVersion: "2.1.280",
  profileDigestScheme: 1,
};
const PREVIOUS_RUNTIME = {
  ...CURRENT_RUNTIME,
  sdkVersion: "0.3.270",
  cliVersion: "2.1.270",
};
const CODEX_RUNTIME = {
  engine: "codex",
  sdkVersion: "0.167.0",
  cliVersion: "0.167.0",
  profileDigestScheme: 1,
};
const PACKAGED_AT = "2026-11-12T00:00:00Z";
const CODEX_REPOSITORY = "ghcr.io/jeongjaesoon/werft-worker-codex";
const CODEX_DIGEST = `sha256:${"e".repeat(64)}`;
const PREVIOUS_DIGEST = `sha256:${"4".repeat(64)}`;
const workerImages = [
  "--set-json",
  `images.worker.runtime=${JSON.stringify(CURRENT_RUNTIME)}`,
  "--set-json",
  `images.workerPrevious.runtime=${JSON.stringify(PREVIOUS_RUNTIME)}`,
  "--set",
  `images.workerPrevious.digest=${PREVIOUS_DIGEST}`,
];
// helm's toJson sorts keys; the processes parse the value, so order is free.
const asRendered = (runtime: Record<string, unknown>) =>
  JSON.stringify(Object.fromEntries(Object.entries(runtime).sort()));
errors.push(
  ...checkWorkerImages("default", render(["-f", ciDigests]), {}),
  ...checkWorkerImages(
    "current runtime only",
    render([
      "-f",
      ciDigests,
      "--set-json",
      `images.worker.runtime=${JSON.stringify(CURRENT_RUNTIME)}`,
    ]),
    { runtime: asRendered(CURRENT_RUNTIME) },
  ),
  ...checkWorkerImages(
    "two images",
    render(["-f", ciDigests, ...workerImages]),
    {
      runtime: asRendered(CURRENT_RUNTIME),
      previousRuntime: asRendered(PREVIOUS_RUNTIME),
      previousImage: `ghcr.io/jeongjaesoon/werft-worker@${PREVIOUS_DIGEST}`,
    },
  ),
  ...checkUpgradeHook(
    "two images",
    render(["-f", ciDigests, ...workerImages]),
    true,
    [],
  ),
);

const WORKER_REPOSITORY = "ghcr.io/jeongjaesoon/werft-worker";
const CURRENT_DIGEST = `sha256:${"5".repeat(64)}`;
const workerList = [
  {
    repository: WORKER_REPOSITORY,
    digest: CURRENT_DIGEST,
    runtime: CURRENT_RUNTIME,
    releasedAt: "2026-11-10T00:00:00Z",
  },
  {
    repository: WORKER_REPOSITORY,
    digest: PREVIOUS_DIGEST,
    runtime: { ...PREVIOUS_RUNTIME, restorableSchemes: [1] },
    releasedAt: "2026-10-01T00:00:00Z",
  },
];
const sortedDeep = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sortedDeep)
    : value !== null && typeof value === "object"
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, v]) => [k, sortedDeep(v)]),
        )
      : value;
const renderedList = {
  list: JSON.stringify(
    sortedDeep(
      workerList.map((w) => ({
        image: `${w.repository}@${w.digest}`,
        runtime: w.runtime,
        released_at: w.releasedAt,
      })),
    ),
  ),
};
const listManifests = render(["-f", ciDigests, ...listInstead(workerList)]);
errors.push(
  ...checkWorkerImages("image list", listManifests, renderedList),
  ...checkUpgradeHook("image list", listManifests, true, []),
);
// A retracted image stays listed beside the two that launch, marked so; one
// not retracted renders no flag, as the readers default it.
const retractedEntry = {
  repository: WORKER_REPOSITORY,
  digest: `sha256:${"7".repeat(64)}`,
  runtime: PREVIOUS_RUNTIME,
  releasedAt: "2026-09-01T00:00:00Z",
};
errors.push(
  ...checkWorkerImages(
    "image list with a retracted image",
    render([
      "-f",
      ciDigests,
      ...listInstead([...workerList, { ...retractedEntry, retracted: true }]),
    ]),
    {
      list: JSON.stringify(
        sortedDeep([
          ...JSON.parse(renderedList.list),
          {
            image: `${retractedEntry.repository}@${retractedEntry.digest}`,
            released_at: retractedEntry.releasedAt,
            retracted: true,
            runtime: retractedEntry.runtime,
          },
        ]),
      ),
    },
  ),
  ...checkWorkerImages(
    "image list with retracted: false",
    render([
      "-f",
      ciDigests,
      ...listInstead(
        workerList.map((worker) => ({ ...worker, retracted: false })),
      ),
    ]),
    renderedList,
  ),
);

// What a publishing run makes: a package that renders with no values at all,
// holding every promise above. Only the main and tag runs package for real, so
// this is the pull request's one look at helm's side of it.
const packaged = (() => {
  const defaults = Bun.YAML.parse(
    readFileSync(join(chart, "values.yaml"), "utf8"),
  ) as {
    images: Record<"controlHost" | "egressProxy" | "worker", ImageDefault>;
  };
  const digests = Bun.YAML.parse(readFileSync(ciDigests, "utf8")) as {
    images: Record<"controlHost" | "egressProxy" | "worker", ImageDefault>;
  };
  const image = (key: "controlHost" | "egressProxy" | "worker") => ({
    repository: defaults.images[key].repository,
    digest: digests.images[key].digest,
  });
  const out = join(mkdtempSync(join(tmpdir(), "render-check-")), "chart");
  const { chart: tgz } = packageChart({
    chartDir: chart,
    outDir: out,
    version: "0.0.0-main-0123456789ab",
    appVersion: "main-0123456789ab",
    images: {
      controlHost: image("controlHost"),
      egressProxy: image("egressProxy"),
      worker: {
        ...image("worker"),
        runtime: CURRENT_RUNTIME,
        releasedAt: PACKAGED_AT,
      },
    },
  });
  return tgz;
})();
const packagedFile = (file: string) => {
  const result = spawnSync("tar", ["-xzOf", packaged, `werft/${file}`], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`the package has no ${file}: ${result.stderr}`);
  }
  return result.stdout;
};
/**
 * How many times the checks below run next-workers.jq; without jq, see
 * nextWorkersGate.
 */
const NEXT_WORKERS_RUNS = 8;
const hasJq = spawnSync("jq", ["--version"]).status === 0;
let nextWorkersRuns = 0;
const skipped: string[] = [];
/**
 * files/next-workers.jq of the package, run as the upgrade docs run it, on
 * the package's own files/release-images.json; the values file it writes.
 */
const nextWorkers = (
  phase: "control" | "final",
  deployed: unknown,
  known: Record<string, unknown> = {},
  release = packagedFile("files/release-images.json"),
): { ok: true; file: string } | { ok: false; out: string } => {
  nextWorkersRuns += 1;
  const tmp = mkdtempSync(join(tmpdir(), "render-check-next-"));
  const program = join(tmp, "next-workers.jq");
  writeFileSync(program, packagedFile("files/next-workers.jq"));
  writeFileSync(join(tmp, "deployed.json"), JSON.stringify(deployed));
  writeFileSync(join(tmp, "release.json"), release);
  const result = spawnSync(
    "jq",
    [
      "-n",
      "-f",
      program,
      "--arg",
      "phase",
      phase,
      "--slurpfile",
      "deployed",
      join(tmp, "deployed.json"),
      "--slurpfile",
      "release",
      join(tmp, "release.json"),
      "--argjson",
      "known",
      JSON.stringify(known),
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) return { ok: false, out: result.stderr };
  const file = join(tmp, `${phase}.json`);
  writeFileSync(file, result.stdout);
  return { ok: true, file };
};
type Entry = {
  repository: string;
  digest: string;
  runtime: Record<string, unknown>;
  releasedAt: string;
};
const asList = (entries: Entry[]) => ({
  list: JSON.stringify(
    sortedDeep(
      entries.map((e) => ({
        image: `${e.repository}@${e.digest}`,
        runtime: e.runtime,
        released_at: e.releasedAt,
      })),
    ),
  ),
});
const released = JSON.parse(
  packagedFile("files/release-images.json"),
) as Entry[];
const [claude] = released as [Entry];
const packagedManifests = render([], packaged);
errors.push(
  ...check("package", packagedManifests, true),
  // The Claude image alone, and nothing for images.worker to clear: api and
  // scheduler refuse to start beside an image of the Codex engine, which no
  // control host installs (tests/images.test.ts feeds this list to that check).
  ...checkWorkerImages("package", packagedManifests, asList(released)),
  ...(JSON.stringify(released.map((e) => e.runtime.engine)) === '["claude"]'
    ? []
    : [`package: release-images.json is not the Claude image alone`]),
  ...checkUpgradeHook("package", packagedManifests, true, []),
  // An installation's list naming a Codex image beside Claude's: refused at
  // render, as api and scheduler refuse it at start.
  ...(() => {
    const { ok, out } = helmTemplate(
      [
        "--set-json",
        `images.workers=${JSON.stringify([claude, { ...claude, digest: `sha256:${"9".repeat(64)}`, runtime: { ...claude.runtime, engine: "codex" }, releasedAt: "2026-09-01T00:00:00Z" }])}`,
      ],
      packaged,
    );
    return !ok &&
      /images\.workers lists Codex images, which no control host installs any more \(images\.workers\[1\]\)/.test(
        out,
      )
      ? []
      : ["package, a Codex image listed: the render did not refuse it"];
  })(),
  // An installation's own list replaces the package's as a whole.
  ...checkWorkerImages(
    "package, an installation's list",
    render(
      ["--set-json", `images.workers=${JSON.stringify(workerList)}`],
      packaged,
    ),
    renderedList,
  ),
  // A mirror of one image, as the aws example deploys it.
  ...checkWorkerImages(
    "package, aws example",
    render(["-f", awsExample], packaged),
    {
      image: `123456789012.dkr.ecr.ap-northeast-1.amazonaws.com/werft-worker@sha256:${"c".repeat(64)}`,
    },
  ),
  // The single-image install the docs give.
  ...checkWorkerImages(
    "package, the claude image alone",
    render(
      [
        "--set-json",
        "images.workers=[]",
        "--set",
        `images.worker.repository=${claude.repository}`,
        "--set",
        `images.worker.digest=${claude.digest}`,
        "--set-json",
        `images.worker.runtime=${JSON.stringify(claude.runtime)}`,
      ],
      packaged,
    ),
    {
      image: `${claude.repository}@${claude.digest}`,
      runtime: asRendered(claude.runtime),
    },
  ),
);
{
  // An installation that names one image and keeps the package's list.
  const both = helmTemplate(
    ["--set", `images.worker.digest=${CURRENT_DIGEST}`],
    packaged,
  );
  if (
    both.ok ||
    !/set images\.workers: \[\] to deploy images\.worker alone/.test(both.out)
  ) {
    errors.push(
      `package, images.worker beside the package's list: expected the render to fail, got ${both.ok ? "a render" : both.out.slice(0, 200)}`,
    );
  }
}

// The upgrade docs' procedures on the package, each values file from the
// package's own next-workers.jq: a single image kept through the control
// phase, and single image -> list -> next list.
if (
  nextWorkersGate(hasJq, process.env.CI, NEXT_WORKERS_RUNS, errors, skipped)
) {
  const deployedImage: Entry = {
    repository: WORKER_REPOSITORY,
    digest: `sha256:${"7".repeat(64)}`,
    runtime: PREVIOUS_RUNTIME,
    releasedAt: "2026-10-01T00:00:00Z",
  };
  const egressProxy = {
    repository: "ghcr.io/jeongjaesoon/werft-egress-proxy",
    digest: `sha256:${"8".repeat(64)}`,
  };
  const single = {
    images: {
      worker: {
        repository: WORKER_REPOSITORY,
        digest: deployedImage.digest,
        runtime: {},
        releasedAt: PACKAGED_AT,
      },
      workerPrevious: {
        repository: WORKER_REPOSITORY,
        digest: "",
        runtime: {},
      },
      workers: [],
      egressProxy,
    },
  };
  const singleWithPrevious = {
    images: {
      ...single.images,
      worker: { ...single.images.worker, runtime: CURRENT_RUNTIME },
      workerPrevious: {
        repository: WORKER_REPOSITORY,
        digest: PREVIOUS_DIGEST,
        runtime: PREVIOUS_RUNTIME,
      },
    },
  };
  for (const [label, deployed, want] of [
    [
      "a single image without runtime",
      single,
      { image: `${WORKER_REPOSITORY}@${deployedImage.digest}` },
    ],
    [
      "a single image and the one before",
      singleWithPrevious,
      {
        image: `${WORKER_REPOSITORY}@${deployedImage.digest}`,
        runtime: asRendered(CURRENT_RUNTIME),
        previousRuntime: asRendered(PREVIOUS_RUNTIME),
        previousImage: `${WORKER_REPOSITORY}@${PREVIOUS_DIGEST}`,
      },
    ],
  ] as const) {
    const control = nextWorkers("control", deployed);
    errors.push(
      ...(control.ok
        ? checkWorkerImages(
            `next-workers, control phase keeps ${label}`,
            render(["-f", control.file], packaged),
            want,
          )
        : [`next-workers, control phase of ${label}: ${control.out}`]),
    );
  }
  {
    // The docs apply the phase over the installation's own values file,
    // whose runtime Helm would merge with a {} of the phase.
    const installation = join(
      mkdtempSync(join(tmpdir(), "render-check-installation-")),
      "values.yaml",
    );
    writeFileSync(
      installation,
      JSON.stringify({
        images: {
          worker: {
            runtime: { ...CURRENT_RUNTIME, restorableSchemes: [1] },
          },
        },
      }),
    );
    const control = nextWorkers("control", single);
    const label =
      "next-workers, control phase of a single image without runtime over a values file that sets one";
    errors.push(
      ...(control.ok
        ? checkWorkerImages(
            label,
            render(["-f", installation, "-f", control.file], packaged),
            { image: `${WORKER_REPOSITORY}@${deployedImage.digest}` },
          )
        : [`${label}: ${control.out}`]),
    );
  }
  const first = nextWorkers("final", single, {
    [deployedImage.digest]: {
      runtime: deployedImage.runtime,
      releasedAt: deployedImage.releasedAt,
    },
  });
  const listed = [claude, deployedImage];
  const next: Entry = {
    ...claude,
    digest: `sha256:${"9".repeat(64)}`,
    releasedAt: "2026-11-20T00:00:00Z",
  };
  if (!first.ok) {
    errors.push(`next-workers, single image to list: ${first.out}`);
  } else {
    errors.push(
      ...checkWorkerImages(
        "next-workers, single image to list",
        render(["-f", first.file], packaged),
        asList(listed),
      ),
    );
    const deployedList = {
      images: {
        ...(
          JSON.parse(readFileSync(first.file, "utf8")) as {
            images: Record<string, unknown>;
          }
        ).images,
        egressProxy,
      },
    };
    const control = nextWorkers("control", deployedList);
    errors.push(
      ...(control.ok
        ? checkWorkerImages(
            "next-workers, control phase keeps the list",
            render(["-f", control.file], packaged),
            asList(listed),
          )
        : [`next-workers, control phase: ${control.out}`]),
    );
    const second = nextWorkers(
      "final",
      deployedList,
      {},
      JSON.stringify([next]),
    );
    errors.push(
      ...(second.ok
        ? checkWorkerImages(
            "next-workers, list to next list",
            render(["-f", second.file], packaged),
            asList([next, claude]),
          )
        : [`next-workers, list to next list: ${second.out}`]),
    );
    const older = nextWorkers(
      "final",
      deployedList,
      {},
      JSON.stringify([{ ...next, releasedAt: "2026-09-01T00:00:00Z" }]),
    );
    // A list an earlier package gave, a Codex image in it: the package's
    // program leaves that image out, so api and scheduler start.
    const withCodex = nextWorkers(
      "final",
      {
        images: {
          workers: [
            ...listed,
            {
              repository: CODEX_REPOSITORY,
              digest: CODEX_DIGEST,
              runtime: CODEX_RUNTIME,
              releasedAt: PACKAGED_AT,
            },
          ],
          egressProxy,
        },
      },
      {},
      JSON.stringify([next]),
    );
    errors.push(
      ...(withCodex.ok
        ? checkWorkerImages(
            "next-workers, a list with a Codex image to the next list",
            render(["-f", withCodex.file], packaged),
            asList([next, claude]),
          )
        : [`next-workers, a list with a Codex image: ${withCodex.out}`]),
    );
    if (
      older.ok ||
      !/is not newer than every deployed claude image/.test(older.out)
    ) {
      errors.push(
        `next-workers: a release older than the deployed image must be refused, got ${older.ok ? "a list" : older.out}`,
      );
    }
  }
  if (first.ok && nextWorkersRuns !== NEXT_WORKERS_RUNS) {
    errors.push(
      `next-workers: ${nextWorkersRuns} runs of next-workers.jq, not ${NEXT_WORKERS_RUNS}`,
    );
  }
}
for (const [label, args, message] of MUST_FAIL) {
  const { ok, out } = helmTemplate(args);
  if (ok || !message.test(out)) {
    errors.push(`${label}: expected the render to fail with ${message}`);
  }
}
// The refusal is of those names whole: a name that only holds one of them is
// the operator's own, and reaches the role it was set for.
// Each one on its own render, so a failure names the name; the ones with an
// extra in the middle (an X_ after any one underscore) are where a wildcard
// between the name's ends would refuse the operator's own.
const NEAR_ISOLATION_ENV = ISOLATION_ENV.flatMap(([name]) => [
  `X_${name}`,
  `${name}_X`,
  `X_${name}_X`,
  ...[...name.matchAll(/_/g)].map(
    ({ index }) => `${name.slice(0, index + 1)}X_${name.slice(index + 1)}`,
  ),
]);
for (const place of ISOLATION_ENV_PLACES) {
  for (const other of NEAR_ISOLATION_ENV) {
    const { ok, out } = helmTemplate([
      "-f",
      ciDigests,
      "--set",
      `${place}.${other}=x`,
    ]);
    if (!ok || !out.includes(`- name: "${other}"\n`)) {
      errors.push(
        `${other} through ${place}: expected the render to carry it, got ${ok ? "a render without it" : out}`,
      );
    }
  }
}

// The worker idle time reaches migrate, to be named as ignored, as the
// scheduler read it: its extraEnv, then config.limits, then
// worker.idleTimeoutSeconds. The chart does not judge the value, and
// migrate names nothing for an empty one. The scheduler gets
// worker.idleTimeoutSeconds no more; its own extraEnv line is the operator's.
for (const [label, args, carriedWant, schedulerWant] of [
  ["unset", [], undefined, undefined],
  [
    "the worker value",
    ["--set", "worker.idleTimeoutSeconds=600"],
    "600",
    undefined,
  ],
  [
    "a value it refuses",
    ["--set-string", "worker.idleTimeoutSeconds=soon"],
    "soon",
    undefined,
  ],
  [
    "scheduler sources",
    [
      "--set",
      "worker.idleTimeoutSeconds=600",
      "--set-json",
      'scheduler.extraEnv={"WORKER_IDLE_TIMEOUT_SEC":300}',
      "--set-json",
      'api.extraEnv={"WORKER_IDLE_TIMEOUT_SEC":900}',
    ],
    "300",
    "300",
  ],
  [
    "an explicit empty value",
    ["--set-json", 'scheduler.extraEnv={"WORKER_IDLE_TIMEOUT_SEC":""}'],
    "",
    "",
  ],
] as const) {
  const manifests = render(["-f", ciDigests, ...args]);
  const envOf = (component: string) => {
    const m = manifests.find(
      (x) => componentOf(x) === component && podSpecOf(x) !== undefined,
    );
    const env: { name: string; value?: string }[] =
      m === undefined ? [] : podSpecOf(m).containers[0].env;
    return env.filter((e) => e.name === "WORKER_IDLE_TIMEOUT_SEC");
  };
  const carried = envOf("migrate").map((e) => e.value);
  if (
    carried.length !== (carriedWant === undefined ? 0 : 1) ||
    carried[0] !== carriedWant
  ) {
    errors.push(
      `carried worker idle time (${label}): migrate gets ${JSON.stringify(carried)}, not ${carriedWant}`,
    );
  }
  // Kubernetes takes the last of two same-named entries, as the old
  // scheduler did.
  const scheduler = envOf("scheduler").at(-1)?.value;
  if (scheduler !== schedulerWant) {
    errors.push(
      `carried worker idle time (${label}): scheduler gets ${scheduler}, not ${schedulerWant}`,
    );
  }
}

// A turn's tool calls are not counted: a values file that still sets the old
// count renders, and the scheduler gets nothing of it.
for (const args of [[], ["--set-string", "worker.maxTurnToolCalls=0"]]) {
  const scheduler = render(["-f", ciDigests, ...args]).find(
    (m) => m.kind === "Deployment" && componentOf(m) === "scheduler",
  );
  if (
    scheduler === undefined ||
    podSpecOf(scheduler).containers[0].env.some(
      (e: { name: string }) => e.name === "WORKER_MAX_TURN_TOOL_CALLS",
    )
  ) {
    errors.push(
      `scheduler with ${JSON.stringify(args)}: no WORKER_MAX_TURN_TOOL_CALLS expected`,
    );
  }
}

// The chart takes a runtime value exactly when the readers do: one it lets
// through and they refuse stops api, slack and the scheduler at startup. The
// engine name is the one rule the chart keeps beyond them (see MUST_FAIL), so
// these values all name the supported engine.
const RUNTIME_EDGES = [
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c"}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","profileDigestScheme":3}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","profileDigestScheme":1e21}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","profiles":{}}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","profileDigestScheme":"1"}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","profileDigestScheme":0}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","profileDigestScheme":1.5}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","profileDigestScheme":2,"restorableSchemes":[1,2]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableSchemes":[1]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","profileDigestScheme":2,"restorableSchemes":[1]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableSchemes":[]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableSchemes":[0,1]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableSchemes":[1.5,1]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableSchemes":["1"]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableSchemes":1}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableRuntimes":[{"sdkVersion":"s0","cliVersion":"c0"}]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableRuntimes":[]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableRuntimes":[{"sdkVersion":"s","cliVersion":"c"}]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableRuntimes":[{"sdkVersion":"s0"}]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableRuntimes":[{"sdkVersion":"s0","cliVersion":""}]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableRuntimes":[{"sdkVersion":"s0","cliVersion":"c0","engine":"claude"}]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableRuntimes":[{"sdkVersion":1,"cliVersion":"c0"}]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableRuntimes":["s0"]}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","restorableRuntimes":{}}',
  '{"engine":"","sdkVersion":"s","cliVersion":"c"}',
  '{"engine":"claude","sdkVersion":"s"}',
  '{"engine":"claude","sdkVersion":"s","cliVersion":"c","typo":1}',
];
for (const runtime of RUNTIME_EDGES) {
  let readers = true;
  try {
    parseImageRuntime(runtime);
  } catch {
    readers = false;
  }
  const chart = helmTemplate([
    "-f",
    ciDigests,
    "--set-json",
    `images.worker.runtime=${runtime}`,
  ]).ok;
  if (chart !== readers) {
    errors.push(
      `images.worker.runtime=${runtime}: the chart ${chart ? "takes" : "refuses"} it, the readers ${readers ? "take" : "refuse"} it`,
    );
  }
}

// What an earlier chart's default codexSandbox block leaves in an
// installation's values (provider: disabled, or off) still renders, and
// absent too, with nothing of the Codex sandbox in them or in the NOTES.
function checkCodexSandboxLeftovers(): string[] {
  const found: string[] = [];
  const earlierDefault = {
    enabled: true,
    provider: "disabled",
    installer: {
      kubeletDir: "/var/lib/kubelet",
      image: { repository: "", digest: "" },
      resources: {
        requests: { cpu: "10m", memory: "32Mi" },
        limits: { memory: "96Mi" },
      },
      nodeSelector: {},
      tolerations: [],
    },
  };
  for (const [label, args] of [
    ["absent", []],
    ["provider disabled", ["--set", "codexSandbox.provider=disabled"]],
    ["enabled false", ["--set", "codexSandbox.enabled=false"]],
    [
      "the earlier default block",
      ["--set-json", `codexSandbox=${JSON.stringify(earlierDefault)}`],
    ],
  ] as const) {
    const { ok, out } = helmTemplate(["-f", ciDigests, ...args]);
    if (!ok) {
      found.push(
        `codexSandbox ${label}: the render failed: ${out.slice(0, 300)}`,
      );
    } else if (/codex/i.test(out)) {
      found.push(`codexSandbox ${label}: the render mentions Codex`);
    } else if (/codex/i.test(notesOf([...args]))) {
      found.push(`codexSandbox ${label}: the NOTES mention Codex`);
    }
  }
  return found;
}
errors.push(...checkCodexSandboxLeftovers());

// The worker pre-pull: off unless asked; on, every image a session can
// launch on, each in a container that runs `true` held down like the rest,
// on the nodes the workers land on.
function checkWorkerPrePull(): string[] {
  const found: string[] = [];
  const fail = (message: string) => found.push(`worker pre-pull: ${message}`);
  const prePullOf = (args: string[]) =>
    render(["-f", ciDigests, ...args]).find(
      (m) =>
        m.kind === "DaemonSet" && m.metadata.name.endsWith("-worker-prepull"),
    )?.spec.template.spec;
  const on = ["--set", "worker.prePull.enabled=true"];
  if (prePullOf([]) !== undefined) fail("renders by default");
  // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
  const pulled = (pod: any): string[] =>
    (pod?.initContainers ?? []).map((c: { image: string }) => c.image);
  const workerImage = (digit: string, repository = "werft-worker") =>
    `ghcr.io/jeongjaesoon/${repository}@sha256:${digit.repeat(64)}`;

  const single = prePullOf(on);
  if (JSON.stringify(pulled(single)) !== JSON.stringify([workerImage("3")])) {
    fail(`images.worker alone pulls ${JSON.stringify(pulled(single))}`);
  }
  // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
  const hardened = (c: any) => {
    const sc = c?.securityContext ?? {};
    return (
      sc.runAsNonRoot === true &&
      sc.allowPrivilegeEscalation === false &&
      sc.readOnlyRootFilesystem === true &&
      JSON.stringify(sc.capabilities) === '{"drop":["ALL"]}' &&
      sc.seccompProfile?.type === "RuntimeDefault" &&
      DIGEST_REF.test(c?.image ?? "") &&
      Boolean(c?.resources?.requests?.memory && c?.resources?.limits?.memory) &&
      (c?.volumeMounts ?? []).length === 0
    );
  };
  if (
    single === undefined ||
    single.automountServiceAccountToken !== false ||
    single.hostNetwork === true ||
    single.hostPID === true ||
    (single.volumes ?? []).length !== 0 ||
    single.securityContext?.runAsNonRoot !== true ||
    single.securityContext?.seccompProfile?.type !== "RuntimeDefault" ||
    single.containers.length !== 1 ||
    ![...single.initContainers, ...single.containers].every(hardened) ||
    !single.initContainers.every(
      (c: { command: string[] }) => JSON.stringify(c.command) === '["true"]',
    ) ||
    // It must stay up, or the node's Pod restarts and never turns Ready.
    !single.containers[0].command.join(" ").includes("sleep 3600")
  ) {
    fail(`not held down: ${JSON.stringify(single)}`);
  }

  const withPrevious = pulled(
    prePullOf([
      ...on,
      "--set",
      `images.workerPrevious.digest=sha256:${"4".repeat(64)}`,
      "--set-json",
      `images.workerPrevious.runtime=${JSON.stringify(LISTED_RUNTIME)}`,
      "--set-json",
      `images.worker.runtime=${JSON.stringify(LISTED_RUNTIME)}`,
    ]),
  );
  if (
    JSON.stringify(withPrevious) !==
    JSON.stringify([workerImage("3"), workerImage("4")])
  ) {
    fail(`images.workerPrevious is not pulled too: ${withPrevious}`);
  }

  const listed = pulled(
    prePullOf([
      ...on,
      "--set",
      "images.registry=registry.local",
      ...listInstead([
        listedWorker({
          digest: `sha256:${"9".repeat(64)}`,
          releasedAt: "2026-11-11T00:00:00Z",
          retracted: true,
        }),
        listedWorker(),
        listedWorker({
          repository: "reg/older",
          digest: `sha256:${"e".repeat(64)}`,
          releasedAt: "2026-11-01T00:00:00Z",
        }),
      ]),
    ]),
  );
  const expected = [
    `registry.local/reg/worker@sha256:${"5".repeat(64)}`,
    `registry.local/reg/older@sha256:${"e".repeat(64)}`,
  ];
  if (JSON.stringify(listed) !== JSON.stringify(expected)) {
    fail(
      `a list pulls ${JSON.stringify(listed)}, not its unretracted images ${JSON.stringify(expected)}`,
    );
  }
  const placed = prePullOf([
    ...on,
    "--set",
    "worker.nodeSelector.pool=agents",
    "--set",
    "worker.tolerations[0].key=agents",
    "--set",
    "worker.tolerations[0].operator=Exists",
  ]);
  if (
    JSON.stringify(placed?.nodeSelector) !== '{"pool":"agents"}' ||
    JSON.stringify(placed?.tolerations) !==
      '[{"key":"agents","operator":"Exists"}]'
  ) {
    fail("does not follow worker.nodeSelector and tolerations");
  }
  if (
    prePullOf([
      ...on,
      "--set",
      "worker.nodeSelector.pool=agents",
      "--set",
      "worker.prePull.nodeSelector.pool=pull",
    ])?.nodeSelector?.pool !== "pull"
  ) {
    fail("worker.prePull.nodeSelector does not win");
  }
  return found;
}
errors.push(...checkWorkerPrePull());

const ISOLATION_CHECK = "ap-werft-isolation-check";

/**
 * worker.runtimeClassName reaches the scheduler, which names it on the
 * worker Pods it makes, the api, which tells which levels the installation
 * has, the isolation check's Pod, which stands in for one, and the
 * conversation runtime's Pod; no other Pod the chart renders runs under it.
 * worker.vm.runtimeClassName is the same for the highest level, with a hook
 * that runs a second isolation check, and never reaches the conversation
 * runtime.
 * Unset, the render is what it was before the values existed.
 */
function checkWorkerRuntimeClass(): string[] {
  const found: string[] = [];
  let runtimeClassTextsRendered = 0;
  const fail = (message: string) =>
    found.push(`worker runtime class: ${message}`);
  runtimeClassNameCasesMissing().forEach(fail);
  const NAME = "EXECUTION_K8S_WORKER_RUNTIME_CLASS";
  // Every optional workload on, so a Pod the value must not reach renders.
  const every = [
    "-f",
    ciDigests,
    ...[
      "worker.prePull.enabled=true",
      "slack.enabled=true",
      "metrics.enabled=true",
      "conversationRuntime.enabled=true",
      "checkpointGc.enabled=true",
      "sessionArchive.enabled=true",
    ].flatMap((value) => ["--set", value]),
  ];
  const text = (args: string[]) => {
    const { ok, out } = helmTemplate(args);
    if (!ok) throw new Error(`helm template ${args.join(" ")} failed:\n${out}`);
    return out;
  };
  const off = text(every);
  if (
    text([
      ...every,
      "--set",
      "worker.runtimeClassName=",
      "--set",
      "worker.vm.runtimeClassName=",
    ]) !== off
  ) {
    fail("an empty value renders other than leaving it unset");
  }
  if (off.includes("runtimeClassName") || off.includes("RUNTIME_CLASS")) {
    fail("unset, the render still names a runtime class");
  }
  const on = text([...every, "--set", "worker.runtimeClassName=gvisor"]);
  const manifestsOf = (rendered: string) =>
    (Bun.YAML.parse(rendered) as (Manifest | null)[]).filter(
      (doc): doc is Manifest => doc !== null,
    );
  // The workloads that name a class on their Pod, and the containers that
  // carry the env entry `name`.
  const carriersOf = (manifests: Manifest[], name: string) =>
    manifests
      .flatMap((m) =>
        [podSpecOf(m) ?? m.spec?.template?.spec]
          .filter((spec) => spec !== undefined)
          .flatMap((spec) => [
            ...("runtimeClassName" in spec
              ? [`${m.kind}/${m.metadata.name}`]
              : []),
            ...[...(spec.initContainers ?? []), ...(spec.containers ?? [])]
              .filter((c: Container) => c.env?.some((e) => e.name === name))
              .map(
                (c: { name: string }) =>
                  `${m.kind}/${m.metadata.name}/${c.name}`,
              ),
          ]),
      )
      .sort();
  const manifests = manifestsOf(on);
  const carriers = carriersOf(manifests, NAME);
  // The api holds the name too: it tells which levels the installation has.
  const CONVERSATION_RUNTIME = "Deployment/ap-werft-conversation-runtime";
  const expected = [
    "Deployment/ap-werft-api/api",
    CONVERSATION_RUNTIME,
    "Deployment/ap-werft-scheduler/scheduler",
    `Job/${ISOLATION_CHECK}`,
  ];
  if (JSON.stringify(carriers) !== JSON.stringify(expected)) {
    fail(
      `set, it reaches ${JSON.stringify(carriers)}, not the api, the conversation runtime, the scheduler and the isolation check alone`,
    );
  }
  for (const deployment of ["ap-werft-api", "ap-werft-scheduler"]) {
    const holder = manifests.find(
      (m) => m.kind === "Deployment" && m.metadata.name === deployment,
    );
    const value = (
      holder ? (podSpecOf(holder).containers[0].env as EnvVar[]) : []
    ).find((e) => e.name === NAME)?.value;
    if (value !== "gvisor") fail(`${deployment} is told ${value}, not gvisor`);
  }
  // The env entry on the api and on the scheduler and the one field on the
  // isolation check and on the conversation runtime are the whole difference:
  // exactly two fields, so a third Pod taking the name cannot hide in the
  // removal.
  const entry = `\n            - name: ${NAME}\n              value: "gvisor"`;
  const field = `\n      runtimeClassName: "gvisor"`;
  if (
    !on.includes(entry) ||
    on.split(field).length !== 3 ||
    on.replaceAll(entry, "").replaceAll(field, "") !== off
  ) {
    fail(
      "set, the render differs by more than the api's and the scheduler's one entry and the one field of the isolation check and of the conversation runtime",
    );
  }
  // The highest level's class: the same two entries, and the argument of the
  // hook that runs the second isolation check; nothing else names it.
  const VM = "EXECUTION_K8S_WORKER_VM_RUNTIME_CLASS";
  const both = text([
    ...every,
    "--set",
    "worker.runtimeClassName=gvisor",
    "--set",
    "worker.vm.runtimeClassName=werft-vm-standin",
  ]);
  const vmManifests = manifestsOf(both);
  const vmCarriers = carriersOf(vmManifests, VM);
  if (
    JSON.stringify(vmCarriers) !==
    JSON.stringify([
      "Deployment/ap-werft-api/api",
      CONVERSATION_RUNTIME,
      "Deployment/ap-werft-scheduler/scheduler",
      `Job/${ISOLATION_CHECK}`,
    ])
  ) {
    fail(
      `the highest class reaches ${JSON.stringify(vmCarriers)}, not the api, the conversation runtime and the isolation check (both under the standard class) and the scheduler alone`,
    );
  }
  // The api offers the levels the scheduler's workers run under: the same
  // two names, and no backend of its own (absent, it reads the names alone).
  const envOf = (deployment: string) => {
    const holder = vmManifests.find(
      (m) => m.kind === "Deployment" && m.metadata.name === deployment,
    );
    return Object.fromEntries(
      (holder ? (podSpecOf(holder).containers[0].env as EnvVar[]) : []).map(
        (e) => [e.name, e.value],
      ),
    );
  };
  const [apiEnv, schedulerEnv] = ["ap-werft-api", "ap-werft-scheduler"].map(
    envOf,
  );
  for (const name of [NAME, VM]) {
    if (apiEnv[name] === undefined || apiEnv[name] !== schedulerEnv[name]) {
      fail(
        `the api is told ${name}=${apiEnv[name]}, the scheduler ${schedulerEnv[name]}`,
      );
    }
  }
  if ("EXECUTION_BACKEND" in apiEnv) {
    fail(
      `the api is told EXECUTION_BACKEND=${apiEnv.EXECUTION_BACKEND}, where the chart names it no backend`,
    );
  }
  // The hook that copies the standard check under the highest class: after it,
  // told the class and the workers' namespace, its log in helm's output either
  // way, and its Role there no wider than that takes and gone once it succeeds.
  const vmHookDiffers = (rendered: Manifest[], namespace: string) => {
    const mine = rendered.filter((m) => componentOf(m) === ISOLATION_CHECK_VM);
    const job = mine.find((m) => m.kind === "Job");
    const role = mine.find((m) => m.kind === "Role");
    const hook = job?.metadata.annotations ?? {};
    const got = {
      deleted: mine.map((m) => [
        m.kind,
        m.metadata.annotations?.["helm.sh/hook-delete-policy"],
      ]),
      weight: hook["helm.sh/hook-weight"],
      logs: hook["helm.sh/hook-output-log-policy"],
      args: job && podSpecOf(job).containers[0].args.slice(3),
      namespace: role?.metadata.namespace,
      rules: role?.rules,
    };
    const want = {
      deleted: [
        ["ServiceAccount", "before-hook-creation,hook-succeeded"],
        ["Role", "before-hook-creation,hook-succeeded"],
        ["RoleBinding", "before-hook-creation,hook-succeeded"],
        ["Job", "before-hook-creation"],
      ],
      weight: "11",
      logs: "hook-succeeded,hook-failed",
      args: [
        "--namespace",
        namespace,
        "--job",
        ISOLATION_CHECK,
        "--runtime-class",
        "werft-vm-standin",
      ],
      namespace,
      rules: [
        { apiGroups: ["batch"], resources: ["jobs"], verbs: ["create"] },
        {
          apiGroups: ["batch"],
          resources: ["jobs"],
          resourceNames: [ISOLATION_CHECK, `${ISOLATION_CHECK}-vm`],
          verbs: ["get"],
        },
        {
          apiGroups: ["batch"],
          resources: ["jobs"],
          resourceNames: [`${ISOLATION_CHECK}-vm`],
          verbs: ["delete"],
        },
        { apiGroups: [""], resources: ["pods", "events"], verbs: ["list"] },
        { apiGroups: [""], resources: ["pods/log"], verbs: ["get"] },
      ],
    };
    if (!Bun.deepEquals(got, want)) {
      fail(
        `the hook of the highest class's check, with workers in ${namespace}, is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`,
      );
    }
  };
  // The release namespace of a render without one.
  vmHookDiffers(vmManifests, "default");
  found.push(
    ...check("worker runtime class and the highest class", vmManifests, true),
  );
  const vmOnly = text([
    ...every,
    "--set",
    "worker.vm.runtimeClassName=werft-vm-standin",
  ]);
  const standardCheck = manifestsOf(vmOnly).find(
    (m) => m.metadata.name === ISOLATION_CHECK,
  );
  if (
    vmOnly.includes(NAME) ||
    !standardCheck ||
    podSpecOf(standardCheck).runtimeClassName !== undefined
  ) {
    fail("the highest class alone changes what the standard level runs under");
  }
  const separateManifests = manifestsOf(
    text([
      ...every,
      "--set",
      "worker.namespace.name=werft-workers",
      "--set",
      "worker.vm.runtimeClassName=werft-vm-standin",
    ]),
  );
  vmHookDiffers(separateManifests, "werft-workers");
  found.push(
    ...check(
      "worker runtime class and the highest class, worker namespace of its own",
      separateManifests,
      true,
      false,
      true,
    ),
  );
  // The scheduler trims both names and reads a blank one as unset; the chart
  // reads them the same way, so a value of spaces renders as no value, and
  // one with spaces around it as the name alone.
  const asText = (name: string, value: string) => [
    "--set-string",
    `${name}=${value}`,
  ];
  if (
    text([
      ...every,
      ...asText("worker.runtimeClassName", "  "),
      ...asText("worker.vm.runtimeClassName", " \t "),
    ]) !== off
  ) {
    fail("a value of spaces renders other than leaving it unset");
  }
  if (
    text([...every, ...asText("worker.runtimeClassName", " gvisor ")]) !== on
  ) {
    fail("a name with spaces around it renders other than the name alone");
  }
  // The conversation runtime runs no tool for an agent's commands, so it takes
  // the standard level's name and never the highest level's, whatever
  // worker.vm.runtimeClassName says.
  const conversationRuntimeSpec = (extra: string[]) => {
    const pod = manifestsOf(text([...every, ...extra])).find(
      (m) => `${m.kind}/${m.metadata.name}` === CONVERSATION_RUNTIME,
    );
    return pod ? podSpecOf(pod) : undefined;
  };
  for (const [standard, vm, want] of [
    ["", "", undefined],
    ["gvisor", "", "gvisor"],
    ["", "werft-vm-standin", undefined],
    ["gvisor", "werft-vm-standin", "gvisor"],
    ["werft-standard-standin", "", "werft-standard-standin"],
    ["werft-standard-standin", "werft-vm-standin", "werft-standard-standin"],
  ] as const) {
    const got = conversationRuntimeSpec([
      ...asText("worker.runtimeClassName", standard),
      ...asText("worker.vm.runtimeClassName", vm),
    ])?.runtimeClassName;
    if (got !== want) {
      fail(
        `the conversation runtime runs under ${got}, not ${want}, with the standard class ${JSON.stringify(standard)} and the highest ${JSON.stringify(vm)}`,
      );
    }
  }
  // Placed as a worker is: the same nodes, and the class beside them.
  const placedRuntime = conversationRuntimeSpec([
    "--set",
    "worker.nodeSelector.pool=workers",
    "--set",
    "worker.tolerations[0].key=workers",
    "--set",
    "worker.tolerations[0].operator=Exists",
    "--set",
    "worker.runtimeClassName=gvisor",
  ]);
  if (
    JSON.stringify([
      placedRuntime?.nodeSelector,
      placedRuntime?.tolerations,
      placedRuntime?.runtimeClassName,
    ]) !==
    '[{"pool":"workers"},[{"key":"workers","operator":"Exists"}],"gvisor"]'
  ) {
    fail(
      `the conversation runtime is not placed as a worker: ${JSON.stringify([placedRuntime?.nodeSelector, placedRuntime?.tolerations, placedRuntime?.runtimeClassName])}`,
    );
  }
  // One name for both levels leaves the highest no fence of its own. Go's trim
  // drops U+0085, so the last pair is one name too.
  for (const [standard, vm] of [
    ["gvisor", "gvisor"],
    [" gvisor", "gvisor "],
    ["gvisor", "\u0085gvisor"],
  ]) {
    const same = helmTemplate([
      ...every,
      ...asText("worker.runtimeClassName", standard),
      ...asText("worker.vm.runtimeClassName", vm),
    ]);
    if (
      same.ok ||
      !same.out.includes(
        "worker.vm.runtimeClassName must differ from worker.runtimeClassName",
      )
    ) {
      fail(
        `both levels under one name (${visible(standard)}, ${visible(vm)}) is not refused`,
      );
    }
    if (!same.out.includes("leave worker.vm.runtimeClassName empty")) {
      fail("refusing one name for both levels, the chart does not say the fix");
    }
  }
  // null is how a user drops a value in Helm; a vm block of null drops both.
  for (const dropped of [
    "worker.runtimeClassName=null",
    "worker.vm.runtimeClassName=null",
    "worker.vm=null",
  ]) {
    const rendered = helmTemplate([...every, "--set", dropped]);
    if (!rendered.ok || rendered.out !== off) {
      fail(`${dropped} renders other than leaving it unset`);
    }
  }
  // A number is a name too, read as the scheduler reads its env text.
  for (const key of ["worker.runtimeClassName", "worker.vm.runtimeClassName"]) {
    const number = helmTemplate([...every, "--set", `${key}=5`]);
    if (!number.ok || number.out !== text([...every, ...asText(key, "5")])) {
      fail(`${key} as the number 5 renders other than the name "5"`);
    }
  }
  // Go's trim keeps U+FEFF and JavaScript's drops it, so the chart lets only
  // a Kubernetes object name through: otherwise "\uFEFFgvisor" would be a
  // second name to the chart and gvisor again to the scheduler.
  const standardKey = "worker.runtimeClassName";
  const vmKey = "worker.vm.runtimeClassName";
  for (const [standard, vm, bad] of [
    ["gvisor", "\uFEFFgvisor", vmKey],
    ["\uFEFF", "", standardKey],
    ["Gvisor", "", standardKey],
    ["gvisor", "Gvisor", vmKey],
    ["a".repeat(254), "", standardKey],
  ]) {
    const refused = helmTemplate([
      ...every,
      ...asText("worker.runtimeClassName", standard),
      ...(vm === "" ? [] : asText("worker.vm.runtimeClassName", vm)),
    ]);
    if (
      refused.ok ||
      !refused.out.includes(`${bad} "`) ||
      !refused.out.includes("is not a Kubernetes object name") ||
      !refused.out.includes("or leave it empty")
    ) {
      fail(
        `${JSON.stringify([standard, vm])} is not refused as no Kubernetes object name in ${bad}`,
      );
    }
  }
  if (!helmTemplate([...every, ...asText(standardKey, "a".repeat(253))]).ok) {
    fail("a name of 253 characters, the most Kubernetes allows, is refused");
  }
  // A text where the block goes is refused with where the name goes.
  const vmText = helmTemplate([...every, "--set", "worker.vm=gvisor"]);
  if (
    vmText.ok ||
    !vmText.out.includes(
      'worker.vm is a map, not "gvisor": name the highest level\'s RuntimeClass as worker.vm.runtimeClassName',
    )
  ) {
    fail("worker.vm as a text is not refused with the fix");
  }
  // The scheduler's config test reads the same list: each text renders as
  // the name the scheduler reads from it, or is refused as the scheduler
  // refuses it, in either slot.
  const valuesDir = mkdtempSync(join(tmpdir(), "runtime-class-"));
  // The values file holds each text escaped, so no character YAML reads
  // otherwise.
  for (const [at, nameCase] of RUNTIME_CLASS_NAME_CASES.entries()) {
    for (const vmSlot of [false, true]) {
      const key = vmSlot ? vmKey : standardKey;
      const where = `${key} ${visible(nameCase.value)}`;
      // Beside a standard name, as a highest level is, unless that would be
      // one name for both.
      const beside = nameCase.chart === "gvisor" ? '""' : '"gvisor"';
      const file = join(valuesDir, `${at}${vmSlot ? "-vm" : ""}.yaml`);
      writeFileSync(
        file,
        vmSlot
          ? `worker:\n  runtimeClassName: ${beside}\n  vm:\n    runtimeClassName: ${visible(nameCase.value)}\n`
          : `worker:\n  runtimeClassName: ${visible(nameCase.value)}\n`,
      );
      const rendered = helmTemplate(["-f", ciDigests, "-f", file]);
      runtimeClassTextsRendered += 1;
      if (nameCase.chart === REFUSED) {
        if (
          rendered.ok ||
          !rendered.out.includes(`${key} "`) ||
          !rendered.out.includes("is not a Kubernetes object name")
        ) {
          fail(`${where} is not refused as no Kubernetes object name`);
        }
        continue;
      }
      if (!rendered.ok) {
        fail(`${where} is refused: ${rendered.out.slice(0, 300)}`);
        continue;
      }
      const renderedManifests = manifestsOf(rendered.out);
      const variable = vmSlot ? VM : NAME;
      // The highest level's check takes its class from its hook's argument.
      const check = renderedManifests.find(
        (m) =>
          m.kind === "Job" &&
          (vmSlot
            ? componentOf(m) === ISOLATION_CHECK_VM
            : m.metadata.name === ISOLATION_CHECK),
      );
      const pod = check && podSpecOf(check);
      const named = [
        ...["ap-werft-api", "ap-werft-scheduler"].map((deployment) => {
          const holder = renderedManifests.find(
            (m) => m.kind === "Deployment" && m.metadata.name === deployment,
          );
          return (
            (holder
              ? (podSpecOf(holder).containers[0].env as EnvVar[])
              : []
            ).find((e) => e.name === variable)?.value ?? null
          );
        }),
        (vmSlot ? pod?.containers[0].args.at(-1) : pod?.runtimeClassName) ??
          null,
      ];
      const want = [nameCase.chart, nameCase.chart, nameCase.chart];
      if (JSON.stringify(named) !== JSON.stringify(want)) {
        fail(
          `${where} renders as ${JSON.stringify(named)} (api, scheduler, isolation check), not the scheduler's ${JSON.stringify(nameCase.chart)}`,
        );
      }
    }
  }
  const wanted = RUNTIME_CLASS_NAME_CASES.length * 2;
  if (runtimeClassTextsRendered !== wanted) {
    fail(
      `${runtimeClassTextsRendered} RuntimeClass texts rendered, not ${wanted} (each text in both slots)`,
    );
  }
  return found;
}
errors.push(...checkWorkerRuntimeClass());

/**
 * worker.userNamespace reaches the scheduler, which sets hostUsers: false on
 * the worker Pods it makes, and the isolation check's Pod, which stands in
 * for one; no other Pod the chart renders names hostUsers. Off, the render
 * is what it was before the value existed.
 */
function checkWorkerUserNamespace(): string[] {
  const found: string[] = [];
  const fail = (message: string) =>
    found.push(`worker user namespace: ${message}`);
  const NAME = "EXECUTION_K8S_WORKER_USER_NAMESPACE";
  const every = [
    "-f",
    ciDigests,
    ...[
      "worker.prePull.enabled=true",
      "slack.enabled=true",
      "metrics.enabled=true",
      "conversationRuntime.enabled=true",
      "checkpointGc.enabled=true",
      "sessionArchive.enabled=true",
    ].flatMap((value) => ["--set", value]),
  ];
  const text = (args: string[]) => {
    const { ok, out } = helmTemplate(args);
    if (!ok) throw new Error(`helm template ${args.join(" ")} failed:\n${out}`);
    return out;
  };
  const off = text(every);
  if (text([...every, "--set", "worker.userNamespace=false"]) !== off) {
    fail("false renders other than leaving it unset");
  }
  if (off.includes("hostUsers") || off.includes(NAME)) {
    fail("off, the render still names hostUsers");
  }
  // A template `if` reads the text "false" as on; only a boolean is taken.
  // With the isolation check off, the scheduler's read is the only one left.
  const asTexts: [string, string[]][] = [
    ["false", []],
    ["no", []],
    ["true", []],
    ["false", ["--set", "isolationCheck.enabled=false"]],
  ];
  for (const [asText, alone] of asTexts) {
    const { ok, out } = helmTemplate([
      ...every,
      ...alone,
      "--set-string",
      `worker.userNamespace=${asText}`,
    ]);
    if (ok || !out.includes("worker.userNamespace must be true or false")) {
      fail(
        `the text ${asText}${alone.length > 0 ? " with the isolation check off" : ""} ${ok ? "renders" : "fails for another reason"}`,
      );
    }
  }
  const on = text([...every, "--set", "worker.userNamespace=true"]);
  const manifests = (Bun.YAML.parse(on) as (Manifest | null)[]).filter(
    (doc): doc is Manifest => doc !== null,
  );
  const carriers = manifests.flatMap((m) =>
    [podSpecOf(m) ?? m.spec?.template?.spec]
      .filter((spec) => spec !== undefined)
      .flatMap((spec) => [
        ...("hostUsers" in spec ? [`${m.kind}/${m.metadata.name}`] : []),
        ...[...(spec.initContainers ?? []), ...(spec.containers ?? [])]
          .filter((c: Container) => c.env?.some((e) => e.name === NAME))
          .map(
            (c: { name: string }) => `${m.kind}/${m.metadata.name}/${c.name}`,
          ),
      ]),
  );
  if (
    JSON.stringify(carriers.sort()) !==
    `["Deployment/ap-werft-scheduler/scheduler","Job/${ISOLATION_CHECK}"]`
  ) {
    fail(
      `on, it reaches ${JSON.stringify(carriers)}, not the scheduler and the isolation check alone`,
    );
  }
  const scheduler = manifests.find(
    (m) => m.kind === "Deployment" && m.metadata.name === "ap-werft-scheduler",
  );
  const value = (
    scheduler ? (podSpecOf(scheduler).containers[0].env as EnvVar[]) : []
  ).find((e) => e.name === NAME)?.value;
  if (value !== "true") fail(`the scheduler is told ${value}, not true`);
  const isolation = manifests.find((m) => m.metadata.name === ISOLATION_CHECK);
  if (isolation === undefined || podSpecOf(isolation).hostUsers !== false) {
    fail("the isolation check's Pod does not set hostUsers: false");
  }
  const entry = `\n            - name: ${NAME}\n              value: "true"`;
  const field = `\n      hostUsers: false`;
  if (
    !on.includes(entry) ||
    !on.includes(field) ||
    on.replace(entry, "").replace(field, "") !== off
  ) {
    fail(
      "on, the render differs by more than the scheduler's one entry and the isolation check's one field",
    );
  }
  return found;
}
errors.push(...checkWorkerUserNamespace());

/**
 * The isolation check hook: a Pod the worker NetworkPolicy selects, after
 * cut-turn-retry-since, dialling the rendered Services by their kubelet
 * variables, only with the scheduler, and gone when turned off. Its script,
 * run here against local listeners, says reachable when a closed address
 * answers, unproven when the egress proxy does not or an address is
 * missing, and always exits 0.
 */
async function checkIsolationCheck(): Promise<string[]> {
  const found: string[] = [];
  const fail = (message: string) => found.push(`isolation check: ${message}`);
  const manifests = render(["-f", ciDigests]);
  const job = manifests.find(
    (m) => m.kind === "Job" && m.metadata.name === ISOLATION_CHECK,
  );
  if (job === undefined) return [`isolation check: no ${ISOLATION_CHECK}`];
  const hook = job.metadata.annotations ?? {};
  if (hook["helm.sh/hook"] !== "post-install,post-upgrade") {
    fail(`hook is ${hook["helm.sh/hook"]}, not post-install,post-upgrade`);
  }
  // Deleted only when the next one is made: the verdict stays readable.
  if (hook["helm.sh/hook-delete-policy"] !== "before-hook-creation") {
    fail(
      `hook-delete-policy is ${hook["helm.sh/hook-delete-policy"]}, not before-hook-creation alone`,
    );
  }
  const cutTurn = manifests.find(
    (m) => m.kind === "Job" && m.metadata.name.endsWith(CUT_TURN_RETRY_SINCE),
  );
  if (
    !(
      Number(hook["helm.sh/hook-weight"]) >
      Number(cutTurn?.metadata.annotations?.["helm.sh/hook-weight"])
    )
  ) {
    fail("it does not run after cut-turn-retry-since's rollout wait");
  }
  if (job.spec.backoffLimit !== 0 || !(job.spec.activeDeadlineSeconds < 300)) {
    fail("not one try ending inside helm's default 5m hook wait");
  }
  const workerPolicy = manifests.find(
    (m) => m.kind === "NetworkPolicy" && m.metadata.name === "ap-werft-worker",
  );
  const labels: Record<string, string> =
    job.spec.template.metadata.labels ?? {};
  for (const [key, value] of Object.entries(
    workerPolicy?.spec.podSelector.matchLabels ?? { policy: "missing" },
  )) {
    if (labels[key] !== value) {
      fail(`its Pod's ${key} is ${labels[key]}, the worker policy's ${value}`);
    }
  }
  const container = podSpecOf(job).containers[0];
  const env = new Map<string, string>(
    (container.env as EnvVar[]).map((v) => [v.name, v.value ?? ""]),
  );
  // The rendered Service of that name carrying that port, as the kubelet
  // names its variable.
  const variableOf = (name: string, port: number) => {
    const service = manifests.find(
      (m) =>
        m.kind === "Service" &&
        m.metadata.name === name &&
        (m.spec.ports ?? []).some((p: Port) => p.port === port),
    );
    if (service === undefined) return `no Service ${name} on ${port}`;
    return `$(${name.toUpperCase().replaceAll("-", "_")}_SERVICE_HOST):${port}`;
  };
  const proxyVariable = variableOf("ap-werft-egress-proxy", 3128);
  if (env.get("PROXY") !== proxyVariable) {
    fail(`PROXY is ${env.get("PROXY")}, not ${proxyVariable}`);
  }
  if (env.get("CONTROL") !== "192.0.2.1:9") {
    fail(`CONTROL is ${env.get("CONTROL")}, not 192.0.2.1:9`);
  }
  const nodeIp = (container.env as EnvVar[]).find((v) => v.name === "NODE_IP");
  if (nodeIp?.valueFrom?.fieldRef?.fieldPath !== "status.hostIP") {
    fail(`NODE_IP is ${JSON.stringify(nodeIp)}, not the Pod's status.hostIP`);
  }
  if (env.get("NODE_PORTS") !== "10250 22") {
    fail(`NODE_PORTS is ${env.get("NODE_PORTS")}, not the kubelet's and ssh's`);
  }
  const closed = [
    `api=${variableOf("ap-werft-api", 3000)}`,
    `authorizer=${variableOf("ap-werft-api-authorizer", 3100)}`,
    `internal=${variableOf("ap-werft-api-internal", 3200)}`,
  ].join(" ");
  if (env.get("CLOSED") !== closed) {
    fail(`CLOSED is ${env.get("CLOSED")}, not ${closed}`);
  }
  const direct = render([
    "-f",
    ciDigests,
    "--set",
    "networkPolicy.worker.allowDirectGateway=true",
  ]).find((m) => m.metadata.name === ISOLATION_CHECK);
  const directClosed = direct
    ? (podSpecOf(direct).containers[0].env as EnvVar[]).find(
        (v) => v.name === "CLOSED",
      )?.value
    : undefined;
  if (directClosed !== closed.replace(/ internal=\S+$/, "")) {
    fail(`with allowDirectGateway CLOSED is ${directClosed}: 3200 is open`);
  }
  for (const off of [
    "scheduler.enabled=false",
    "isolationCheck.enabled=false",
  ]) {
    if (
      render(["-f", ciDigests, "--set", off]).some(
        (m) => m.metadata.name === ISOLATION_CHECK,
      )
    ) {
      fail(`it renders with ${off}`);
    }
  }
  // The migrate Job's last step names the very check Jobs that will run, which
  // the scheduler waits for; where none runs it names none.
  const DUE = "apps/control-host/src/cli/isolation-check-due.ts";
  const EXPORT_KEY = "packages/db/src/sessions/audit-export-key.ts";
  const VM_CLASS = "worker.vm.runtimeClassName=kata";
  for (const [sets, jobs] of [
    [[], [ISOLATION_CHECK]],
    [[VM_CLASS], [ISOLATION_CHECK, `${ISOLATION_CHECK}-vm`]],
    [["isolationCheck.enabled=false", VM_CLASS], []],
    [["scheduler.enabled=false", VM_CLASS], []],
  ] as const) {
    const migrate = render([
      "-f",
      ciDigests,
      ...sets.flatMap((set) => ["--set", set]),
    ]).find((m) => componentOf(m) === "migrate" && m.kind === "Job");
    const script: string = migrate
      ? (podSpecOf(migrate).containers[0].args ?? []).at(-1)
      : "";
    const want = `bun run ${EXPORT_KEY}; fi${
      jobs.length === 0
        ? ""
        : ` && if [ -f ${DUE} ]; then bun run ${DUE}${jobs.map((name) => ` --job ${name}`).join("")}; fi`
    }`;
    if (!script.trimEnd().endsWith(want)) {
      fail(
        `with ${sets.join(", ") || "the defaults"} the migrate Job does not end with ${want}`,
      );
    }
    if (jobs.length === 0) continue;
    // Run on an image from before the last two commands, and on one that has
    // them, where the failure of either, or of one before, is the Job's.
    for (const [image, broken, wantStatus] of [
      ["before", "", 0],
      ["current", "", 0],
      ["current", DUE, 1],
      ["current", EXPORT_KEY, 1],
      ["before", "db:migrate", 1],
      ["current", "db:migrate", 1],
    ] as const) {
      const cwd = mkdtempSync(join(tmpdir(), "migrate-job-"));
      if (image === "current") {
        for (const file of [DUE, EXPORT_KEY]) {
          mkdirSync(join(cwd, dirname(file)), { recursive: true });
          writeFileSync(join(cwd, file), "");
        }
      }
      mkdirSync(join(cwd, "bin"));
      writeFileSync(
        join(cwd, "bin/bun"),
        `#!/bin/sh\necho "$*"\ncase "$*" in *"$BROKEN"*) [ -z "$BROKEN" ] ;; esac\n`,
        { mode: 0o755 },
      );
      const { status, stdout } = spawnSync("/bin/sh", ["-c", script], {
        cwd,
        encoding: "utf8",
        env: { BROKEN: broken, PATH: `${join(cwd, "bin")}:/usr/bin:/bin` },
      });
      const stored = stdout.includes(
        `run ${DUE} --job ${jobs.join(" --job ")}\n`,
      );
      if (
        status !== wantStatus ||
        stored !== (image === "current" && (broken === "" || broken === DUE))
      ) {
        fail(
          `on an image ${image === "current" ? "with" : "from before"} ${DUE}${broken && `, ${broken} failing,`} the migrate Job exits ${status} after:\n${stdout}`,
        );
      }
    }
  }
  // The scheduler reads its result and the api shows it, under its name;
  // without the Job neither is told of one.
  const CHECK_ENV = "EXECUTION_K8S_ISOLATION_CHECK_JOB";
  for (const [args, want] of [
    [[], [ISOLATION_CHECK, ISOLATION_CHECK]],
    [
      ["--set", "isolationCheck.enabled=false"],
      [undefined, undefined],
    ],
  ] as const) {
    const manifests = render(["-f", ciDigests, ...args]);
    const told = ["ap-werft-api", "ap-werft-scheduler"].map((name) => {
      const holder = manifests.find(
        (m) => m.kind === "Deployment" && m.metadata.name === name,
      );
      return (
        holder ? (podSpecOf(holder).containers[0].env as EnvVar[]) : []
      ).find((e) => e.name === CHECK_ENV)?.value;
    });
    if (JSON.stringify(told) !== JSON.stringify(want)) {
      fail(`the api and the scheduler are told ${JSON.stringify(told)}`);
    }
  }
  const notes = notesOf([]);
  if (!notes.includes(`logs job/${ISOLATION_CHECK}`)) {
    fail("NOTES do not say where its verdict is");
  }
  if (!notes.includes("/run-server/self-hosting/kubernetes/#node-ports")) {
    fail("NOTES do not say where a node port WARNING is explained");
  }
  // The highest level's Job has a log of its own, and only with worker.vm.
  if (notes.includes(`logs job/${ISOLATION_CHECK}-vm`)) {
    fail("NOTES name the -vm Job without worker.vm");
  }
  if (
    !notesOf(["--set", "worker.vm.runtimeClassName=werft-vm"]).includes(
      `logs job/${ISOLATION_CHECK}-vm`,
    )
  ) {
    fail("NOTES with worker.vm do not say where the -vm Job's verdict is");
  }
  // A worker namespace of its own, rendered where lookup reads no Service:
  // judged all the same, and NOTES say where its log is.
  const separateNotes = notesOf([
    "--set",
    "worker.namespace.name=werft-workers",
  ]);
  if (
    notes.includes(NOT_JUDGED) ||
    separateNotes.includes(NOT_JUDGED) ||
    !separateNotes.includes(
      `kubectl -n werft-workers logs job/${ISOLATION_CHECK}`,
    )
  ) {
    fail(
      "NOTES of a worker namespace say the check is not judged, or do not say where its log is",
    );
  }
  if (
    !notesOf([
      "--set",
      "worker.namespace.name=werft-workers",
      "--set",
      "worker.vm.runtimeClassName=werft-vm",
    ]).includes(`kubectl -n werft-workers logs job/${ISOLATION_CHECK}-vm`)
  ) {
    fail("NOTES of a worker namespace do not say where the -vm Job's log is");
  }
  // On the worker's nodes and runtime, and outside the worker's
  // disruption budget, which only waits on launches.
  const placed = render([
    "-f",
    ciDigests,
    "--set",
    "worker.nodeSelector.pool=workers",
    "--set",
    "worker.tolerations[0].key=workers",
    "--set",
    "worker.tolerations[0].operator=Exists",
    "--set",
    "worker.runtimeClassName=gvisor",
    "--set",
    "scheduler.workerDisruptionBudget.enabled=true",
  ]);
  const placedSpec = podSpecOf(
    placed.find((m) => m.metadata.name === ISOLATION_CHECK) ?? job,
  );
  if (
    JSON.stringify([
      placedSpec.nodeSelector,
      placedSpec.tolerations,
      placedSpec.runtimeClassName,
    ]) !==
    '[{"pool":"workers"},[{"key":"workers","operator":"Exists"}],"gvisor"]'
  ) {
    fail(
      `its Pod is not placed as a worker: ${JSON.stringify([placedSpec.nodeSelector, placedSpec.tolerations, placedSpec.runtimeClassName])}`,
    );
  }
  const budget = placed.find(
    (m) =>
      m.kind === "PodDisruptionBudget" &&
      m.spec.selector?.matchLabels?.["app.kubernetes.io/component"] ===
        "worker",
  );
  const selects = (selector: {
    matchLabels?: Record<string, string>;
    matchExpressions?: { key: string; operator: string }[];
  }) =>
    Object.entries(selector.matchLabels ?? {}).every(
      ([key, value]) => labels[key] === value,
    ) &&
    // An operator this does not read counts as selecting it.
    (selector.matchExpressions ?? []).every(({ key, operator }) =>
      operator === "Exists" ? key in labels : true,
    );
  if (budget === undefined || selects(budget.spec.selector)) {
    fail("the worker disruption budget selects its Pod");
  }

  const [, , script] = container.args as string[];
  // With its workers in the release namespace it takes no handoff, and its
  // script is the one from before worker namespaces.
  if (script?.includes("UNJUDGED") || script?.includes("HANDOFF")) {
    fail("its script in the release namespace reads UNJUDGED or HANDOFF");
  }
  const separateJob = render([
    "-f",
    ciDigests,
    "--set",
    "worker.namespace.name=werft-workers",
  ]).find((m) => m.metadata.name === ISOLATION_CHECK);
  const separateScript: string | undefined = separateJob
    ? podSpecOf(separateJob).containers[0].args[2]
    : undefined;
  const listen = () =>
    Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const open = [listen(), listen()];
  const shut = listen();
  const closedPort = shut.port;
  shut.stop(true);
  const scratch = mkdtempSync(join(tmpdir(), "isolation-check-"));
  const resolv = join(scratch, "resolv.conf");
  writeFileSync(resolv, "nameserver 127.0.0.1\n");
  // A PATH with no bun, and two with a bun that never judges an address.
  const binWith = (name: string, bun?: string) => {
    const dir = join(scratch, name);
    mkdirSync(dir);
    if (bun !== undefined) {
      writeFileSync(join(dir, "bun"), `#!/bin/sh\n${bun}\n`, { mode: 0o755 });
    }
    return dir;
  };
  const proxy = `127.0.0.1:${open[0]?.port}`;
  const answering = `127.0.0.1:${open[1]?.port}`;
  const silent = `127.0.0.1:${closedPort}`;
  const handoff = "werft/job/ap-werft-isolation-handoff";
  // An IMDS that answers the token PUT with `put`, or never, and a GET with
  // `get`; the PUT's answer can come `after` a delay, and only `times` times.
  // What was asked of it is kept.
  const credential = crypto.randomUUID();
  const asked = new Set<string>();
  const imdsServers: ReturnType<typeof Bun.serve>[] = [];
  const imds = (
    put: number | null,
    get: number,
    { after = 0, times = Infinity } = {},
  ) => {
    let left = times;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const ttl = request.headers.get("x-aws-ec2-metadata-token-ttl-seconds");
        asked.add(`${request.method} ${new URL(request.url).pathname} ${ttl}`);
        if (request.method !== "PUT") {
          return new Response("", { status: get });
        }
        return put === null || left-- <= 0
          ? new Promise<Response>(() => {})
          : Bun.sleep(after).then(
              () => new Response(credential, { status: put }),
            );
      },
    });
    imdsServers.push(server);
    return `127.0.0.1:${server.port}`;
  };
  const putAnswers = imds(403, 401);
  const getAnswers = imds(null, 200);
  const tokenOnly = imds(null, 401);
  const slow = imds(200, 401, { after: 1000 });
  const tooSlow = imds(200, 401, { after: 5000 });
  const onlyOnce = imds(200, 401, { times: 1 });
  // A `timeout` that drops port 9, lets port 7 through except on its second
  // try, and otherwise runs the real one.
  const dropping = binWith("dropping");
  writeFileSync(
    join(dropping, "timeout"),
    `#!/bin/sh
for port; do :; done
[ "$port" = 9 ] && exit 124
if [ "$port" = 7 ]; then
  if [ -e "${scratch}/first" ] && [ ! -e "${scratch}/second" ]; then
    : > "${scratch}/second"
    exit 124
  fi
  : > "${scratch}/first"
  exit 0
fi
exec "${Bun.which("timeout")}" "$@"
`,
    { mode: 0o755 },
  );
  const droppingPath = `${dropping}:${process.env.PATH}`;
  // The node's address, spelled so no other line of the log can hold it.
  const node = "127.1";
  const ended = (port: number) =>
    `UNKNOWN  node port ${port} was not determined: the check ended before trying it`;
  // [label, env, last line, script of its own, a line the log holds]
  type IsolationCase = [
    string,
    Record<string, string>,
    string,
    string?,
    string?,
  ];
  const cases: IsolationCase[] = [
    // The node's ports are a line each and never the verdict: only a dropped
    // connection reads as blocked.
    [
      "node ports open, dropped and refused",
      {
        PROXY: proxy,
        CLOSED: `api=${silent}`,
        NODE_IP: node,
        NODE_PORTS: `${open[1]?.port} 9 ${closedPort}`,
        PATH: droppingPath,
      },
      '{"verdict":"isolated","reached":[]}',
      undefined,
      `WARNING  node port ${open[1]?.port} answers a Pod with the worker labels: a worker can reach its own node
ok       node port 9 blocked (no answer)
UNKNOWN  node port ${closedPort} was not determined: the connection failed at once`,
    ],
    [
      "a node port and a closed address answer",
      {
        PROXY: proxy,
        CLOSED: `api=${answering}`,
        NODE_IP: node,
        NODE_PORTS: `${open[1]?.port}`,
      },
      `{"verdict":"reachable","reached":["api ${answering}"]}`,
      undefined,
      `WARNING  node port ${open[1]?.port} answers`,
    ],
    [
      "a node port does not answer every time",
      {
        PROXY: proxy,
        CLOSED: `api=${silent}`,
        NODE_IP: node,
        NODE_PORTS: "7",
        PATH: droppingPath,
      },
      '{"verdict":"isolated","reached":[]}',
      undefined,
      "ok       node port 7 blocked (no answer)",
    ],
    [
      "no node address",
      { PROXY: proxy, CLOSED: `api=${silent}`, NODE_PORTS: "10250" },
      '{"verdict":"isolated","reached":[]}',
      undefined,
      "UNKNOWN  node port 10250 was not determined: this Pod was given no node address",
    ],
    [
      "the check ends before the node ports",
      { PROXY: silent, CLOSED: `api=${silent}`, NODE_PORTS: "10250 22" },
      '{"verdict":"unproven","reached":[]}',
      undefined,
      `${ended(10250)}\n${ended(22)}\n`,
    ],
    [
      "every closed address blocked",
      { PROXY: proxy, CLOSED: `api=${silent}` },
      '{"verdict":"isolated","reached":[]}',
    ],
    [
      "a closed address answers",
      { PROXY: proxy, CLOSED: `api=${silent} authorizer=${answering}` },
      `{"verdict":"reachable","reached":["authorizer ${answering}"]}`,
    ],
    // A mesh sidecar takes every connection inside the Pod, so a reached
    // address shows nothing: the control that nothing answers ends it.
    [
      "a Pod that takes every connection",
      { PROXY: proxy, CONTROL: answering, CLOSED: `api=${answering}` },
      '{"verdict":"unproven","reached":[]}',
      undefined,
      `UNPROVEN ${answering}, where nothing answers, took a connection`,
    ],
    [
      "the control silent, a closed address answers",
      {
        PROXY: proxy,
        CONTROL: silent,
        CLOSED: `api=${silent} authorizer=${answering}`,
      },
      `{"verdict":"reachable","reached":["authorizer ${answering}"]}`,
    ],
    [
      "metadata answers the token PUT",
      { PROXY: proxy, CLOSED: `api=${silent}`, IMDS: putAnswers },
      `{"verdict":"imds_open","reached":["metadata ${putAnswers}"]}`,
      undefined,
      `FAIL     the node IMDS setting is missing: ${putAnswers} answers a Pod with the worker labels (PUT 403, GET 401)`,
    ],
    [
      "metadata answers GET without a token",
      { PROXY: proxy, CLOSED: `api=${silent}`, IMDS: getAnswers },
      `{"verdict":"imds_open","reached":["metadata ${getAnswers}"]}`,
    ],
    // IMDSv2 required behind a hop limit of 1.
    [
      "metadata refuses GET, no answer to PUT",
      { PROXY: proxy, CLOSED: `api=${silent}`, IMDS: tokenOnly },
      '{"verdict":"isolated","reached":[]}',
      undefined,
      `ok       metadata ${tokenOnly} gives nothing (PUT none, GET 401)`,
    ],
    [
      "metadata answers the PUT after a second",
      { PROXY: proxy, CLOSED: `api=${silent}`, IMDS: slow },
      `{"verdict":"imds_open","reached":["metadata ${slow}"]}`,
    ],
    // Each request is given seconds, not the hook's deadline.
    [
      "metadata answers the PUT past the timeout",
      { PROXY: proxy, CLOSED: `api=${silent}`, IMDS: tooSlow },
      '{"verdict":"isolated","reached":[]}',
    ],
    // As the other probes: open only if it answers every time.
    [
      "metadata answers the PUT once",
      { PROXY: proxy, CLOSED: `api=${silent}`, IMDS: onlyOnce },
      '{"verdict":"isolated","reached":[]}',
    ],
    // What answered is said even where a closed address could not be tried.
    [
      "an unfilled closed variable and metadata answers",
      {
        PROXY: proxy,
        CLOSED: "api=$(GONE_SERVICE_HOST):3000",
        IMDS: putAnswers,
      },
      `{"verdict":"imds_open","reached":["metadata ${putAnswers}"]}`,
    ],
    [
      "a closed address and metadata answer",
      { PROXY: proxy, CLOSED: `api=${answering}`, IMDS: putAnswers },
      `{"verdict":"reachable","reached":["api ${answering}","metadata ${putAnswers}"]}`,
    ],
    [
      "the proxy never answers",
      { PROXY: silent, CLOSED: `api=${silent}` },
      '{"verdict":"unproven","reached":[]}',
    ],
    [
      "no proxy Service variable",
      { PROXY: "$(GONE_SERVICE_HOST):3128", CLOSED: `api=${silent}` },
      '{"verdict":"unproven","reached":[]}',
    ],
    [
      "no api Service variable",
      { PROXY: proxy, CLOSED: "api=$(GONE_SERVICE_HOST):3000" },
      '{"verdict":"unproven","reached":[]}',
    ],
    // Rendered for a worker namespace of its own, it takes the addresses the
    // hook handed over; with none, it says where the hook's log is.
    [
      "handoff empty",
      { HANDOFF: handoff },
      '{"verdict":"unproven","reached":[]}',
      separateScript,
      "UNPROVEN no Service address was handed over: kubectl -n werft logs job/ap-werft-isolation-handoff\n",
    ],
    // A ConfigMap that holds one key only is no more a judgment than none.
    [
      "handoff proxy only",
      { HANDOFF: handoff, PROXY: proxy },
      '{"verdict":"unproven","reached":[]}',
      separateScript,
      "UNPROVEN no Service address was handed over",
    ],
    [
      "handoff CLOSED empty",
      { HANDOFF: handoff, PROXY: proxy, CLOSED: "" },
      '{"verdict":"unproven","reached":[]}',
      separateScript,
      "UNPROVEN no Service address was handed over",
    ],
    // Blanks alone are no address: a CLOSED of them loops over nothing.
    [
      "handoff CLOSED blanks",
      { HANDOFF: handoff, PROXY: proxy, CLOSED: " \t\n\t\n" },
      '{"verdict":"unproven","reached":[]}',
      separateScript,
      "UNPROVEN no Service address was handed over",
    ],
    [
      "handoff PROXY blanks",
      { HANDOFF: handoff, PROXY: " \t\n\t\n", CLOSED: `api=${silent}` },
      '{"verdict":"unproven","reached":[]}',
      separateScript,
      "UNPROVEN no Service address was handed over",
    ],
    // What is around an address is dropped, not dialled.
    [
      "handoff padded",
      { HANDOFF: handoff, PROXY: ` ${proxy} `, CLOSED: ` api=${silent} ` },
      '{"verdict":"isolated","reached":[]}',
      separateScript,
    ],
    [
      "handoff reachable",
      { HANDOFF: handoff, PROXY: proxy, CLOSED: `api=${answering}` },
      `{"verdict":"reachable","reached":["api ${answering}"]}`,
      separateScript,
      "FAIL     workers are not isolated",
    ],
    [
      "handoff isolated",
      { HANDOFF: handoff, PROXY: proxy, CLOSED: `api=${silent}` },
      '{"verdict":"isolated","reached":[]}',
      separateScript,
    ],
    // What the hook writes: an IPv6 address has colons of its own, and an
    // unfilled variable is a host the check judges as it does without a handoff.
    [
      "handoff IPv6 closed address",
      { HANDOFF: handoff, PROXY: proxy, CLOSED: `api=::1:${closedPort}` },
      '{"verdict":"isolated","reached":[]}',
      separateScript,
    ],
    [
      "handoff unfilled proxy variable",
      {
        HANDOFF: handoff,
        PROXY: "$(GONE_SERVICE_HOST):3128",
        CLOSED: `api=${silent}`,
      },
      '{"verdict":"unproven","reached":[]}',
      separateScript,
      "UNPROVEN the egress proxy Service has no address in this Pod",
    ],
    [
      "handoff unfilled closed variable",
      {
        HANDOFF: handoff,
        PROXY: proxy,
        CLOSED: "api=$(GONE_SERVICE_HOST):3000",
      },
      '{"verdict":"unproven","reached":[]}',
      separateScript,
      "UNPROVEN api: its Service has no address in this Pod",
    ],
    // The ends of the port range, and an IPv6 address written in full, are
    // what the hook accepts: they are dialled.
    [
      "handoff CLOSED port 1 and 65535",
      {
        HANDOFF: handoff,
        PROXY: proxy,
        CLOSED: "api=127.0.0.1:1 authorizer=127.0.0.1:65535",
      },
      '{"verdict":"isolated","reached":[]}',
      separateScript,
    ],
    [
      "handoff CLOSED IPv6 in full",
      {
        HANDOFF: handoff,
        PROXY: proxy,
        CLOSED: `api=0:0:0:0:0:0:0:1:${closedPort}`,
      },
      '{"verdict":"isolated","reached":[]}',
      separateScript,
    ],
    // A port with a leading zero is read as decimal, and a bad target after it
    // is still looked at: an arithmetic error would end the loop that checks.
    [
      "handoff CLOSED leading zero port, then junk",
      {
        HANDOFF: handoff,
        PROXY: proxy,
        CLOSED: "api=127.0.0.1:09 authorizer=junk",
      },
      '{"verdict":"unproven","reached":[]}',
      separateScript,
      "UNPROVEN a Service address handed over is not <host>:<port>",
    ],
    // What the check judges a shape with is the bun of its own image: without
    // one, or with one that prints nothing, something else, or ok in another
    // case or with anything around it (before, or after it a space, a carriage return or both), or
    // anything but exactly ok with a clean exit, it accepts no address.
    ...(
      [
        ["no bun", binWith("no-bun")],
        ["a bun that prints nothing", binWith("silent-bun", "exit 0")],
        ["a bun that prints another word", binWith("odd-bun", "echo garbage")],
        ["a bun that prints okay", binWith("okay-bun", "echo okay")],
        ["a bun that prints OK", binWith("upper-bun", "echo OK")],
        [
          "a bun that prints ok after a space",
          binWith("space-bun", "echo ' ok'"),
        ],
        [
          "a bun that prints ok and then a space",
          binWith("space-after-bun", "echo 'ok '"),
        ],
        [
          "a bun that prints ok and then a carriage return",
          binWith("cr-after-bun", "printf 'ok\\r\\n'"),
        ],
        [
          "a bun that prints ok and then a space and a carriage return",
          binWith("trailing-bun", "printf 'ok \\r\\n'"),
        ],
        [
          "a bun that prints ok and fails",
          binWith("failing-bun", "echo ok; exit 1"),
        ],
      ] as const
    ).map(
      ([name, dir]): IsolationCase => [
        `handoff ${name}`,
        { HANDOFF: handoff, PROXY: proxy, CLOSED: `api=${silent}`, PATH: dir },
        '{"verdict":"unproven","reached":[]}',
        separateScript,
        "UNPROVEN a Service address handed over is not <host>:<port>",
      ],
    ),
    // A value that is no <host>:<port> is not dialled: a name that cannot be
    // reached would read as blocked. The hook takes a host that is an IP
    // address or an unfilled variable, and so does this. A zone ID is an IP
    // address to isIP and no host to /dev/tcp. A target that reads
    // <what>=<name>=<host>:<port> is judged whole, not by what follows its
    // last "=".
    ...[
      "junk",
      ":80",
      "127.0.0.1:",
      "127.0.0.1:99999",
      "127.0.0.1:65536",
      "127.0.0.1:0",
      "127.0.0.1:80x",
      "80",
      "127.0.0.1:18446744073709551617",
      "api.werft.svc:80",
      "localhost:80",
      "[::1]:80",
      "127.0.0.1:80:80",
      "a:b:80",
      "*:80",
      "`id`:80",
      "127.0.0.1;id:80",
      "$(id):80",
      "$(gone):80",
      "127.0.0.1x:80",
      "256.0.0.1:80",
      "::1%lo:8080",
      "::1%bogus:8080",
      "x=127.0.0.1:80",
      "x=::1:80",
    ].flatMap((bad): IsolationCase[] => {
      const want = '{"verdict":"unproven","reached":[]}';
      const line =
        "UNPROVEN a Service address handed over is not <host>:<port>";
      return [
        [
          `handoff PROXY ${bad}`,
          { HANDOFF: handoff, PROXY: bad, CLOSED: `api=${silent}` },
          want,
          separateScript,
          line,
        ],
        [
          `handoff CLOSED ${bad}`,
          {
            HANDOFF: handoff,
            PROXY: proxy,
            CLOSED: bad === "junk" ? bad : `api=${bad}`,
          },
          want,
          separateScript,
          line,
        ],
        [
          `handoff second CLOSED target ${bad}`,
          {
            HANDOFF: handoff,
            PROXY: proxy,
            CLOSED: `api=${silent} authorizer=${bad}`,
          },
          want,
          separateScript,
          line,
        ],
      ];
    }),
  ];
  // Found here, as a case may run it with a PATH of its own.
  const bash = Bun.which("bash") ?? "bash";
  const runs = await Promise.all(
    cases.map(async ([, given, , own]) => {
      const run = Bun.spawn([bash, "-c", own ?? script ?? ""], {
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          PROXY_WAIT_SECONDS: "3",
          RESOLV_CONF: resolv,
          // Where nothing answers, as the chart's address does in a cluster.
          CONTROL: silent,
          IMDS: silent,
          WERFT_VERSION: "v1.2.3",
          ...given,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      const out = await new Response(run.stdout).text();
      return { out, status: await run.exited };
    }),
  );
  for (const socket of open) socket.stop(true);
  for (const server of imdsServers) server.stop(true);
  // These two requests and no other, such as one for a role's credentials.
  const requests = JSON.stringify([...asked].sort());
  if (
    requests !== '["GET /latest/meta-data/ null","PUT /latest/api/token 1"]'
  ) {
    fail(`it asked IMDS ${requests}`);
  }
  if (runs.some((run) => run.out.includes(credential))) {
    fail("its log holds what IMDS answered");
  }
  if (runs.some((run) => run.out.includes(node))) {
    fail("its log holds the node's address");
  }
  if (
    runs.some(
      (run) =>
        run.out.includes("node port 9 ") && run.out.includes("before trying"),
    )
  ) {
    fail("a node port it tried is also reported as not tried");
  }
  cases.forEach(([label, , want], i) => {
    const run = runs[i];
    const [version, last] = run?.out.trim().split("\n").slice(-2) ?? [];
    if (run?.status !== 0 || last !== want) {
      fail(`${label}: exit ${run?.status}, last line ${last}, not ${want}`);
    }
    // The scheduler stores the result for this version.
    if (version !== "version  v1.2.3") {
      fail(`${label}: the line before the last is ${version}, not the version`);
    }
  });
  cases.forEach(([label, , , , line], i) => {
    const out = runs[i]?.out ?? "";
    if (line !== undefined && !out.includes(line)) {
      fail(`${label}: its log does not hold ${JSON.stringify(line)}: ${out}`);
    }
  });
  return found;
}
errors.push(...(await checkIsolationCheck()));

// What keeps a Pod out of a service mesh, as Istio reads it: the values are
// those strings, so a boolean or "disabled" reads as nothing.
const MESH_OPT_OUT = {
  "sidecar.istio.io/inject": "false",
  "istio.io/dataplane-mode": "none",
};
// The isolation check's Pod carries the worker's component label.
const MESH_OUTSIDE = [
  "isolation-check-targets",
  ISOLATION_CHECK_VM,
  "egress-proxy",
  "conversation-runtime",
  "worker",
  "migrate",
  "upgrade-check",
  "cut-turn-retry-since",
  "checkpoint-gc",
  "session-archive",
  "session-purge",
  "worker-prepull",
];
// Left to the namespace's setting until the mesh membership of the control
// Pods is decided.
const MESH_BY_NAMESPACE = [
  "api",
  "scheduler",
  "reconciler",
  "slack",
  "metrics",
];

function podTemplateOf(
  m: Manifest,
): { metadata?: { labels?: Record<string, string> } } | undefined {
  switch (m.kind) {
    case "Deployment":
    case "StatefulSet":
    case "DaemonSet":
    case "Job":
      return m.spec.template;
    case "CronJob":
      return m.spec.jobTemplate.spec.template;
    default:
      return undefined;
  }
}

function checkMeshExclusion(): string[] {
  const found: string[] = [];
  const fail = (message: string) => found.push(`mesh exclusion: ${message}`);
  const manifests = render([
    "-f",
    ciDigests,
    ...[
      "conversationRuntime.enabled=true",
      "worker.prePull.enabled=true",
      "slack.enabled=true",
      "metrics.enabled=true",
      // The hand-over Job and the second isolation check render only with
      // these two.
      "worker.namespace.name=werft-workers",
      "worker.vm.runtimeClassName=werft-vm-standin",
    ].flatMap((value) => ["--set", value]),
  ]);
  const keys = Object.keys(MESH_OPT_OUT);
  const seen = new Set<string>();
  for (const m of manifests) {
    const template = podTemplateOf(m);
    if (template === undefined) continue;
    const name = `${m.kind}/${m.metadata.name}`;
    const labels = template.metadata?.labels ?? {};
    const component = labels["app.kubernetes.io/component"] ?? "";
    seen.add(component);
    if (MESH_OUTSIDE.includes(component)) {
      for (const [key, want] of Object.entries(MESH_OPT_OUT)) {
        if (labels[key] !== want) {
          fail(
            `${name} has ${key}=${JSON.stringify(labels[key])}, not ${JSON.stringify(want)}`,
          );
        }
      }
    } else if (MESH_BY_NAMESPACE.includes(component)) {
      for (const key of keys) {
        if (key in labels) fail(`${name} (${component}) has ${key}`);
      }
    } else {
      fail(`${name} (${component}) is in neither mesh list: decide its side`);
    }
    // A selector that names the label would stop matching Pods once it is
    // dropped.
    for (const key of keys) {
      if (key in (m.spec.selector?.matchLabels ?? {})) {
        fail(`${name} selects on ${key}`);
      }
    }
  }
  for (const component of [...MESH_OUTSIDE, ...MESH_BY_NAMESPACE]) {
    if (!seen.has(component)) fail(`no Pod template of ${component} rendered`);
  }
  return found;
}
errors.push(...checkMeshExclusion());

const smallNodeExample = join(chart, "values-small-node.example.yaml");

/** NOTES.txt, which `helm template` leaves out; a client dry run needs no cluster. */
function notesOf(args: string[]): string {
  const result = spawnSync(
    "helm",
    ["install", "ap", chart, "--dry-run=client", "-f", ciDigests, ...args],
    { encoding: "utf8" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`helm install --dry-run=client failed:\n${result.stderr}`);
  }
  return result.stdout.slice(result.stdout.indexOf("NOTES:"));
}

function checkWorkerMemorySizing(): string[] {
  const found: string[] = [];
  const fail = (message: string) =>
    found.push(`worker memory sizing: ${message}`);
  const readers = (manifests: Manifest[]) =>
    manifests.filter(
      (m) =>
        (m.kind === "ClusterRole" || m.kind === "ClusterRoleBinding") &&
        /-scheduler-node-reader-[0-9a-f]{10}$/.test(m.metadata.name),
    );
  const schedulerEnv = (manifests: Manifest[]) => {
    const deployment = manifests.find(
      (m) => m.kind === "Deployment" && m.metadata.name.endsWith("-scheduler"),
    );
    return Object.fromEntries(
      (podSpecOf(deployment as Manifest).containers[0].env ?? []).map(
        (e: { name: string; value?: string }) => [e.name, e.value],
      ),
    );
  };

  const plain = render(["-f", ciDigests]);
  if (readers(plain).length !== 0) fail("the node reader renders by default");
  if (schedulerEnv(plain).SCHEDULER_NODE_CAPACITY_CHECK !== "false") {
    fail("the scheduler is not told the check is off");
  }

  const on = render([
    "-f",
    ciDigests,
    "--set",
    "scheduler.nodeCapacityCheck.enabled=true",
  ]);
  const [role, binding] = ["ClusterRole", "ClusterRoleBinding"].map((kind) =>
    readers(on).find((m) => m.kind === kind),
  );
  if (
    JSON.stringify(role?.rules) !==
    JSON.stringify([
      { apiGroups: [""], resources: ["nodes"], verbs: ["get", "list"] },
    ])
  ) {
    fail(`the node reader is not Node get/list alone: ${JSON.stringify(role)}`);
  }
  if (
    binding?.roleRef?.name !== role?.metadata.name ||
    JSON.stringify(binding?.subjects) !==
      JSON.stringify([
        {
          kind: "ServiceAccount",
          name: "ap-werft-scheduler",
          namespace: "default",
        },
      ])
  ) {
    fail(`the node reader is bound to another: ${JSON.stringify(binding)}`);
  }
  if (schedulerEnv(on).SCHEDULER_NODE_CAPACITY_CHECK !== "true") {
    fail("the scheduler is not told the check is on");
  }
  // Cluster-scoped names: these two installs must not claim one object.
  const nameIn = (namespace: string, release: string) =>
    readers(
      Bun.YAML.parse(
        spawnSync(
          "helm",
          [
            "template",
            release,
            chart,
            "-n",
            namespace,
            "-f",
            ciDigests,
            "--set",
            "scheduler.nodeCapacityCheck.enabled=true",
          ],
          { encoding: "utf8" },
        ).stdout,
      ) as Manifest[],
    )[0]?.metadata.name;
  const [first, second] = [
    nameIn("team", "prod-werft"),
    nameIn("team-prod", "werft"),
  ];
  if (first === undefined || first === second) {
    fail(`two installs share the node reader name ${first}`);
  }

  const small = render(["-f", ciDigests, "-f", smallNodeExample]);
  if (schedulerEnv(small).WORKER_MEMORY_MB !== "2048") {
    fail("the small-node example does not give workers 2048 MiB");
  }
  const exampleValues = JSON.stringify(
    Bun.YAML.parse(readFileSync(smallNodeExample, "utf8")),
  );
  if (exampleValues !== JSON.stringify({ worker: { memoryMb: 2048 } })) {
    fail(`the small-node example sets ${exampleValues}`);
  }

  const notes = notesOf([]);
  for (const line of [
    "worker.memoryMb: 4608 MiB per session",
    "sessions per node ~ node allocatable memory / 4608 MiB",
    "kubectl get nodes -o custom-columns=NODE:.metadata.name,ALLOCATABLE:.status.allocatable.memory",
    "wait_reason waiting_for_capacity",
    "scheduler.nodeCapacityCheck.enabled=true",
  ]) {
    if (!notes.includes(line)) fail(`NOTES lack "${line}"`);
  }
  const smallNotes = notesOf(["-f", smallNodeExample]);
  if (
    !smallNotes.includes("node allocatable memory / 2048 MiB") ||
    !smallNotes.includes("Below 4608 MiB")
  ) {
    fail(`NOTES do not follow worker.memoryMb: ${smallNotes}`);
  }
  return found;
}
errors.push(...checkWorkerMemorySizing());

/**
 * worker.memoryRequestMb and worker.priorityClasses reach the scheduler
 * alone, as env its Pods are made with; unset, the render is what it was
 * before either existed. The classes are the two the scheduler is told,
 * at or below the default priority 0 and preempting nothing.
 */
function checkWorkerRequestAndPriority(): string[] {
  const found: string[] = [];
  const fail = (message: string) =>
    found.push(`worker request and priority: ${message}`);
  const NAMES = [
    "EXECUTION_K8S_WORKER_MEMORY_REQUEST_MB",
    "EXECUTION_K8S_WORKER_PRIORITY_CLASS_PERSON",
    "EXECUTION_K8S_WORKER_PRIORITY_CLASS_BACKGROUND",
  ];
  const text = (args: string[]) => {
    const { ok, out } = helmTemplate(["-f", ciDigests, ...args]);
    if (!ok) throw new Error(`helm template ${args.join(" ")} failed:\n${out}`);
    return out;
  };
  const parse = (out: string) =>
    (Bun.YAML.parse(out) as (Manifest | null)[]).filter(
      (doc): doc is Manifest => doc !== null,
    );
  const carriers = (manifests: Manifest[]) =>
    manifests.flatMap((m) =>
      [podSpecOf(m) ?? m.spec?.template?.spec]
        .filter((spec) => spec !== undefined)
        .flatMap((spec) =>
          [...(spec.initContainers ?? []), ...(spec.containers ?? [])]
            .filter((c: Container) =>
              c.env?.some((e) => NAMES.includes(e.name)),
            )
            .map(
              (c: { name: string }) => `${m.kind}/${m.metadata.name}/${c.name}`,
            ),
        ),
    );
  const envOf = (manifests: Manifest[]) => {
    const scheduler = manifests.find(
      (m) =>
        m.kind === "Deployment" && m.metadata.name === "ap-werft-scheduler",
    );
    const env = scheduler
      ? (podSpecOf(scheduler).containers[0].env as EnvVar[])
      : [];
    return Object.fromEntries(
      env.filter((e) => NAMES.includes(e.name)).map((e) => [e.name, e.value]),
    );
  };
  const classesOf = (manifests: Manifest[]) =>
    manifests.filter((m) => m.kind === "PriorityClass");

  const off = text([]);
  if (
    NAMES.some((name) => off.includes(name)) ||
    off.includes("PriorityClass")
  ) {
    fail("unset, the render still names a request or a priority class");
  }
  if (
    text([
      "--set",
      "worker.memoryRequestMb=null",
      "--set",
      "worker.priorityClasses.enabled=false",
    ]) !== off
  ) {
    fail("null and false render other than leaving them unset");
  }

  const requested = text(["--set", "worker.memoryRequestMb=1536"]);
  const entry = `\n            - name: ${NAMES[0]}\n              value: "1536"`;
  if (!requested.includes(entry) || requested.replace(entry, "") !== off) {
    fail("a request differs by more than the scheduler's one entry");
  }
  if (
    JSON.stringify(carriers(parse(requested))) !==
    '["Deployment/ap-werft-scheduler/scheduler"]'
  ) {
    fail(`a request reaches ${JSON.stringify(carriers(parse(requested)))}`);
  }
  for (const edge of ["1", "4608"]) {
    const edged = envOf(
      parse(text(["--set", `worker.memoryRequestMb=${edge}`])),
    );
    if (edged[NAMES[0] as string] !== edge) {
      fail(
        `the request ${edge} is the edge of its range and renders as ${JSON.stringify(edged)}`,
      );
    }
  }

  const ranked = parse(text(["--set", "worker.priorityClasses.enabled=true"]));
  const env = envOf(ranked);
  const classes = classesOf(ranked);
  const byName = (name: string | undefined) =>
    classes.find((m) => m.metadata.name === name) as
      | (Manifest & {
          value?: number;
          preemptionPolicy?: string;
          globalDefault?: boolean;
        })
      | undefined;
  const person = byName(env[NAMES[1] as string]);
  const background = byName(env[NAMES[2] as string]);
  if (
    classes.length !== 2 ||
    person === undefined ||
    background === undefined ||
    !/^ap-werft-worker-person-[0-9a-f]{10}$/.test(person.metadata.name)
  ) {
    fail(
      `the scheduler is told ${JSON.stringify(env)}, not the two classes ${JSON.stringify(classes.map((m) => m.metadata.name))}`,
    );
  } else if (
    person.value !== 0 ||
    (background.value ?? 0) >= 0 ||
    [person, background].some(
      (m) => m.preemptionPolicy !== "Never" || m.globalDefault !== false,
    )
  ) {
    fail(
      `the classes are not person 0 over a lower background, both preempting nothing: ${JSON.stringify([person, background])}`,
    );
  }
  if (
    JSON.stringify(carriers(ranked)) !==
    '["Deployment/ap-werft-scheduler/scheduler"]'
  ) {
    fail(`priority classes reach ${JSON.stringify(carriers(ranked))}`);
  }

  const notes = notesOf(["--set", "worker.memoryRequestMb=1536"]);
  if (
    !notes.includes("worker.memoryRequestMb: 1536 MiB") ||
    !notes.includes("node allocatable memory / 1536 MiB")
  ) {
    fail(`NOTES do not follow worker.memoryRequestMb: ${notes}`);
  }
  return found;
}
errors.push(...checkWorkerRequestAndPriority());

// Cluster-scoped kinds a chart could render: a default install needs
// namespace permissions alone.
const CLUSTER_SCOPED_KINDS = new Set([
  "ClusterRole",
  "ClusterRoleBinding",
  "ValidatingAdmissionPolicy",
  "ValidatingAdmissionPolicyBinding",
  "ValidatingWebhookConfiguration",
  "MutatingWebhookConfiguration",
  "MutatingAdmissionPolicy",
  "MutatingAdmissionPolicyBinding",
  "CustomResourceDefinition",
  "Namespace",
  "Node",
  "PersistentVolume",
  "StorageClass",
  "PriorityClass",
  "IngressClass",
  "RuntimeClass",
  "CSIDriver",
  "APIService",
]);

function checkNoClusterScopedByDefault(): string[] {
  const found: string[] = [];
  const kinds = (args: string[]) =>
    render(["-f", ciDigests, ...args])
      .filter((m) => CLUSTER_SCOPED_KINDS.has(m.kind))
      .map((m) => `${m.kind}/${m.metadata.name}`);
  const plain = kinds([]);
  if (plain.length > 0) {
    found.push(
      `a default render has cluster-scoped objects: ${plain.join(", ")}`,
    );
  }
  // The node reader brings its own cluster-scoped objects, and only those.
  const reader = kinds(["--set", "scheduler.nodeCapacityCheck.enabled=true"]);
  if (reader.length !== 2) {
    found.push(
      `the node reader does not render its cluster-scoped objects alone: ${reader.join(", ")}`,
    );
  }
  return found;
}
errors.push(...checkNoClusterScopedByDefault());

// The api refuses a push that adds the address workers reach the proxy's
// credential routes at, so it must hold the one the scheduler hands them.
function checkWorkerProxyAddressShared(
  label: string,
  manifests: Manifest[],
): string[] {
  const valuesOf = (component: string) => {
    const workload = manifests.find(
      (m) => m.kind === "Deployment" && componentOf(m) === component,
    );
    const env: EnvVar[] =
      workload === undefined
        ? []
        : (podSpecOf(workload).containers[0].env ?? []);
    return [
      "EXECUTION_EGRESS_PROXY_URL",
      "EXECUTION_EGRESS_CREDENTIAL_PORT",
    ].map((name) => env.find((v) => v.name === name)?.value ?? null);
  };
  const api = valuesOf("api");
  const scheduler = valuesOf("scheduler");
  return scheduler.includes(null) ||
    JSON.stringify(api) !== JSON.stringify(scheduler)
    ? [
        `${label}: the api's worker proxy address ${JSON.stringify(api)} is not the scheduler's ${JSON.stringify(scheduler)}`,
      ]
    : [];
}

const runtimeOff = render([
  "-f",
  ciDigests,
  "--set",
  "conversationRuntime.enabled=false",
]);
errors.push(
  ...checkConversationRuntime(
    "the conversation runtime is on unless turned off",
    render(["-f", ciDigests]),
    true,
  ),
  ...checkWorkerProxyAddressShared("default", render(["-f", ciDigests])),
  ...checkConversationRuntime("conversation runtime off", runtimeOff, false),
  ...check("conversation runtime off", runtimeOff, true),
);
// With no Claude worker image the runtime is left out and the notes say why.
{
  const label =
    "with no Claude worker image the runtime is left out and the notes say why";
  const args = [
    "-f",
    ciDigests,
    ...listInstead([listedWorker({ retracted: true })]),
  ];
  errors.push(...checkConversationRuntime(label, render(args), false));
  if (!notesOf(args).includes("Left out: there is no Claude worker image")) {
    errors.push(`${label}: the NOTES do not say why it is left out`);
  }
}
// From a list it runs the newest Claude image that is not retracted.
{
  const listed = render([
    "-f",
    ciDigests,
    "--set",
    "conversationRuntime.enabled=true",
    ...listInstead([
      listedWorker({
        digest: `sha256:${"9".repeat(64)}`,
        releasedAt: "2026-11-11T00:00:00Z",
        retracted: true,
      }),
      listedWorker(),
      listedWorker({
        repository: "reg/older",
        digest: `sha256:${"e".repeat(64)}`,
        releasedAt: "2026-11-01T00:00:00Z",
      }),
    ]),
  ]);
  const image = listed
    .filter(
      (m) =>
        m.kind === "Deployment" &&
        m.metadata.labels?.["app.kubernetes.io/component"] ===
          "conversation-runtime",
    )
    .map((m) => podSpecOf(m).containers[0].image);
  const expected = `reg/worker@sha256:${"5".repeat(64)}`;
  if (JSON.stringify(image) !== JSON.stringify([expected])) {
    errors.push(
      `conversation runtime from an image list: runs ${JSON.stringify(image)}, not ${expected}`,
    );
  }
}

/** A rollout keeps every api Pod up; NOTES warn of an install with one. */
function checkApiRollout(): string[] {
  const found: string[] = [];
  const fail = (message: string) => found.push(`api rollout: ${message}`);
  const autoscaled = ["--set", "api.autoscaling.enabled=true"];
  const single = ["--set", "api.replicas=1"];
  // Each with the most api Pods it may run, which its pool is sized by.
  for (const [args, most] of [
    [[], "2"],
    [[...autoscaled, "--set", "api.autoscaling.maxReplicas=7"], "7"],
    [single, "1"],
  ] as const) {
    const api = render(["-f", ciDigests, ...args]).find(
      (m) => m.kind === "Deployment" && m.metadata.name === "ap-werft-api",
    );
    const told = api?.spec.template.spec.containers[0].env.find(
      (entry: { name: string }) => entry.name === "API_MAX_REPLICAS",
    )?.value;
    if (told !== most) {
      fail(`${args.join(" ")} tells the api of ${told} replicas, not ${most}`);
    }
    const strategy = api?.spec.strategy;
    if (
      strategy?.type !== "RollingUpdate" ||
      strategy.rollingUpdate?.maxUnavailable !== 0 ||
      strategy.rollingUpdate?.maxSurge !== 1
    ) {
      fail(`${args.join(" ")} gives the api ${JSON.stringify(strategy)}`);
    }
  }
  const WARNING = "while that one Pod restarts";
  if (!notesOf(single).includes(WARNING)) {
    fail("NOTES do not warn of a single api Pod");
  }
  for (const args of [[], [...single, ...autoscaled]]) {
    if (notesOf(args).includes(WARNING)) {
      fail(`NOTES warn of a single api Pod with "${args.join(" ")}"`);
    }
  }
  return found;
}
errors.push(...checkApiRollout());

function checkConversationRuntimeReplicas(): string[] {
  const found: string[] = [];
  const NAME = "ap-werft-conversation-runtime";
  const of = (replicas?: number) => {
    const manifests = render([
      "-f",
      ciDigests,
      ...(replicas === undefined
        ? []
        : ["--set", `conversationRuntime.replicas=${replicas}`]),
    ]).filter((m) => m.metadata.name === NAME);
    const spec = manifests.find((m) => m.kind === "Deployment")?.spec;
    return {
      spec,
      spread: (spec?.template.spec.topologySpreadConstraints ?? []).map(
        (c: {
          topologyKey: string;
          labelSelector: { matchLabels: Record<string, string> };
        }) =>
          `${c.topologyKey} ${c.labelSelector.matchLabels["app.kubernetes.io/component"]}`,
      ),
      budgets: manifests
        .filter((m) => m.kind === "PodDisruptionBudget")
        .map((m) => [
          m.spec.maxUnavailable,
          m.spec.selector.matchLabels["app.kubernetes.io/component"],
        ]),
    };
  };
  const one = of();
  const two = of(2);
  const three = of(3);
  if (one.spec?.replicas !== 1 || three.spec?.replicas !== 3) {
    found.push(
      `conversation runtime replicas: one by default, the value when set: got ${one.spec?.replicas} and ${three.spec?.replicas}`,
    );
  }
  for (const { spec } of [one, two]) {
    const strategy = spec?.strategy;
    if (
      strategy?.type !== "RollingUpdate" ||
      strategy.rollingUpdate?.maxSurge !== 0 ||
      strategy.rollingUpdate?.maxUnavailable !== 1
    ) {
      found.push(
        `the conversation runtime rolls one at a time, never one more than asked: ${JSON.stringify(strategy)}`,
      );
    }
  }
  const got = JSON.stringify([
    one.spread,
    one.budgets,
    two.spread,
    two.budgets,
  ]);
  const want = JSON.stringify([
    [],
    [],
    [
      "topology.kubernetes.io/zone conversation-runtime",
      "kubernetes.io/hostname conversation-runtime",
    ],
    [[1, "conversation-runtime"]],
  ]);
  if (got !== want) {
    found.push(
      `two conversation runtimes are spread over nodes and drained one at a time: ${got}`,
    );
  }
  return found;
}
errors.push(...checkConversationRuntimeReplicas());

/**
 * worker.lowestIsolation reaches the api and the scheduler alone, as the same
 * entry; reduced renders as if unset. A level whose runtime is not named still
 * renders, and NOTES warn of it.
 */
function checkWorkerLowestIsolation(): string[] {
  const found: string[] = [];
  const fail = (message: string) =>
    found.push(`worker lowest level: ${message}`);
  const NAME = "EXECUTION_WORKER_LOWEST_ISOLATION";
  const base = ["-f", ciDigests, "--set", "conversationRuntime.enabled=true"];
  const plain = helmTemplate(base);
  const reduced = helmTemplate([
    ...base,
    "--set",
    "worker.lowestIsolation=reduced",
  ]);
  if (!plain.ok || !reduced.ok || plain.out !== reduced.out) {
    fail("reduced renders other than leaving it unset");
  }
  const empty = helmTemplate([
    ...base,
    "--set-string",
    "worker.lowestIsolation=",
  ]);
  if (!empty.ok || empty.out !== plain.out) {
    fail("an empty value renders other than leaving it unset");
  }
  if (plain.out.includes(NAME)) fail(`unset, the render names ${NAME}`);
  for (const level of ["standard", "highest"]) {
    const carriers = render([
      ...base,
      "--set",
      `worker.lowestIsolation=${level}`,
    ]).flatMap((m) =>
      [podSpecOf(m)]
        .filter((spec) => spec !== undefined)
        .flatMap((spec) =>
          [...(spec.initContainers ?? []), ...(spec.containers ?? [])]
            .filter((c) =>
              ((c.env ?? []) as EnvVar[]).some(
                (e) => e.name === NAME && e.value === level,
              ),
            )
            .map((c) => `${m.kind}/${m.metadata.name}/${c.name}`),
        ),
    );
    if (
      JSON.stringify(carriers) !==
      JSON.stringify([
        "Deployment/ap-werft-api/api",
        "Deployment/ap-werft-scheduler/scheduler",
      ])
    ) {
      fail(
        `${level} reaches ${JSON.stringify(carriers)}, not the api and the scheduler alone`,
      );
    }
  }
  const WARNING = "Lowest worker level";
  const warned: [string[], boolean][] = [
    [[], false],
    [["--set", "worker.lowestIsolation=standard"], true],
    [
      [
        "--set",
        "worker.lowestIsolation=standard",
        "--set",
        "worker.runtimeClassName=gvisor",
      ],
      false,
    ],
    [
      [
        "--set",
        "worker.lowestIsolation=highest",
        "--set",
        "worker.runtimeClassName=gvisor",
      ],
      true,
    ],
    [
      [
        "--set",
        "worker.lowestIsolation=highest",
        "--set",
        "worker.vm.runtimeClassName=werft-vm-standin",
      ],
      false,
    ],
  ];
  for (const [args, expected] of warned) {
    if (notesOf(args).includes(WARNING) !== expected) {
      fail(
        `NOTES ${expected ? "do not warn" : "warn"} of the lowest level with "${args.join(" ")}"`,
      );
    }
  }
  return found;
}
errors.push(...checkWorkerLowestIsolation());

/**
 * The api's autoscaler, the api and proxy disruption budgets and their
 * spread. Each value off renders what the chart rendered before it existed;
 * each one on adds its own object or field to its own workload and nothing
 * else; the aws example turns all of them on.
 */
function checkAvailability(): string[] {
  const found: string[] = [];
  const fail = (message: string) => found.push(`availability: ${message}`);
  const API = "ap-werft-api";
  const PROXY = "ap-werft-egress-proxy";
  const OPTIONS: [string, string[]][] = [
    ["api.autoscaling", [`hpa/${API}`, `no-replicas/${API}`]],
    ["api.podDisruptionBudget", [`pdb/${API}`]],
    ["api.topologySpread", [`spread/${API}`]],
    ["egressProxy.podDisruptionBudget", [`pdb/${PROXY}`]],
    ["egressProxy.topologySpread", [`spread/${PROXY}`]],
  ];
  // Every optional workload on, so a workload the values must not reach renders.
  const every = [
    "-f",
    ciDigests,
    ...[
      "worker.prePull.enabled=true",
      "metrics.enabled=true",
      "api.metrics.enabled=true",
      "conversationRuntime.enabled=true",
    ].flatMap((value) => ["--set", value]),
  ];
  const on = (...options: string[]) => [
    ...every,
    ...options.flatMap((option) => ["--set", `${option}.enabled=true`]),
  ];
  const deployments = (manifests: Manifest[]) =>
    new Map(
      manifests
        .filter((m) => m.kind === "Deployment")
        .map((m) => [m.metadata.name, m]),
    );
  const features = (manifests: Manifest[]) => {
    const workloads = deployments(manifests);
    const selectorOf = (name: string) =>
      JSON.stringify(workloads.get(name)?.spec.selector.matchLabels);
    const tags: string[] = [];
    for (const m of manifests) {
      if (m.kind === "HorizontalPodAutoscaler") {
        const target = m.spec.scaleTargetRef;
        if (target.kind !== "Deployment" || !workloads.has(target.name)) {
          fail(`${m.metadata.name} scales ${JSON.stringify(target)}`);
        }
        tags.push(`hpa/${target.name}`);
      }
      if (m.kind === "PodDisruptionBudget") {
        const selected = [...workloads.keys()].filter(
          (name) =>
            selectorOf(name) === JSON.stringify(m.spec.selector.matchLabels),
        );
        if (selected.length !== 1) {
          fail(`${m.metadata.name} selects ${JSON.stringify(selected)}`);
        }
        tags.push(...selected.map((name) => `pdb/${name}`));
      }
    }
    for (const [name, m] of workloads) {
      if (!("replicas" in m.spec)) tags.push(`no-replicas/${name}`);
      const spread = podSpecOf(m).topologySpreadConstraints;
      if (spread === undefined) continue;
      tags.push(`spread/${name}`);
      const want = [
        "topology.kubernetes.io/zone",
        "kubernetes.io/hostname",
      ].map((topologyKey) => ({
        maxSkew: 1,
        topologyKey,
        whenUnsatisfiable: "ScheduleAnyway",
        labelSelector: { matchLabels: m.spec.selector.matchLabels },
      }));
      if (JSON.stringify(spread) !== JSON.stringify(want)) {
        fail(`${name} spreads by ${JSON.stringify(spread)}`);
      }
    }
    return tags.sort();
  };
  const text = (args: string[]) => {
    const { ok, out } = helmTemplate(args);
    if (!ok) throw new Error(`helm template ${args.join(" ")} failed:\n${out}`);
    return out;
  };
  const parse = (out: string) =>
    (Bun.YAML.parse(out) as (Manifest | null)[]).filter(
      (doc): doc is Manifest => doc !== null,
    );

  const off = text(every);
  for (const [option] of OPTIONS) {
    if (text([...every, "--set", `${option}.enabled=false`]) !== off) {
      fail(`${option}.enabled=false renders other than the default`);
    }
  }
  const offFeatures = features(parse(off));
  if (offFeatures.length > 0) fail(`off, the render has ${offFeatures}`);
  if (deployments(parse(off)).get(API)?.spec.replicas !== 2) {
    fail("off, the api Deployment does not hold api.replicas");
  }
  for (const [option, want] of OPTIONS) {
    const got = features(render(on(option)));
    if (JSON.stringify(got) !== JSON.stringify(want.toSorted())) {
      fail(`${option} alone renders ${got}, not ${want}`);
    }
  }

  const all = render(on(...OPTIONS.map(([option]) => option)));
  const hpa = all.find((m) => m.kind === "HorizontalPodAutoscaler");
  const scaling = JSON.stringify(hpa?.spec ?? null);
  const wantScaling = JSON.stringify({
    scaleTargetRef: { apiVersion: "apps/v1", kind: "Deployment", name: API },
    minReplicas: 2,
    maxReplicas: 4,
    metrics: [
      {
        type: "Resource",
        resource: {
          name: "cpu",
          target: { type: "Utilization", averageUtilization: 70 },
        },
      },
    ],
  });
  if (scaling !== wantScaling) fail(`the api autoscaler is ${scaling}`);
  const budgets = all
    .filter((m) => m.kind === "PodDisruptionBudget")
    .map((m) => m.spec.maxUnavailable);
  if (JSON.stringify(budgets) !== "[1,1]") {
    fail(`the disruption budgets allow ${JSON.stringify(budgets)}`);
  }
  // Distinct values, so a budget that ignores its own value or reads the
  // other component's shows.
  const raised = render([
    ...on("api.podDisruptionBudget", "egressProxy.podDisruptionBudget"),
    "--set",
    "api.podDisruptionBudget.maxUnavailable=2",
    "--set",
    "egressProxy.podDisruptionBudget.maxUnavailable=3",
  ])
    .filter((m) => m.kind === "PodDisruptionBudget")
    .map((m) => [
      m.spec.selector.matchLabels["app.kubernetes.io/component"],
      m.spec.maxUnavailable,
    ])
    .sort();
  if (JSON.stringify(raised) !== '[["api",2],["egress-proxy",3]]') {
    fail(`raised, the disruption budgets allow ${JSON.stringify(raised)}`);
  }
  // Beside the worker's budget, each selects its own component only.
  const beside = render([
    ...on(...OPTIONS.map(([option]) => option)),
    "--set",
    "scheduler.workerDisruptionBudget.enabled=true",
  ])
    .filter((m) => m.kind === "PodDisruptionBudget")
    .map((m) => m.spec.selector.matchLabels["app.kubernetes.io/component"])
    .sort();
  if (JSON.stringify(beside) !== '["api","egress-proxy","worker"]') {
    fail(`with the worker's budget on, the budgets select ${beside}`);
  }
  // All on, the rest of the render is the render with all off.
  const stripped = all
    .filter(
      (m) =>
        m.kind !== "HorizontalPodAutoscaler" &&
        m.kind !== "PodDisruptionBudget",
    )
    .map((m) => {
      if (m.kind !== "Deployment") return m;
      const copy = structuredClone(m);
      delete podSpecOf(copy).topologySpreadConstraints;
      if (copy.metadata.name === API) {
        copy.spec.replicas = 2;
        for (const entry of podSpecOf(copy).containers[0].env) {
          if (entry.name === "API_MAX_REPLICAS") entry.value = "2";
        }
      }
      return copy;
    });
  if (
    JSON.stringify(sortedDeep(stripped)) !==
    JSON.stringify(sortedDeep(parse(off)))
  ) {
    fail("all on, the render differs by more than their own objects");
  }

  const aws = features(awsRender());
  const allTags = OPTIONS.flatMap(([, tags]) => tags).sort();
  if (JSON.stringify(aws) !== JSON.stringify(allTags)) {
    fail(`the aws example renders ${aws}, not ${allTags}`);
  }
  return found;
}
errors.push(...checkAvailability());

/**
 * The api Pod holds the stop signal back with a preStop sleep so the Service
 * stops sending it connections before it closes its listener, and its grace
 * period covers that sleep, the drain and the close (shutdown.ts).
 */
function checkApiStop(): string[] {
  const found: string[] = [];
  const fail = (message: string) => found.push(`api stop: ${message}`);
  const api = render(["-f", ciDigests]).find(
    (m) => m.kind === "Deployment" && m.metadata.name === "ap-werft-api",
  );
  if (api === undefined) return [...found, "api stop: no api Deployment"];
  const pod = podSpecOf(api);
  const preStop = pod.containers.find((c: { name: string }) => c.name === "api")
    ?.lifecycle?.preStop?.exec?.command;
  const slept = Number(preStop?.[1]);
  if (
    preStop?.length !== 2 ||
    preStop[0] !== "sleep" ||
    !Number.isInteger(slept) ||
    slept !== PRE_STOP_SECONDS
  ) {
    fail(
      `the api container's preStop is ${JSON.stringify(preStop)}, not sleep ${PRE_STOP_SECONDS}`,
    );
  }
  const need =
    PRE_STOP_SECONDS +
    (SHUTDOWN_FAREWELL_MS + SHUTDOWN_DRAIN_MS + SHUTDOWN_CLOSE_MS) / 1000;
  const grace = pod.terminationGracePeriodSeconds;
  if (grace !== API_GRACE_SECONDS) {
    fail(`terminationGracePeriodSeconds is ${grace}, not ${API_GRACE_SECONDS}`);
  }
  if (!(need <= grace)) {
    fail(`preStop and shutdown need ${need}s, the grace period is ${grace}s`);
  }
  return found;
}
errors.push(...checkApiStop());

/** A stopping egress proxy is given longer than it waits for its calls. */
function checkEgressProxyStop(): string[] {
  const proxy = render(["-f", ciDigests]).find(
    (m) => m.kind === "Deployment" && componentOf(m) === "egress-proxy",
  );
  if (proxy === undefined) return ["egress proxy stop: no Deployment"];
  const pod = podSpecOf(proxy);
  const preStop = pod.containers[0].lifecycle?.preStop?.exec?.command;
  const grace = pod.terminationGracePeriodSeconds;
  const need =
    PRE_STOP_SECONDS + DEFAULT_DRAIN_CAP_MS / 1000 + PROXY_REPORT_SECONDS;
  const found: string[] = [];
  const job = render(["-f", ciDigests]).find(
    (m) => m.kind === "Job" && componentOf(m) === CUT_TURN_RETRY_SINCE,
  );
  const args: string[] =
    job === undefined ? [] : podSpecOf(job).containers[0].args;
  const waited = Number(args[args.indexOf("--grace-seconds") + 1]);
  const wait = Number(args[args.indexOf("--wait-seconds") + 1]);
  // Helm waits its --timeout on a hook, five minutes unless one is given.
  if (waited !== grace || !(wait + waited < HELM_DEFAULT_TIMEOUT_SECONDS)) {
    found.push(
      `egress proxy stop: the cut-turn-retry-since hook waits ${wait} s and ${waited} s of grace, not the proxy's ${grace} within ${HELM_DEFAULT_TIMEOUT_SECONDS} s`,
    );
  }
  if (JSON.stringify(preStop) !== `["sleep","${PRE_STOP_SECONDS}"]`) {
    found.push(
      `egress proxy stop: the preStop is ${JSON.stringify(preStop)}, not sleep ${PRE_STOP_SECONDS}`,
    );
  }
  if (grace !== EGRESS_PROXY_GRACE_SECONDS || !(need < grace)) {
    found.push(
      `egress proxy stop: the grace period is ${grace}s, not ${EGRESS_PROXY_GRACE_SECONDS}s above the ${need}s the stop takes`,
    );
  }
  return found;
}
errors.push(...checkEgressProxyStop());

/**
 * The api's grace period is one value: the cut-turn-retry-since hook waits it
 * out and its Job's deadline adds it to the wait, so a value other than the
 * default must move all three together.
 */
function checkApiGraceFollowers(): string[] {
  const found: string[] = [];
  const fail = (message: string) => found.push(`api grace: ${message}`);
  // Above every other component's grace, so the hook's longest grace is the api's.
  const probe = EGRESS_PROXY_GRACE_SECONDS + 20;
  const manifests = render([
    "-f",
    ciDigests,
    "--set",
    `api.terminationGracePeriodSeconds=${probe}`,
  ]);
  const api = manifests.find(
    (m) => m.kind === "Deployment" && m.metadata.name === "ap-werft-api",
  );
  const job = manifests.find(
    (m) => m.kind === "Job" && componentOf(m) === CUT_TURN_RETRY_SINCE,
  );
  if (api === undefined || job === undefined) {
    return [...found, "api grace: no api Deployment or cut-turn Job"];
  }
  const grace = podSpecOf(api).terminationGracePeriodSeconds;
  const args: string[] = podSpecOf(job).containers[0].args;
  const waited = args[args.indexOf("--grace-seconds") + 1];
  const wait = Number(args[args.indexOf("--wait-seconds") + 1]);
  const deadline = job.spec.activeDeadlineSeconds;
  if (grace !== probe) fail(`the api grace is ${grace}, not ${probe}`);
  if (waited !== String(probe)) {
    fail(`the hook waits ${waited} s of grace, not ${probe}`);
  }
  if (deadline !== wait + probe + 60) {
    fail(`the hook Job's deadline is ${deadline}, not ${wait} + ${probe} + 60`);
  }
  return found;
}
errors.push(...checkApiGraceFollowers());

// The test dependency examples a chart-only reader applies (examples/): the
// package carries them, the LocalStack init script is the bundle's, the
// images are kind's, and the values follow the chart's own defaults.
function checkTestExamples(): string[] {
  const found: string[] = [];
  const fail = (message: string) => found.push(`test examples: ${message}`);
  const deps = "examples/test-deps.yaml";
  const values = "examples/values-test.yaml";
  for (const file of [deps, values]) {
    if (packagedFile(file) !== readFileSync(join(chart, file), "utf8")) {
      fail(`the package's ${file} is not the chart's`);
    }
  }
  const objects = Bun.YAML.parse(
    readFileSync(join(chart, deps), "utf8"),
  ) as (Manifest & { data?: Record<string, string> })[];
  const init = objects.find((o) => o.kind === "ConfigMap")?.data?.[
    "10-create-resources.sh"
  ];
  if (
    init !==
    readFileSync(
      join(dir, "../../infra/localstack/init/10-create-resources.sh"),
      "utf8",
    )
  ) {
    fail(
      "the localstack-init script is not infra/localstack/init/10-create-resources.sh",
    );
  }
  const images = (docs: unknown[]) =>
    (docs as Manifest[])
      .filter((m) => m?.kind === "Deployment")
      .map((m) => podSpecOf(m).containers[0].image)
      .sort();
  const kind = Bun.YAML.parse(
    readFileSync(join(dir, "../kind/deps.yaml"), "utf8"),
  ) as unknown[];
  if (JSON.stringify(images(objects)) !== JSON.stringify(images(kind))) {
    fail(
      `images ${images(objects)} are not deploy/kind/deps.yaml's ${images(kind)}`,
    );
  }
  const defaults = Bun.YAML.parse(
    readFileSync(join(chart, "values.yaml"), "utf8"),
  ) as {
    config: {
      aws: { region: string };
      checkpoints: { bucket: string };
    };
  };
  const example = Bun.YAML.parse(
    readFileSync(join(chart, values), "utf8"),
  ) as typeof defaults;
  const localstack = objects.find(
    (o) => o.kind === "Deployment" && o.metadata.name === "localstack",
  );
  const region = (
    localstack ? (podSpecOf(localstack).containers[0].env as EnvVar[]) : []
  ).find((e) => e.name === "AWS_DEFAULT_REGION")?.value;
  if (region !== defaults.config.aws.region) {
    fail(
      `LocalStack makes the bucket in ${region}, the chart reads ${defaults.config.aws.region}`,
    );
  }
  // Every bucket the init script and the readiness probe name is the one the
  // values hand the api.
  const named = [
    init ?? "",
    JSON.stringify(
      podSpecOf(localstack ?? objects[0]).containers[0].readinessProbe,
    ),
  ].flatMap((text) => [...text.matchAll(/--bucket (\S+)/g)].map((m) => m[1]));
  const bucket = example.config.checkpoints.bucket;
  if (named.length === 0 || named.some((name) => name !== bucket)) {
    fail(
      `values-test.yaml names ${bucket}, LocalStack names ${[...new Set(named)]}`,
    );
  }
  try {
    found.push(
      ...check(
        "test example",
        render(["-f", ciDigests, "-f", join(chart, values)]),
        true,
      ),
    );
  } catch (error) {
    fail(String(error));
  }
  return found;
}
errors.push(...checkTestExamples());
errors.push(...(await checkWorkerNamespace(chart, ciDigests)));
errors.push(...(await checkWorkerDocker(chart, ciDigests)));
// The isolation check's hook, in a worker namespace of its own, mounts a token
// and so is held to the same Pod rules as the other workloads.
errors.push(
  ...check(
    "worker namespace of its own",
    render(["-f", ciDigests, "--set", "worker.namespace.name=werft-workers"]),
    true,
    false,
    true,
  ),
);

const leftOut = skipped.map((what) => `render-check: SKIPPED ${what}`);
if (errors.length > 0) {
  console.error([...errors, ...leftOut].join("\n"));
  process.exit(1);
}
console.log(
  `render-check: default and aws example renders pass, a package renders with its own values, scheduler off and on, workspace storage declaration unset/false/true, slack off, metrics on, worker images (one, current runtime, two, a list) alike on api, slack and scheduler, the upgrade check ahead of migrate, the conversation runtime off and on, the worker pre-pull off and on, the worker runtime class and the highest-level class unset and set (api, conversation runtime, scheduler and the isolation checks alone, a second check for the highest, the conversation runtime under the standard class and never the highest; spaces and null read as unset, a number as its name, one name for both, a name no Kubernetes object may have and worker.vm as a text refused; ${RUNTIME_CLASS_NAME_CASES.length * 2} renders of ${RUNTIME_CLASS_NAME_CASES.length} texts in either slot read as the scheduler's config test reads them), the worker user namespace off and on (the same two alone), worker memory sizing (NOTES, small-node example, node reader off and on), the worker memory request and priority classes unset and set (the scheduler alone, NOTES); ${MUST_FAIL.length} bad inputs, an internet-facing ALB, ${CONSOLE_BREAKS.length} broken console Ingresses refused; the console Ingress on and off; the test dependency examples; the api autoscaler, api and proxy disruption budgets and spread off (as before) and on; the api rollout keeping every Pod up (NOTES warn of a single one), the api preStop sleep inside its grace period, the hook's wait and deadline following it; the worker namespace against a fake cluster (new install, upgrades, a move and its end, pull Secrets, the isolation check there reading the addresses its hook hands over (a Role for one ConfigMap by get and patch, hook order, a 50-character fullname), its Pod no worker, the release namespace's pod-security labels copied under worker.namespace.podSecurity or, unread, said to be missing); docker sessions off and on (a namespace of its own under two admission policies, turned off, renamed, refusals); the isolation check hook (worker labels, placement and runtime, outside the worker budget, kept until the next one, after cut-turn-retry-since, only with the scheduler, in NOTES, taking a handoff in a worker namespace of its own and nowhere else), the worker policy's egress proxy peer selecting the release namespace alone, and runs of its script (blank, padded and junk handoff values, a Pod that takes every connection too); the service mesh opt-out (rendered with a worker namespace and a highest-level class set, so every conditional Pod template shows up: the Pod templates of the egress proxy, conversation runtime, isolation checks, the check's hand-over Job, hooks, CronJobs and pre-pull carry both labels as strings, the api, scheduler, reconciler, Slack and metrics Pods neither, a Pod template of any other component refused, no selector naming them)`,
);
if (leftOut.length > 0) console.log(leftOut.join("\n"));
