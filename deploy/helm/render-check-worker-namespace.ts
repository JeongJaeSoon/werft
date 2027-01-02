// worker.namespace against a cluster of the test's making (kube-api.ts):
// a new install gets a namespace of its own; an install from before the
// setting, or one rendered where lookup reads nothing, keeps its workers in
// the release namespace; an upgrade keeps what its scheduler uses; a move
// keeps the scheduler's hold on the old namespace while anything of the
// installation is left there, and lets go once it is empty.

import { spawnSync } from "node:child_process";

import {
  type FakeObject,
  helmTemplateAgainst,
} from "../../packages/testkit/src/fakes/kube-api.ts";
import { withDeployedApi } from "./render-check-worker-pods.ts";

type Rendered = {
  apiVersion: string;
  kind: string;
  metadata: {
    name: string;
    namespace?: string;
    annotations?: Record<string, string>;
    labels?: Record<string, string>;
  };
  // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
  spec?: any;
  rules?: unknown;
  roleRef?: unknown;
  subjects?: { kind: string; name: string; namespace?: string }[];
  data?: unknown;
  automountServiceAccountToken?: boolean;
};

const POD_SECURITY = "pod-security.kubernetes.io/";

/** What the render and NOTES say where the release namespace was not read. */
export const POD_SECURITY_UNREAD =
  "The release namespace was not read, so no pod-security.kubernetes.io label of it is on the worker namespace";

const RELEASE = "werft";
const SEPARATE = "werft-workers";
const INSTALLATION = "local";
const SCHEDULER = "ap-werft-scheduler";
const ISOLATION_CHECK = "ap-werft-isolation-check";
const TARGETS_COMPONENT = "isolation-check-targets";

/** What the isolation check said, before an address was handed over, where it had none to dial. */
export const NOT_JUDGED = "Not judged yet";

/** The release's Services as the cluster gave them ClusterIPs (the render reads none). */
const SERVICES: Record<string, string> = {
  "ap-werft-api": "10.96.0.30",
  "ap-werft-api-authorizer": "10.96.0.31",
  "ap-werft-api-internal": "10.96.0.32",
  "ap-werft-egress-proxy": "10.96.0.28",
};
const services: FakeObject[] = Object.entries(SERVICES).map(([name, ip]) => ({
  apiVersion: "v1",
  kind: "Service",
  metadata: { name, namespace: RELEASE },
  spec: { clusterIP: ip },
}));

/** A Pod with the worker labels: a launch's when `launched`, else the isolation check's. */
function workerPod(namespace: string, launched: boolean): FakeObject {
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      labels: {
        "app.kubernetes.io/component": "worker",
        "app.kubernetes.io/part-of": "werft",
        "werft.installation": INSTALLATION,
        ...(launched
          ? { "werft.session-execution-id": crypto.randomUUID() }
          : {}),
      },
      name: launched
        ? `werft-worker-${crypto.randomUUID()}`
        : `${ISOLATION_CHECK}-${crypto.randomUUID().slice(0, 5)}`,
      namespace,
    },
  };
}

const defaultAccount: FakeObject = {
  apiVersion: "v1",
  kind: "ServiceAccount",
  metadata: { name: "default", namespace: RELEASE },
};

/** The release namespace, under restricted as an operator may have put it. */
const restrictedRelease: FakeObject = {
  apiVersion: "v1",
  kind: "Namespace",
  metadata: {
    labels: {
      "kubernetes.io/metadata.name": RELEASE,
      [`${POD_SECURITY}enforce`]: "restricted",
      [`${POD_SECURITY}enforce-version`]: "latest",
      // Labels that are not Pod Security ones, one a look-alike of the prefix.
      "pod-security.example.com/owner": "platform",
      team: "platform",
    },
    name: RELEASE,
  },
};

/** The scheduler as an earlier release deployed it, with these variables. */
function deployedScheduler(env: Record<string, string>): FakeObject {
  return {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: SCHEDULER, namespace: RELEASE },
    spec: {
      template: {
        spec: {
          containers: [
            {
              env: [
                { name: "WORKER_IMAGE", value: "worker@sha256:0" },
                ...Object.entries(env).map(([name, value]) => ({
                  name,
                  value,
                })),
              ],
              name: "scheduler",
            },
          ],
        },
      },
    },
  };
}

function ownWorkspace(namespace: string): FakeObject {
  return {
    apiVersion: "v1",
    kind: "PersistentVolumeClaim",
    metadata: {
      labels: {
        "app.kubernetes.io/component": "workspace",
        "app.kubernetes.io/part-of": "werft",
        "werft.installation": INSTALLATION,
      },
      name: `werft-ws-${INSTALLATION}-${crypto.randomUUID()}`,
      namespace,
    },
  };
}

function parse(out: string): Rendered[] {
  return (Bun.YAML.parse(out) as (Rendered | null)[]).filter(
    (doc): doc is Rendered => doc !== null,
  );
}

