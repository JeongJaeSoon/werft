// worker.namespace against a cluster of the test's making (fake-kube-api.ts):
// a new install gets a namespace of its own; an install from before the
// setting, or one rendered where lookup reads nothing, keeps its workers in
// the release namespace; an upgrade keeps what its scheduler uses; a move
// keeps the scheduler's hold on the old namespace while anything of the
// installation is left there, and lets go once it is empty.

import { spawnSync } from "node:child_process";

import { type FakeObject, helmTemplateAgainst } from "./fake-kube-api.ts";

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
  rules?: { resources: string[] }[];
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

/** What the isolation check says where it has no Service address to dial. */
export const ISOLATION_UNJUDGED =
  "Not judged yet: this is the first install with a worker namespace of its own. Run helm upgrade once more with the same VERSION to judge.";

/** The release's Services as the cluster gave them ClusterIPs. */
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

/**
 * Null when the isolation check runs in `namespace` and, given `addresses`,
 * dials the release's Services there by ClusterIP; without, dials nothing
 * and says why.
 */
function isolationCheckIn(namespace: string, addresses: boolean) {
  return (manifests: Rendered[]): string | null => {
    const job = manifests.find(
      (m) => m.kind === "Job" && m.metadata.name === ISOLATION_CHECK,
    );
    const env = Object.fromEntries(
      (
        (job?.spec.template.spec.containers[0].env ?? []) as {
          name: string;
          value?: string;
        }[]
      ).map((e) => [e.name, e.value]),
    );
    const want = addresses
      ? {
          CLOSED: `api=${SERVICES["ap-werft-api"]}:3000 authorizer=${SERVICES["ap-werft-api-authorizer"]}:3100 internal=${SERVICES["ap-werft-api-internal"]}:3200`,
          PROXY: `${SERVICES["ap-werft-egress-proxy"]}:3128`,
          UNJUDGED: undefined,
        }
      : { CLOSED: undefined, PROXY: undefined, UNJUDGED: ISOLATION_UNJUDGED };
    const got = {
      CLOSED: env.CLOSED,
      PROXY: env.PROXY,
      UNJUDGED: env.UNJUDGED,
    };
    const where = job ? (job.metadata.namespace ?? RELEASE) : "nowhere";
    return where === namespace && JSON.stringify(got) === JSON.stringify(want)
      ? null
      : `the isolation check runs in ${where} with ${JSON.stringify(got)}, not in ${namespace} with ${JSON.stringify(want)}`;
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
      objects,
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
    (manifests) => {
      const peers = workerPeersOf(manifests, "ap-werft-egress-proxy");
      // Its Services are not made yet when the hook is rendered.
      return JSON.stringify(peers) === JSON.stringify([SEPARATE])
        ? isolationCheckIn(SEPARATE, false)(manifests)
        : `the egress proxy admits workers from ${peers}`;
    },
  );
  // helm template, a GitOps render or a dry run reads no Service either.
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
      ? isolationCheckIn(SEPARATE, false)(parse(named.stdout))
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
  // An isolation check left in the release namespace is no worker there.
  await scene(
    "a new install, an isolation check's Pod in the release namespace",
    [defaultAccount, workerPod(RELEASE, false)],
    [],
    { current: SEPARATE },
  );
  // The conversation runtime runs as the worker account, in the release namespace.
  await scene(
    "a new install with the conversation runtime",
    [defaultAccount],
    ["--set", "conversationRuntime.enabled=true"],
    { current: SEPARATE, serviceAccounts: [RELEASE, SEPARATE].sort() },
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
        ? null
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
    isolationCheckIn(SEPARATE, true),
  );
  // One Service the cluster does not have: nothing is dialled.
  await scene(
    "an upgrade of an install with its own namespace, a Service missing",
    [
      defaultAccount,
      deployedScheduler({ EXECUTION_K8S_NAMESPACE: SEPARATE }),
      ...services.filter((s) => s.metadata.name !== "ap-werft-api-internal"),
    ],
    upgrade,
    { current: SEPARATE },
    isolationCheckIn(SEPARATE, false),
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
    { current: SEPARATE, previous: RELEASE, roles: [RELEASE, SEPARATE] },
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
      objects,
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