/** What the scheduler is told, and where the chart puts the worker side. */
function workerSideOf(manifests: Rendered[]) {
  const scheduler = manifests.find(
    (m) => m.kind === "Deployment" && m.metadata.name === SCHEDULER,
  );
  const env: { name: string; value?: string }[] =
    scheduler?.spec.template.spec.containers[0].env ?? [];
  const value = (name: string) => env.find((e) => e.name === name)?.value;
  const where = (kind: string, name: string) =>
    manifests
      .filter((m) => m.kind === kind && m.metadata.name === name)
      .map((m) => m.metadata.namespace ?? RELEASE)
      .sort();
  return {
    current: value("EXECUTION_K8S_NAMESPACE"),
    namespaces: manifests
      .filter((m) => m.kind === "Namespace")
      .map((m) => ({
        keep: m.metadata.annotations?.["helm.sh/resource-policy"],
        name: m.metadata.name,
      })),
    // The pod-security.kubernetes.io/* labels of each Namespace, by mode.
    podSecurity: manifests
      .filter((m) => m.kind === "Namespace")
      .map((m) =>
        Object.fromEntries(
          Object.entries(m.metadata.labels ?? {})
            .filter(([key]) => key.startsWith(POD_SECURITY))
            .map(([key, level]) => [key.slice(POD_SECURITY.length), level]),
        ),
      ),
    // Where the scheduler may patch a Pod: a warm worker's, given a session.
    patchesPods: manifests
      .filter(
        (m) =>
          m.kind === "Role" &&
          m.metadata.name === SCHEDULER &&
          m.rules.some(
            (rule: { resources: string[]; verbs: string[] }) =>
              rule.resources.includes("pods") && rule.verbs.includes("patch"),
          ),
      )
      .map((m) => m.metadata.namespace ?? RELEASE),
    policies: where("NetworkPolicy", "ap-werft-worker"),
    previous: value("EXECUTION_K8S_PREVIOUS_NAMESPACE"),
    roles: where("Role", SCHEDULER),
    serviceAccounts: where("ServiceAccount", "ap-werft-worker"),
  };
}

/**
 * `<namespace>/<name>` of each chart ServiceAccount a Pod template names with
 * none of that name rendered in its namespace: the Pods would never start.
 */
function podAccountsMissing(manifests: Rendered[]): string[] {
  const accounts = new Set(
    manifests
      .filter((m) => m.kind === "ServiceAccount")
      .map((m) => `${m.metadata.namespace ?? RELEASE}/${m.metadata.name}`),
  );
  return manifests.flatMap((m) => {
    const pod =
      m.kind === "CronJob"
        ? m.spec?.jobTemplate?.spec?.template?.spec
        : m.spec?.template?.spec;
    const name: string | undefined = pod?.serviceAccountName;
    if (name === undefined || !name.startsWith("ap-werft-")) return [];
    const key = `${m.metadata.namespace ?? RELEASE}/${name}`;
    return accounts.has(key) ? [] : [`${m.kind}/${m.metadata.name} ${key}`];
  });
}

/** Each worker peer of a policy, as `<namespace selected or "same">`. */
function workerPeersOf(manifests: Rendered[], policy: string): string[] {
  const found = manifests.find(
    (m) => m.kind === "NetworkPolicy" && m.metadata.name === policy,
  );
  return (found?.spec.ingress ?? []).flatMap(
    (rule: { from?: Record<string, unknown>[] }) =>
      (rule.from ?? [])
        .filter(
          (peer) =>
            (peer.podSelector as { matchLabels?: Record<string, string> })
              ?.matchLabels?.["app.kubernetes.io/component"] === "worker",
        )
        .map(
          (peer) =>
            (
              peer.namespaceSelector as
                | { matchLabels: Record<string, string> }
                | undefined
            )?.matchLabels["kubernetes.io/metadata.name"] ?? "same",
        ),
  );
}

type Env = { name: string; value?: string; valueFrom?: unknown }[];

const envOf = (job: Rendered | undefined): Env =>
  job?.spec.template.spec.containers[0].env ?? [];

/** The kubelet's variable for a Service of the release, as a Pod in the release namespace reads it. */
const variable = (fullname: string, service: string) =>
  `$(${`${fullname}-${service}`.toUpperCase().replaceAll("-", "_")}_SERVICE_HOST)`;

/** The addresses a Pod of the release namespace dials, by the kubelet's variables. */
function variableAddresses(fullname: string) {
  const host = (service: string) => variable(fullname, service);
  return {
    CLOSED: `api=${host("api")}:3000 authorizer=${host("api-authorizer")}:3100 internal=${host("api-internal")}:3200`,
    PROXY: `${host("egress-proxy")}:3128`,
  };
}

/**
 * Null when the isolation check runs in the release namespace, as before the
 * worker namespace: the variables in its env, no handoff, and no resource of
 * the isolation-check-targets hook anywhere.
 */
function isolationCheckInRelease(fullname = "ap-werft") {
  return (manifests: Rendered[]): string | null => {
    const job = manifests.find(
      (m) =>
        m.kind === "Job" && m.metadata.name === `${fullname}-isolation-check`,
    );
    const env = Object.fromEntries(envOf(job).map((e) => [e.name, e.value]));
    const want = {
      PROXY: variableAddresses(fullname).PROXY,
      PROXY_WAIT_SECONDS: "45",
      CLOSED: variableAddresses(fullname).CLOSED,
      CONTROL: "192.0.2.1:9",
      IMDS: "169.254.169.254:80",
      RESOLV_CONF: "/etc/resolv.conf",
      // Taken from a field, so it has no value here.
      NODE_IP: undefined,
      NODE_IPS: undefined,
      NODE_PORTS: "10250 22",
      PROC_NET: "/proc/net",
    };
    const script: string =
      job?.spec.template.spec.containers[0].args?.[2] ?? "";
    const hook = manifests.filter(
      (m) =>
        m.metadata.labels?.["app.kubernetes.io/component"] ===
        TARGETS_COMPONENT,
    );
    if (!job || (job.metadata.namespace ?? RELEASE) !== RELEASE) {
      return `the isolation check is not in the release namespace`;
    }
    if (JSON.stringify(env) !== JSON.stringify(want)) {
      return `the isolation check env is ${JSON.stringify(env)}, not ${JSON.stringify(want)}`;
    }
    if (script.includes("HANDOFF") || script.includes("UNJUDGED")) {
      return "its script reads HANDOFF or UNJUDGED";
    }
    return hook.length === 0
      ? null
      : `${hook.length} resources of the isolation-check-targets hook, ${hook.map((m) => m.kind)}`;
  };
}

/**
 * Null when the isolation check runs in `namespace`, a worker namespace of its
 * own, reading the addresses from the ConfigMap the isolation-check-targets
 * hook fills; that hook's own resources are as they must be (a Role that
 * reaches the one ConfigMap by get and patch alone, a ServiceAccount of the
 * release namespace that only the hook's Pod mounts, the order of the hooks),
 * and no address the render read is anywhere in them.
 */
function isolationCheckHandedOver(namespace: string, fullname = "ap-werft") {
  const targets = `${fullname}-isolation-handoff`;
  const find = (kind: string, name: string) => (manifests: Rendered[]) =>
    manifests.filter((m) => m.kind === kind && m.metadata.name === name);
  return (manifests: Rendered[], out: string): string | null => {
    const problems: string[] = [];
    const [check] = find("Job", `${fullname}-isolation-check`)(manifests);
    const [writer] = find("Job", targets)(manifests);
    const [configMap] = find("ConfigMap", targets)(manifests);
    const [role] = find("Role", targets)(manifests);
    const [binding] = find("RoleBinding", targets)(manifests);
    const [account] = find("ServiceAccount", targets)(manifests);
    const [cutTurn] = find(
      "Job",
      `${fullname}-cut-turn-retry-since`,
    )(manifests);
    const configMapRef = (key: string) => ({
      configMapKeyRef: { name: targets, key, optional: true },
    });
    const wantCheck = [
      { name: "PROXY", valueFrom: configMapRef("PROXY") },
      { name: "PROXY_WAIT_SECONDS", value: "45" },
      { name: "CLOSED", valueFrom: configMapRef("CLOSED") },
      { name: "HANDOFF", value: `${RELEASE}/job/${targets}` },
      { name: "CONTROL", value: "192.0.2.1:9" },
      { name: "IMDS", value: "169.254.169.254:80" },
      { name: "RESOLV_CONF", value: "/etc/resolv.conf" },
      {
        name: "NODE_IP",
        valueFrom: { fieldRef: { fieldPath: "status.hostIP" } },
      },
      {
        name: "NODE_IPS",
        valueFrom: { fieldRef: { fieldPath: "status.hostIPs" } },
      },
      { name: "NODE_PORTS", value: "10250 22" },
      { name: "PROC_NET", value: "/proc/net" },
    ];
    // R1, R2
    if ((check?.metadata.namespace ?? RELEASE) !== namespace || !check) {
      problems.push(`the isolation check is not in ${namespace}`);
    }
    if (JSON.stringify(envOf(check)) !== JSON.stringify(wantCheck)) {
      problems.push(
        `the isolation check env is ${JSON.stringify(envOf(check))}, not ${JSON.stringify(wantCheck)}`,
      );
    }
    const wantWriter = [
      {
        name: "WERFT_HANDOFF_PROXY",
        value: variableAddresses(fullname).PROXY,
      },
      {
        name: "WERFT_HANDOFF_CLOSED",
        value: variableAddresses(fullname).CLOSED,
      },
    ];
    if (!writer || writer.metadata.namespace !== undefined) {
      problems.push("the hook Job is not in the release namespace");
    }
    if (JSON.stringify(envOf(writer)) !== JSON.stringify(wantWriter)) {
      problems.push(
        `the hook Job env is ${JSON.stringify(envOf(writer))}, not ${JSON.stringify(wantWriter)}`,
      );
    }
    const container = writer?.spec.template.spec.containers[0];
    const wantArgs = [
      "bun",
      "run",
      "apps/control-host/src/cli/isolation-check-targets.ts",
      "--namespace",
      namespace,
      "--config-map",
      targets,
    ];
    if (JSON.stringify(container?.args) !== JSON.stringify(wantArgs)) {
      problems.push(`the hook Job args are ${JSON.stringify(container?.args)}`);
    }
    // R3
    const wantRules = [
      {
        apiGroups: [""],
        resources: ["configmaps"],
        resourceNames: [targets],
        verbs: ["get", "patch"],
      },
    ];
    if (JSON.stringify(role?.rules) !== JSON.stringify(wantRules)) {
      problems.push(`the Role rules are ${JSON.stringify(role?.rules)}`);
    }
    if (role?.metadata.namespace !== namespace) {
      problems.push(`the Role is in ${role?.metadata.namespace}`);
    }
    const wantSubjects = [
      { kind: "ServiceAccount", name: targets, namespace: RELEASE },
    ];
    if (JSON.stringify(binding?.subjects) !== JSON.stringify(wantSubjects)) {
      problems.push(
        `the RoleBinding subjects are ${JSON.stringify(binding?.subjects)}`,
      );
    }
    if (
      JSON.stringify(binding?.roleRef) !==
        JSON.stringify({
          apiGroup: "rbac.authorization.k8s.io",
          kind: "Role",
          name: targets,
        }) ||
      binding?.metadata.namespace !== namespace
    ) {
      problems.push(
        `the RoleBinding is in ${binding?.metadata.namespace}, reaching ${JSON.stringify(binding?.roleRef)}`,
      );
    }
    if (
      !configMap ||
      configMap.metadata.namespace !== namespace ||
      configMap.data !== undefined
    ) {
      problems.push(
        `the ConfigMap is ${configMap ? `in ${configMap.metadata.namespace} with data ${JSON.stringify(configMap.data)}` : "missing"}`,
      );
    }
    if (account?.metadata.namespace !== undefined || !account) {
      problems.push("the ServiceAccount is not in the release namespace");
    }
    // The only ServiceAccount of the hook is the one that mounts its token.
    if (
      account?.automountServiceAccountToken !== false ||
      writer?.spec.template.spec.automountServiceAccountToken !== true ||
      writer?.spec.template.spec.serviceAccountName !== targets
    ) {
      problems.push("the token is not mounted by the hook Pod alone");
    }
    // R5
    const weight = (m: Rendered | undefined) =>
      m?.metadata.annotations?.["helm.sh/hook-weight"];
    const weights = {
      configMap: weight(configMap),
      account: weight(account),
      role: weight(role),
      binding: weight(binding),
      writer: weight(writer),
      cutTurn: weight(cutTurn),
      check: weight(check),
    };
    const wantWeights = {
      configMap: "-10",
      account: "-10",
      role: "-10",
      binding: "-10",
      writer: "5",
      cutTurn: "0",
      check: "10",
    };
    if (JSON.stringify(weights) !== JSON.stringify(wantWeights)) {
      problems.push(`hook weights are ${JSON.stringify(weights)}`);
    }
    // Every resource is made after an install and again after an upgrade: the
    // ConfigMap starts empty each time, so no address of an earlier one stays.
    const hooked = Object.fromEntries(
      Object.entries({ configMap, account, role, binding, writer }).map(
        ([key, m]) => [key, m?.metadata.annotations?.["helm.sh/hook"]],
      ),
    );
    const wantHooks = Object.fromEntries(
      Object.keys(hooked).map((key) => [key, "post-install,post-upgrade"]),
    );
    if (JSON.stringify(hooked) !== JSON.stringify(wantHooks)) {
      problems.push(`hook annotations are ${JSON.stringify(hooked)}`);
    }
    // A Pod that cannot start must not hold the release past a minute.
    if (
      writer?.spec.activeDeadlineSeconds !== 60 ||
      writer?.spec.backoffLimit !== 0
    ) {
      problems.push(
        `the hook Job has activeDeadlineSeconds ${writer?.spec.activeDeadlineSeconds} and backoffLimit ${writer?.spec.backoffLimit}, not 60 and 0`,
      );
    }
    // R2: no address read at render is carried into the Jobs.
    for (const ip of Object.values(SERVICES)) {
      if (JSON.stringify([check, writer]).includes(ip)) {
        problems.push(`the render carries the address ${ip}`);
      }
    }
    if (out.includes(NOT_JUDGED)) problems.push(`it says "${NOT_JUDGED}"`);
    return problems.length === 0 ? null : problems.join("; ");
  };
}

export async function checkWorkerNamespace(
  chart: string,
  ciDigests: string,
): Promise<string[]> {
  const errors: string[] = [];
  const base = ["-f", ciDigests];
  // Every kind discovery must list: the render's own, and what lookup reads.
  const offline = spawnSync(
    "helm",
    ["template", "ap", chart, "--namespace", RELEASE, ...base],
    { encoding: "utf8" },
  );
  if (offline.status !== 0) {
    return [`worker namespace: helm template failed:\n${offline.stderr}`];
  }
  const kinds = [
    ...parse(offline.stdout),
    ...[
      { apiVersion: "apps/v1", kind: "Deployment" },
      { apiVersion: "v1", kind: "Namespace" },
      { apiVersion: "v1", kind: "PersistentVolumeClaim" },
      { apiVersion: "v1", kind: "Pod" },
      { apiVersion: "v1", kind: "Secret" },
      { apiVersion: "v1", kind: "ServiceAccount" },
    ],
  ].map(({ apiVersion, kind }) => ({ apiVersion, kind }));

  const scene = async (
    label: string,
    objects: FakeObject[],
    args: string[],
    want: Partial<ReturnType<typeof workerSideOf>>,
    more?: (manifests: Rendered[], out: string) => string | null,
  ) => {
    const { ok, out, requested } = await helmTemplateAgainst({
      args: [...base, ...args],
      chart,
      kinds,
      namespace: RELEASE,
      objects: withDeployedApi(objects),
    });
    if (!ok) {
      errors.push(`worker namespace, ${label}: render failed:\n${out}`);
      return;
    }
    // A lookup with no namespace reads every namespace in the cluster.
    const wide = requested.filter((r) =>
      /^GET \/api\/v1\/(pods|persistentvolumeclaims|secrets)$/.test(r),
    );
    if (wide.length > 0) {
      errors.push(`worker namespace, ${label}: cluster-wide reads ${wide}`);
    }
    const manifests = parse(out);
    const unbacked = podAccountsMissing(manifests);
    if (unbacked.length > 0) {
      errors.push(
        `worker namespace, ${label}: no ServiceAccount for ${unbacked}`,
      );
    }
    const got = workerSideOf(manifests);
    for (const [key, value] of Object.entries(want)) {
      const field = got[key as keyof typeof got];
      if (JSON.stringify(field) !== JSON.stringify(value)) {
        errors.push(
          `worker namespace, ${label}: ${key} is ${JSON.stringify(field)}, not ${JSON.stringify(value)}`,
        );
      }
    }
    const problem = more?.(manifests, out);
    if (problem) errors.push(`worker namespace, ${label}: ${problem}`);
  };
  const upgrade = ["--is-upgrade"];

  // Where lookup reads nothing (helm template, a GitOps render) nothing moves.
  const plain = workerSideOf(parse(offline.stdout));
  if (
    plain.current !== RELEASE ||
    plain.previous !== undefined ||
    plain.namespaces.length !== 0 ||
    JSON.stringify(plain.roles) !== JSON.stringify([RELEASE])
  ) {
    errors.push(
      `worker namespace, rendered without a cluster: ${JSON.stringify(plain)}`,
    );
  }

  // R4: where the workers are in the release namespace (here by default, with
  // no cluster to read) the check is as it was and the hook adds nothing.
  const inRelease = isolationCheckInRelease()(parse(offline.stdout));
  if (inRelease) {
    errors.push(`worker namespace, rendered without a cluster: ${inRelease}`);
  }
  const fixed = spawnSync(
    "helm",
    [
      "template",
      "ap",
      chart,
      "--namespace",
      RELEASE,
      ...base,
      "--set",
      `worker.namespace.name=${RELEASE}`,
    ],
    { encoding: "utf8" },
  );
  const fixedProblem =
    fixed.status === 0
      ? isolationCheckInRelease()(parse(fixed.stdout))
      : fixed.stderr;
  if (fixedProblem) {
    errors.push(
      `worker namespace, rendered without a cluster, the release namespace named: ${fixedProblem}`,
    );
  }
  // R6: at the longest fullname (50) the hook's uses of its name (ConfigMap,
  // Role's resourceNames, the check's configMapKeyRef, --config-map) are one
  // string, the fullname and the suffix as the other hooks' names are, and not
  // the isolation check's.
  const longRelease = "r".repeat(50);
  const long = spawnSync(
    "helm",
    [
      "template",
      longRelease,
      chart,
      "--namespace",
      RELEASE,
      ...base,
      "--set",
      `worker.namespace.name=${SEPARATE}`,
    ],
    { encoding: "utf8" },
  );
  const longProblem =
    long.status === 0
      ? isolationCheckHandedOver(SEPARATE, longRelease)(
          parse(long.stdout),
          long.stdout,
        )
      : long.stderr;
  if (longProblem) {
    errors.push(`worker namespace, a 50-character fullname: ${longProblem}`);
  }
  // Kubernetes refuses a Job whose name, which the Job controller puts on its
  // Pods as a label, passes 63 bytes. At the longest fullnames that install
  // today (40 to 42, the worker namespace named apart) every Job of the chart,
  // the new hook's included, stays within it: cut-turn-retry-since is the
  // longest of the others, at 63 for a 42-character fullname.
  for (const length of [40, 41, 42]) {
    const release = "r".repeat(length - "-werft".length);
    const named = spawnSync(
      "helm",
      [
        "template",
        release,
        chart,
        "--namespace",
        RELEASE,
        ...base,
        "--set",
        `worker.namespace.name=${SEPARATE}`,
      ],
      { encoding: "utf8" },
    );
    if (named.status !== 0) {
      errors.push(
        `worker namespace, a ${length}-character fullname: ${named.stderr}`,
      );
      continue;
    }
    const manifests = parse(named.stdout);
    const handoff = manifests.find(
      (m) => m.kind === "Job" && m.metadata.name.endsWith("-isolation-handoff"),
    );
    const tooLong = manifests
      .filter((m) => m.kind === "Job")
      .filter((m) => Buffer.byteLength(m.metadata.name) > 63)
      .map((m) => `${m.metadata.name} (${Buffer.byteLength(m.metadata.name)})`);
    if (!handoff || tooLong.length > 0) {
      errors.push(
        `worker namespace, a ${length}-character fullname: ${handoff ? "" : "no hook Job; "}Jobs over 63 bytes: ${tooLong}`,
      );
    }
  }
  // The hook is made only where the isolation check is and has somewhere
  // else to take its addresses from: not with the scheduler off, not with the
  // check off.
  for (const [label, set] of [
    ["the scheduler off", "scheduler.enabled=false"],
    ["the isolation check off", "isolationCheck.enabled=false"],
  ] as const) {
    const off = spawnSync(
      "helm",
      [
        "template",
        "ap",
        chart,
        "--namespace",
        RELEASE,
        ...base,
        "--set",
        `worker.namespace.name=${SEPARATE}`,
        "--set",
        set,
      ],
      { encoding: "utf8" },
    );
    if (off.status !== 0) {
      errors.push(`worker namespace, ${label}: ${off.stderr}`);
      continue;
    }
    const made = parse(off.stdout).filter(
      (m) =>
        m.metadata.labels?.["app.kubernetes.io/component"] ===
          TARGETS_COMPONENT ||
        m.metadata.name === "ap-werft-isolation-handoff" ||
        m.metadata.name === ISOLATION_CHECK,
    );
    if (made.length > 0) {
      errors.push(
        `worker namespace, ${label}: ${made.length} resources of the hook or the check are rendered, ${made.map((m) => `${m.kind}/${m.metadata.name}`)}`,
      );
    }
  }

  await scene(
    "a new install",
    [defaultAccount],
    [],
    {
      current: SEPARATE,
      namespaces: [{ keep: "keep", name: SEPARATE }],
      policies: [SEPARATE],
      previous: undefined,
      roles: [SEPARATE],
      serviceAccounts: [SEPARATE],
    },
    (manifests, out) => {
      const peers = workerPeersOf(manifests, "ap-werft-egress-proxy");
      // Its Services are not made yet when the hook is rendered: the hook
      // Pod hands their addresses over once it runs.
      return JSON.stringify(peers) === JSON.stringify([SEPARATE])
        ? isolationCheckHandedOver(SEPARATE)(manifests, out)
        : `the egress proxy admits workers from ${peers}`;
    },
  );
  // helm template, a GitOps render or a dry run takes the same way.
  const named = spawnSync(
    "helm",
    [
      "template",
      "ap",
      chart,
      "--namespace",
      RELEASE,
      ...base,
      "--set",
      `worker.namespace.name=${SEPARATE}`,
    ],
    { encoding: "utf8" },
  );
  const unread =
    named.status === 0
      ? isolationCheckHandedOver(SEPARATE)(parse(named.stdout), named.stdout)
      : named.stderr;
  if (unread) {
    errors.push(
      `worker namespace, rendered without a cluster, a namespace named: ${unread}`,
    );
  }

  // The workers keep the Pod Security level the release namespace held them
  // to before they had a namespace of their own.
  const copied = { enforce: "restricted", "enforce-version": "latest" };
  const toldUnread = (_: Rendered[], out: string) =>
    out.includes(POD_SECURITY_UNREAD)
      ? "it says the release namespace was not read"
      : null;
  // Only the pod-security.kubernetes.io/* labels move; the release
  // namespace's other labels (kubernetes.io/metadata.name, an operator's own)
  // are its own, and a worker Namespace is the chart's.
  const ownLabelsOnly = (manifests: Rendered[]) => {
    const strays = manifests
      .filter((m) => m.kind === "Namespace")
      .flatMap((m) => Object.keys(m.metadata.labels ?? {}))
      .filter(
        (key) =>
          !key.startsWith(POD_SECURITY) &&
          !key.startsWith("app.kubernetes.io/") &&
          key !== "helm.sh/chart",
      );
    return strays.length > 0
      ? `the worker Namespace carries labels that are neither the chart's nor Pod Security: ${strays}`
      : null;
  };
  const restrictedChecks = (manifests: Rendered[], out: string) =>
    toldUnread(manifests, out) ?? ownLabelsOnly(manifests);
  await scene(
    "a new install, the release namespace under restricted",
    [defaultAccount, restrictedRelease],
    [],
    { current: SEPARATE, podSecurity: [copied] },
    restrictedChecks,
  );
  await scene(
    "a new install, the release namespace under restricted, worker.namespace.podSecurity set",
    [defaultAccount, restrictedRelease],
    [
      "--set",
      "worker.namespace.podSecurity.enforce=baseline",
      "--set",
      "worker.namespace.podSecurity.warn=restricted",
    ],
    {
      current: SEPARATE,
      podSecurity: [{ ...copied, enforce: "baseline", warn: "restricted" }],
    },
    restrictedChecks,
  );
  // Set by values, the labels need no read of the release namespace, so
  // neither the render nor NOTES asks to label by hand (NOTES is checked below).
  await scene(
    "a new install, the release namespace not read, worker.namespace.podSecurity set",
    [defaultAccount],
    ["--set", "worker.namespace.podSecurity.enforce=baseline"],
    { current: SEPARATE, podSecurity: [{ enforce: "baseline" }] },
    restrictedChecks,
  );
  // Where lookup reads nothing, nothing is copied: the render and NOTES say
  // to label the namespace. One the chart does not make, NOTES says the same.
  const notesOf = (...set: string[]) => {
    const result = spawnSync(
      "helm",
      [
        "install",
        "ap",
        chart,
        "--namespace",
        RELEASE,
        "--dry-run=client",
        ...base,
        ...set.flatMap((value) => ["--set", value]),
      ],
      { encoding: "utf8" },
    );
    return result.stdout.slice(result.stdout.indexOf("NOTES:"));
  };
  const separate = `worker.namespace.name=${SEPARATE}`;
  const unreadSide =
    named.status === 0 ? workerSideOf(parse(named.stdout)).podSecurity : null;
  if (
    JSON.stringify(unreadSide) !== "[{}]" ||
    !named.stdout.includes(`# ${POD_SECURITY_UNREAD} ${SEPARATE}:`) ||
    !notesOf(separate).includes(`${POD_SECURITY_UNREAD} ${SEPARATE}:`) ||
    !notesOf(separate, "worker.namespace.create=false").includes(
      `The chart did not make ${SEPARATE} and put no pod-security.kubernetes.io`,
    )
  ) {
    errors.push(
      `worker namespace, rendered without a cluster, a namespace named: pod-security labels ${JSON.stringify(unreadSide)}, or the render or NOTES do not say to label it`,
    );
  }
  // The same render with the labels given by values: nothing is left to label,
  // in the render's comment or in NOTES.
  const labelled = notesOf(
    separate,
    "worker.namespace.podSecurity.enforce=baseline",
  );
  if (
    !labelled.includes(`namespace ${SEPARATE}.`) ||
    labelled.includes(POD_SECURITY_UNREAD)
  ) {
    errors.push(
      `worker namespace, rendered without a cluster, a namespace named, worker.namespace.podSecurity set: NOTES is missing or still says the release namespace was not read`,
    );
  }
  // R7: NOTES never says the check is not judged, and points at its log.
  for (const [label, set] of [
    ["a worker namespace of its own", [separate]],
    ["the release namespace", [`worker.namespace.name=${RELEASE}`]],
    ["no cluster, by default", []],
  ] as const) {
    const notes = notesOf(...set);
    const location =
      label === "a worker namespace of its own" ? SEPARATE : RELEASE;
    if (
      notes.includes(NOT_JUDGED) ||
      !notes.includes(
        `kubectl -n ${location} logs job/ap-werft-isolation-check`,
      )
    ) {
      errors.push(
        `worker namespace, NOTES, ${label}: it says "${NOT_JUDGED}", or does not name the check's log in ${location}`,
      );
    }
  }
  // An isolation check left in the release namespace is no worker there.
  await scene(
    "a new install, an isolation check's Pod in the release namespace",
    [defaultAccount, workerPod(RELEASE, false)],
    [],
    { current: SEPARATE },
  );
  // The conversation runtime has an account of its own: no worker account
  // is made for it in the release namespace.
  await scene(
    "a new install with the conversation runtime",
    [defaultAccount],
    ["--set", "conversationRuntime.enabled=true"],
    { current: SEPARATE },
  );
  await scene(
    "a new install that makes no namespace",
    [defaultAccount],
    ["--set", "worker.namespace.create=false"],
    { current: SEPARATE, namespaces: [], roles: [SEPARATE] },
  );
  // The way to keep a new install in one namespace: name the release's own.
  await scene(
    "a new install with worker.namespace.name set to the release namespace",
    [defaultAccount],
    ["--set", `worker.namespace.name=${RELEASE}`],
    {
      current: RELEASE,
      namespaces: [],
      policies: [RELEASE],
      previous: undefined,
      roles: [RELEASE],
      serviceAccounts: [RELEASE],
    },
    (manifests) => {
      const peers = workerPeersOf(manifests, "ap-werft-egress-proxy");
      if (JSON.stringify(peers) !== JSON.stringify(["same"])) {
        return `the egress proxy admits workers from ${peers}`;
      }
      const bindings = manifests
        .filter(
          (m) => m.kind === "RoleBinding" && m.metadata.name === SCHEDULER,
        )
        .map((m) => m.metadata.namespace ?? RELEASE);
      if (JSON.stringify(bindings) !== JSON.stringify([RELEASE])) {
        return `the scheduler RoleBinding is in ${bindings}`;
      }
      const job = manifests.find(
        (m) => m.kind === "Job" && m.metadata.name === ISOLATION_CHECK,
      );
      const names = (job?.spec.template.spec.containers[0].env ?? []).map(
        (e: { name: string }) => e.name,
      );
      return job?.metadata.namespace === undefined &&
        names.includes("PROXY") &&
        !names.includes("UNJUDGED")
        ? null
        : `the isolation check is not judged in the release namespace: ${job?.metadata.namespace}, ${names}`;
    },
  );
  await scene(
    "an install from before the setting, upgraded",
    [defaultAccount, deployedScheduler({})],
    upgrade,
    {
      current: RELEASE,
      namespaces: [],
      policies: [RELEASE],
      previous: undefined,
      roles: [RELEASE],
      serviceAccounts: [RELEASE],
    },
    (manifests) => {
      const peers = workerPeersOf(manifests, "ap-werft-egress-proxy");
      return JSON.stringify(peers) === JSON.stringify(["same"])
        ? isolationCheckInRelease()(manifests)
        : `the egress proxy admits workers from ${peers}`;
    },
  );
  await scene(
    "a first install that failed, run again",
    [defaultAccount],
    upgrade,
    { current: SEPARATE, roles: [SEPARATE] },
  );
  await scene(
    "no scheduler deployed, a workspace left in the release namespace",
    [defaultAccount, ownWorkspace(RELEASE)],
    upgrade,
    { current: RELEASE, namespaces: [], roles: [RELEASE] },
  );
  await scene(
    "an upgrade of an install with its own namespace",
    [
      defaultAccount,
      deployedScheduler({ EXECUTION_K8S_NAMESPACE: SEPARATE }),
      ...services,
    ],
    upgrade,
    { current: SEPARATE, previous: undefined, roles: [SEPARATE] },
    // The Services the render could read are no part of it: the same way as a new install.
    (manifests, out) => isolationCheckHandedOver(SEPARATE)(manifests, out),
  );
  // What the cluster has or lacks of the Services makes no difference either.
  await scene(
    "an upgrade of an install with its own namespace, a Service missing",
    [
      defaultAccount,
      deployedScheduler({ EXECUTION_K8S_NAMESPACE: SEPARATE }),
      ...services.filter((s) => s.metadata.name !== "ap-werft-api-internal"),
    ],
    upgrade,
    { current: SEPARATE },
    (manifests, out) => isolationCheckHandedOver(SEPARATE)(manifests, out),
  );
  await scene(
    "a move: the namespace set on an install from before",
    [defaultAccount, deployedScheduler({}), ownWorkspace(RELEASE)],
    [...upgrade, "--set", `worker.namespace.name=${SEPARATE}`],
    {
      current: SEPARATE,
      namespaces: [{ keep: "keep", name: SEPARATE }],
      policies: [RELEASE, SEPARATE].sort(),
      previous: RELEASE,
      roles: [RELEASE, SEPARATE].sort(),
      serviceAccounts: [RELEASE, SEPARATE].sort(),
    },
    (manifests) => {
      const peers = workerPeersOf(manifests, "ap-werft-egress-proxy").sort();
      return JSON.stringify(peers) === JSON.stringify(["same", SEPARATE])
        ? null
        : `the egress proxy admits workers from ${peers}`;
    },
  );
  const moved = deployedScheduler({
    EXECUTION_K8S_NAMESPACE: SEPARATE,
    EXECUTION_K8S_PREVIOUS_NAMESPACE: RELEASE,
  });
  await scene(
    "after a move, a workspace still in the old namespace",
    [defaultAccount, moved, ownWorkspace(RELEASE)],
    upgrade,
    {
      current: SEPARATE,
      patchesPods: [SEPARATE],
      previous: RELEASE,
      roles: [RELEASE, SEPARATE],
    },
  );
  await scene(
    "after a move, the old namespace empty but for another installation's",
    [
      defaultAccount,
      moved,
      {
        ...ownWorkspace(RELEASE),
        metadata: {
          ...ownWorkspace(RELEASE).metadata,
          labels: {
            "app.kubernetes.io/component": "workspace",
            "app.kubernetes.io/part-of": "werft",
            "werft.installation": "other",
          },
        },
      },
    ],
    upgrade,
    {
      current: SEPARATE,
      policies: [SEPARATE],
      previous: undefined,
      roles: [SEPARATE],
      serviceAccounts: [SEPARATE],
    },
  );

  // A Pod counts while a launch made it; the isolation check's does not.
  await scene(
    "after a move, a launched worker still in the old namespace",
    [defaultAccount, moved, workerPod(RELEASE, true)],
    upgrade,
    { current: SEPARATE, previous: RELEASE, roles: [RELEASE, SEPARATE] },
  );
  await scene(
    "after a move, the old namespace holding only an isolation check's Pod",
    [defaultAccount, moved, workerPod(RELEASE, false)],
    upgrade,
    {
      current: SEPARATE,
      policies: [SEPARATE],
      previous: undefined,
      roles: [SEPARATE],
      serviceAccounts: [SEPARATE],
    },
  );
  await scene(
    "a second move with only an isolation check's Pod left in the first's old namespace",
    [defaultAccount, moved, workerPod(RELEASE, false)],
    [...upgrade, "--set", "worker.namespace.name=elsewhere"],
    {
      current: "elsewhere",
      previous: SEPARATE,
      roles: ["elsewhere", SEPARATE],
    },
  );

  // Refused: a second move while the first is under way, and a separate
  // namespace without the pull Secret its workers need.
  const refused = async (
    label: string,
    objects: FakeObject[],
    args: string[],
    words: string,
  ) => {
    const { ok, out } = await helmTemplateAgainst({
      args: [...base, ...args],
      chart,
      kinds,
      namespace: RELEASE,
      objects: withDeployedApi(objects),
    });
    if (ok || !out.includes(words)) {
      errors.push(
        `worker namespace, ${label}: not refused with "${words}":\n${out.slice(0, 2000)}`,
      );
    }
  };
  await refused(
    "a second move while workers are left in the first's old namespace",
    [defaultAccount, moved, ownWorkspace(RELEASE)],
    [...upgrade, "--set", "worker.namespace.name=elsewhere"],
    `workers are still moving out of ${RELEASE} into ${SEPARATE}`,
  );
  const pull = ["--set", "images.pullSecrets[0]=regcred"];
  await refused(
    "a new install whose pull Secret is not in the worker namespace",
    [defaultAccount],
    pull,
    `kubectl -n ${SEPARATE} create secret docker-registry regcred`,
  );
  await scene(
    "a new install whose pull Secret is in the worker namespace",
    [
      defaultAccount,
      {
        apiVersion: "v1",
        kind: "Secret",
        metadata: { name: "regcred", namespace: SEPARATE },
      },
    ],
    [...pull, "--set", "worker.namespace.create=false"],
    { current: SEPARATE, namespaces: [] },
  );
  await scene(
    "an upgrade from before the setting with a pull Secret",
    [defaultAccount, deployedScheduler({})],
    [...upgrade, ...pull],
    { current: RELEASE },
  );
  return errors;
}
