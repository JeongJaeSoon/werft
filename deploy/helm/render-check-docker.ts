// worker.vm.docker: off, the render is the one with the value unset and holds
// nothing of docker; on, the docker sessions get a namespace of their own
// (Pod Security labels, scheduler Role, worker ServiceAccount and
// NetworkPolicy without the api) and two admission policies keep privileged
// Pods to the highest level's VM. A namespace docker leaves (off, renamed)
// stays restricted and under the rules until it is empty; all of it is kept
// on uninstall. The render fails without the RuntimeClass, NetworkPolicy,
// Kubernetes 1.30 or a namespace of its own.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  type FakeObject,
  helmTemplateAgainst,
} from "../../packages/testkit/src/fakes/kube-api.ts";

type Rendered = {
  apiVersion: string;
  kind: string;
  metadata: {
    name: string;
    namespace?: string;
    labels?: Record<string, string>;
    annotations?: Record<string, string>;
  };
  // biome-ignore lint/suspicious/noExplicitAny: rendered Kubernetes objects
  spec?: any;
  subjects?: { kind: string; name: string; namespace?: string }[];
  rules?: unknown[];
};

const RELEASE = "werft";
const WORKERS = "werft-workers";
const DOCKER = "werft-docker";
const VM = "kata-qemu";
const INSTALLATION = "local";
// The chart brings none; an operator names one, here the official dind image.
const DOCKER_IMAGE =
  "docker:29.10.2-dind@sha256:2e5afaf0dca61bfd7da2939d4d446772b9fdcd2f9da0d18a4613d4a454dfb30c";
// The scheduler's DOCKER_START_DIR and DOCKER_START_COMMAND (specs.ts).
const START_DIR = "/opt/werft-docker";
const START_COMMAND = ["/bin/sh", `${START_DIR}/docker-start.sh`];
// The scheduler's DOCKER_DISK_COMMAND (specs.ts).
const DISK_COMMAND = [
  "/bin/sh",
  "-c",
  'set -e; truncate -s "$WERFT_DOCKER_DISK_BYTES" /disk/docker.img; exec mkfs.xfs -q -f /disk/docker.img',
];
const ENABLED = [
  "--set",
  "worker.vm.docker.enabled=true",
  "--set",
  `worker.vm.docker.image=${DOCKER_IMAGE}`,
];
const PSA = "pod-security.kubernetes.io/";
const KEEP = "helm.sh/resource-policy";

const parse = (out: string): Rendered[] =>
  (Bun.YAML.parse(out) as (Rendered | null)[]).filter(
    (m): m is Rendered => m !== null,
  );

const find = (
  manifests: Rendered[],
  kind: string,
  name: string,
  namespace = RELEASE,
) =>
  manifests.find(
    (m) =>
      m.kind === kind &&
      m.metadata.name.startsWith(name) &&
      (m.metadata.namespace ?? RELEASE) === namespace,
  );

const schedulerEnv = (manifests: Rendered[]): Record<string, string> =>
  Object.fromEntries(
    (
      find(manifests, "Deployment", "ap-werft-scheduler")?.spec?.template?.spec
        ?.containers?.[0]?.env ?? []
    ).map((e: { name: string; value: string }) => [e.name, e.value]),
  );

/** What a render draws of docker, to compare scenes by. */
function dockerSide(manifests: Rendered[]) {
  const levels = Object.fromEntries(
    manifests
      .filter(
        (m) => m.kind === "Namespace" && m.metadata.labels?.[`${PSA}enforce`],
      )
      .filter((m) => m.metadata.name !== WORKERS)
      .map((m) => [m.metadata.name, m.metadata.labels?.[`${PSA}enforce`]])
      .sort(),
  );
  const dockerPods = manifests.find(
    (m) =>
      m.kind === "ValidatingAdmissionPolicyBinding" &&
      m.metadata.name.startsWith("ap-werft-docker-pods-"),
  );
  const env = Object.fromEntries(
    Object.entries(schedulerEnv(manifests)).filter(
      ([name]) => name.includes("DOCKER") && name.endsWith("_NAMESPACE"),
    ),
  );
  // Where the scheduler may end sessions and the workers stay fenced.
  const fenced = [
    ...new Set(
      manifests
        .map((m) => m.metadata.namespace ?? RELEASE)
        .filter((namespace) => namespace.startsWith(DOCKER)),
    ),
  ]
    .filter((namespace) =>
      [
        ["Role", "ap-werft-scheduler"],
        ["RoleBinding", "ap-werft-scheduler"],
        ["NetworkPolicy", "ap-werft-worker"],
        ["ServiceAccount", "ap-werft-worker"],
      ].every(([kind, name]) =>
        find(manifests, kind ?? "", name ?? "", namespace),
      ),
    )
    .sort();
  return {
    levels,
    fenced,
    bound:
      dockerPods?.spec?.matchResources?.namespaceSelector?.matchExpressions?.[0]
        ?.values ?? [],
    runs: dockerRuns(manifests),
    env,
  };
}

/** What the docker Pod rule lets the docker container run: an image or nothing. */
function dockerRuns(manifests: Rendered[]): string | null {
  const rules: { expression: string }[] =
    manifests.find(
      (m) =>
        m.kind === "ValidatingAdmissionPolicy" &&
        m.metadata.name.startsWith("ap-werft-docker-pods-"),
    )?.spec?.validations ?? [];
  for (const { expression } of rules) {
    if (expression === "object.spec.containers.all(c, c.name != 'docker')") {
      return "nothing";
    }
    const image = /c\.image == "([^"]+)"/.exec(expression)?.[1];
    if (image) return image;
  }
  return null;
}

/** A render with the one value each makes anew, the audit export's key, fixed: two are compared by what else they say. */
export const withFixedExportKey = (out: string) =>
  out.replace(/^( {2}key: )"[A-Za-z0-9]{64}"$/gm, '$1"made at each render"');

export async function checkWorkerDocker(
  chart: string,
  ciDigests: string,
): Promise<string[]> {
  const errors: string[] = [];
  const fail = (message: string) => errors.push(`worker docker: ${message}`);
  const helm = (verb: "template" | "install", args: string[], from = chart) => {
    const result = spawnSync(
      "helm",
      [
        verb,
        "ap",
        from,
        "--namespace",
        RELEASE,
        ...(verb === "install" ? ["--dry-run=client"] : []),
        "-f",
        ciDigests,
        ...args,
      ],
      { encoding: "utf8" },
    );
    if (result.error) throw result.error;
    return {
      ok: result.status === 0,
      out: withFixedExportKey(result.stdout + result.stderr),
    };
  };
  const workers = ["--set", `worker.namespace.name=${WORKERS}`];
  const vm = ["--set", `worker.vm.runtimeClassName=${VM}`];
  const on = [...workers, ...vm, ...ENABLED];

  // Off: as unset, and nothing of docker.
  const plain = helm("template", workers);
  const unset = helm("template", [...workers, ...vm]);
  const off = helm("template", [
    ...workers,
    ...vm,
    "--set",
    "worker.vm.docker.enabled=false",
  ]);
  if (!off.ok || off.out !== unset.out) fail("off renders other than unset");
  for (const [label, out] of [
    ["unset", plain.out],
    ["off", off.out],
  ] as const) {
    if (/ValidatingAdmissionPolicy|_DOCKER_|-docker\b/.test(out)) {
      fail(`${label}, the render names docker`);
    }
  }

  // On.
  const rendered = helm("template", [
    ...on,
    "--set",
    "networkPolicy.worker.allowDirectGateway=true",
  ]);
  if (!rendered.ok) {
    return [`worker docker: on, render failed:\n${rendered.out}`];
  }
  const manifests = parse(rendered.out);
  const namespace = find(manifests, "Namespace", DOCKER);
  const podSecurity = Object.fromEntries(
    Object.entries(namespace?.metadata.labels ?? {}).filter(([key]) =>
      key.startsWith(PSA),
    ),
  );
  const WANT_LABELS = {
    [`${PSA}enforce`]: "privileged",
    [`${PSA}enforce-version`]: "latest",
    [`${PSA}audit`]: "baseline",
    [`${PSA}audit-version`]: "latest",
    [`${PSA}warn`]: "baseline",
    [`${PSA}warn-version`]: "latest",
  };
  if (JSON.stringify(podSecurity) !== JSON.stringify(WANT_LABELS)) {
    fail(
      `the docker namespace's Pod Security labels are ${JSON.stringify(podSecurity)}`,
    );
  }
  const docker = manifests.filter(
    (m) =>
      (m.kind === "Namespace" && m.metadata.name === DOCKER) ||
      m.kind.startsWith("ValidatingAdmissionPolicy"),
  );
  if (
    docker.length !== 5 ||
    docker.some((m) => m.metadata.annotations?.[KEEP] !== "keep")
  ) {
    fail(
      "the docker namespace, the two policies and their bindings are not all kept on uninstall",
    );
  }

  // Each rule of the docker namespace's policy, by what its expression says.
  const dockerPods = find(
    manifests,
    "ValidatingAdmissionPolicy",
    "ap-werft-docker-pods-",
  );
  const expressions: string[] = (dockerPods?.spec?.validations ?? []).map(
    (v: { expression: string }) => v.expression,
  );
  const RULES: [string, string][] = [
    [
      "a missing or other RuntimeClass than the VM's",
      `has(object.spec.runtimeClassName) && object.spec.runtimeClassName == "${VM}"`,
    ],
    [
      "no worker labels",
      `object.metadata.labels['werft.installation'] == "${INSTALLATION}"`,
    ],
    ["host network", "object.spec.hostNetwork"],
    ["host PID", "object.spec.hostPID"],
    ["host IPC", "object.spec.hostIPC"],
    ["a host port", "p.hostPort == 0"],
    [
      "a volume other than a PVC, ephemeral or emptyDir",
      "has(v.persistentVolumeClaim) || has(v.ephemeral) || has(v.emptyDir)",
    ],
    ["part of the start script's ConfigMap", "!has(v.configMap.items)"],
    [
      "the start script mounted by another container",
      "c.name == 'docker' || !has(c.volumeMounts) || c.volumeMounts.all(m, !(m.name in variables.startVolumes))",
    ],
    [
      "the start script mounted writable, in part or elsewhere",
      "(has(m.readOnly) && m.readOnly && !has(m.subPath) && !has(m.subPathExpr))",
    ],
    [
      "a docker container mount other than its socket, disk, workspace and start script",
      `m.mountPath in ['/run/docker-sock', '/disk', '/workspace', "${START_DIR}"]`,
    ],
    [
      "another mount over the start script",
      `(m.name in variables.startVolumes) == (m.mountPath == "${START_DIR}")`,
    ],
    [
      "another or no docker command",
      `has(c.command) && c.command == ${JSON.stringify(START_COMMAND)}`,
    ],
    ["docker args", "(!has(c.args) || size(c.args) == 0)"],
    [
      "a lifecycle hook or probe",
      "!has(c.lifecycle) && !has(c.livenessProbe) && !has(c.readinessProbe) && !has(c.startupProbe)",
    ],
    [
      "docker env beyond the proxy and the socket's group",
      "e.name == 'WERFT_DOCKER_SOCKET_GID' && has(e.value) && e.value.matches('^[0-9]+$')",
    ],
    [
      "no init container or more than one",
      "size(object.spec.initContainers) == 1",
    ],
    [
      "an init container of another name, or a sidecar",
      "c.name == 'docker-disk' && !has(c.restartPolicy)",
    ],
    [
      "an init container off the worker's image",
      "object.spec.containers.exists(w, w.name == 'worker' && w.image == c.image)",
    ],
    [
      "another init command",
      `has(c.command) && c.command == ${JSON.stringify(DISK_COMMAND)}`,
    ],
    ["init args", "&& (!has(c.args) || size(c.args) == 0)"],
    [
      "init env from elsewhere, or more than one",
      "!has(c.envFrom) && has(c.env) && size(c.env) == 1",
    ],
    [
      "init env beyond the disk size",
      "c.env.all(e, e.name == 'WERFT_DOCKER_DISK_BYTES' && !has(e.valueFrom) && has(e.value) && e.value.matches('^[0-9]+$'))",
    ],
    [
      "more than one init mount",
      "has(c.volumeMounts) && size(c.volumeMounts) == 1",
    ],
    [
      "an init mount other than the docker disk",
      "c.volumeMounts.all(m, m.name == 'docker-disk' && m.mountPath == '/disk' && !has(m.subPath) && !has(m.subPathExpr))",
    ],
    [
      "a writable init root",
      "has(c.securityContext.readOnlyRootFilesystem) && c.securityContext.readOnlyRootFilesystem",
    ],
    [
      "an init capability added",
      "'ALL' in c.securityContext.capabilities.drop && !has(c.securityContext.capabilities.add)",
    ],
    [
      "an init container without the RuntimeDefault seccomp profile",
      "has(c.securityContext.seccompProfile) && c.securityContext.seccompProfile.type == 'RuntimeDefault'",
    ],
    [
      "a container beyond the worker and docker",
      "size(object.spec.containers) == 2 && object.spec.containers.all(c, c.name in ['worker', 'docker'])",
    ],
    // Each container's clause by itself: the same words guard both.
    [
      "a docker container that does not name its seccomp profile Unconfined",
      "filter(c, c.name == 'docker').all(c, has(c.securityContext)\n  && has(c.securityContext.seccompProfile) && c.securityContext.seccompProfile.type == 'Unconfined')",
    ],
    [
      "a worker container that does not name its seccomp profile RuntimeDefault",
      "filter(c, c.name == 'worker').all(c, has(c.securityContext)\n  && has(c.securityContext.seccompProfile) && c.securityContext.seccompProfile.type == 'RuntimeDefault')",
    ],
    [
      "docker env from elsewhere",
      "filter(c, c.name == 'docker').all(c, !has(c.envFrom)",
    ],
    ["a named docker env from elsewhere", "c.env.all(e, !has(e.valueFrom)"],
    [
      "worker env from elsewhere",
      "filter(c, c.name == 'worker').all(c, !has(c.envFrom)",
    ],
    [
      "another DOCKER_HOST",
      "e.name != 'DOCKER_HOST' || (has(e.value) && e.value == 'unix:///run/docker-sock/docker.sock')",
    ],
    ["a device", "!has(c.volumeDevices)"],
    ["a DRA claim", "!has(object.spec.resourceClaims)"],
    ["a container's DRA claim", "!has(c.resources.claims)"],
    [
      "a requested resource other than cpu, memory and ephemeral-storage",
      "c.resources.requests.all(r, r in ['cpu', 'memory', 'ephemeral-storage'])",
    ],
    [
      "a resource limit other than cpu, memory and ephemeral-storage",
      "c.resources.limits.all(r, r in ['cpu', 'memory', 'ephemeral-storage'])",
    ],
    ["an ephemeral container", "size(object.spec.ephemeralContainers) == 0"],
    ["privileged outside the docker container", "c.name == 'docker' ||"],
    [
      "a worker container that drops less than ALL",
      "'ALL' in c.securityContext.capabilities.drop",
    ],
    [
      "a ServiceAccount token",
      "has(object.spec.automountServiceAccountToken) && !object.spec.automountServiceAccountToken",
    ],
    [
      "another ServiceAccount",
      `object.spec.serviceAccountName == "ap-werft-worker"`,
    ],
    ["another docker image", `c.image == "${DOCKER_IMAGE}"`],
  ];
  for (const [what, words] of RULES) {
    if (!expressions.some((e) => e.includes(words))) {
      fail(`the docker namespace's policy does not refuse ${what}`);
    }
  }
  const scope = (policy: Rendered | undefined) =>
    JSON.stringify({
      failurePolicy: policy?.spec?.failurePolicy,
      rules: policy?.spec?.matchConstraints?.resourceRules,
    });
  const WANT_SCOPE = JSON.stringify({
    failurePolicy: "Fail",
    rules: [
      {
        apiGroups: [""],
        apiVersions: ["v1"],
        operations: ["CREATE", "UPDATE"],
        resources: ["pods", "pods/ephemeralcontainers"],
      },
    ],
  });
  const noPrivileged = find(
    manifests,
    "ValidatingAdmissionPolicy",
    "ap-werft-workers-no-privileged-",
  );
  for (const [label, policy] of [
    ["docker namespace", dockerPods],
    ["worker namespace", noPrivileged],
  ] as const) {
    if (scope(policy) !== WANT_SCOPE) {
      fail(`the ${label} policy is ${scope(policy)}`);
    }
  }
  if (
    !(noPrivileged?.spec?.validations ?? []).some((v: { expression: string }) =>
      v.expression.includes("c.securityContext.privileged"),
    )
  ) {
    fail("the worker namespace policy does not refuse a privileged container");
  }
  const binding = (all: Rendered[], policy: string) => {
    const found = all.find(
      (m) =>
        m.kind === "ValidatingAdmissionPolicyBinding" &&
        m.spec?.policyName.startsWith(policy),
    );
    return JSON.stringify({
      actions: found?.spec?.validationActions,
      match: found?.spec?.matchResources,
    });
  };
  const inNamespaces = (values: string[]) => ({
    namespaceSelector: {
      matchExpressions: [
        { key: "kubernetes.io/metadata.name", operator: "In", values },
      ],
    },
  });
  const WORKER_LABELS = {
    "app.kubernetes.io/part-of": "werft",
    "app.kubernetes.io/component": "worker",
    "werft.installation": INSTALLATION,
  };
  const oldInstall = helm("template", [...vm, ...ENABLED]);
  const WANT_BINDINGS: [string, Rendered[], unknown][] = [
    ["ap-werft-docker-pods-", manifests, inNamespaces([DOCKER])],
    ["ap-werft-workers-no-privileged-", manifests, inNamespaces([WORKERS])],
    [
      "ap-werft-workers-no-privileged-",
      oldInstall.ok ? parse(oldInstall.out) : [],
      {
        ...inNamespaces([RELEASE]),
        objectSelector: { matchLabels: WORKER_LABELS },
      },
    ],
  ];
  for (const [policy, all, match] of WANT_BINDINGS) {
    const want = JSON.stringify({ actions: ["Deny"], match });
    if (binding(all, policy) !== want) {
      fail(`${policy} is bound as ${binding(all, policy)}, not ${want}`);
    }
  }

  // What the scheduler and the workers have in the docker namespace.
  const side = JSON.stringify(dockerSide(manifests));
  const WANT_SIDE = JSON.stringify({
    levels: { [DOCKER]: "privileged" },
    fenced: [DOCKER],
    bound: [DOCKER],
    runs: DOCKER_IMAGE,
    env: { EXECUTION_K8S_DOCKER_NAMESPACE: DOCKER },
  });
  if (side !== WANT_SIDE) fail(`on, draws ${side}, not ${WANT_SIDE}`);
  // The Docker check reads one Node or the VM's RuntimeClass at a time,
  // across the cluster, and nothing else; the api shows its result.
  const reader = manifests.filter((m) =>
    /^ap-werft-scheduler-docker-check-[0-9a-f]{10}$/.test(m.metadata.name),
  );
  const WANT_RULES = JSON.stringify([
    { apiGroups: [""], resources: ["nodes"], verbs: ["get"] },
    {
      apiGroups: ["node.k8s.io"],
      resources: ["runtimeclasses"],
      resourceNames: [VM],
      verbs: ["get"],
    },
  ]);
  if (
    JSON.stringify(reader.map((m) => m.kind).sort()) !==
      JSON.stringify(["ClusterRole", "ClusterRoleBinding"]) ||
    JSON.stringify(reader.find((m) => m.rules)?.rules) !== WANT_RULES ||
    JSON.stringify(reader.find((m) => m.subjects)?.subjects) !==
      JSON.stringify([
        {
          kind: "ServiceAccount",
          name: "ap-werft-scheduler",
          namespace: RELEASE,
        },
      ])
  ) {
    fail(`the Docker check's rights are ${JSON.stringify(reader)}`);
  }
  const clusterRoles = manifests.filter((m) => m.kind === "ClusterRole");
  if (clusterRoles.length !== 1) {
    fail(
      `docker on makes ${clusterRoles.length} ClusterRoles, not its check's alone`,
    );
  }
  const apiEnv: { name: string; value?: string }[] =
    find(manifests, "Deployment", "ap-werft-api")?.spec?.template?.spec
      ?.containers?.[0]?.env ?? [];
  if (
    apiEnv.find((e) => e.name === "EXECUTION_K8S_DOCKER_NAMESPACE")?.value !==
    DOCKER
  ) {
    fail("the api is not told that docker is on");
  }
  // The docker Pod's shape the scheduler builds: the image the rule admits.
  const shapeOf = (args: string[]) => {
    const { ok, out } = helm("template", args);
    if (!ok) return `(render failed) ${out.slice(0, 300)}`;
    const env = schedulerEnv(parse(out));
    return JSON.stringify(
      Object.fromEntries(
        [
          "EXECUTION_K8S_DOCKER_IMAGE",
          "EXECUTION_K8S_DOCKER_DISK_MB",
          "EXECUTION_K8S_DOCKER_MEMORY_MB",
          "EXECUTION_K8S_DOCKER_CPUS",
          "EXECUTION_K8S_DOCKER_STORAGE_CLASS",
        ].map((name) => [name, env[name] ?? null]),
      ),
    );
  };
  const admitted = schedulerEnv(manifests).EXECUTION_K8S_DOCKER_IMAGE;
  for (const [label, args, want] of [
    [
      "as left",
      on,
      { image: admitted, disk: "8192", memory: "2048", cpus: "1", sc: null },
    ],
    [
      "sized",
      [
        ...on,
        ...["--set", "worker.vm.docker.diskMb=4096"],
        ...["--set", "worker.vm.docker.memoryMb=1024"],
        ...["--set", "worker.vm.docker.cpus=1.5"],
        ...["--set", "worker.vm.docker.storageClass=gp3"],
      ],
      { image: admitted, disk: "4096", memory: "1024", cpus: "1.5", sc: "gp3" },
    ],
  ] as const) {
    const wantText = JSON.stringify({
      EXECUTION_K8S_DOCKER_IMAGE: want.image,
      EXECUTION_K8S_DOCKER_DISK_MB: want.disk,
      EXECUTION_K8S_DOCKER_MEMORY_MB: want.memory,
      EXECUTION_K8S_DOCKER_CPUS: want.cpus,
      EXECUTION_K8S_DOCKER_STORAGE_CLASS: want.sc,
    });
    const got = shapeOf([...args]);
    if (got !== wantText) {
      fail(`${label}, the scheduler is told ${got}, not ${wantText}`);
    }
  }
  if (
    !/@sha256:[a-f0-9]{64}$/.test(admitted ?? "") ||
    !JSON.stringify(
      manifests.filter((m) => m.kind === "ValidatingAdmissionPolicy"),
    ).includes(`c.image == \\"${admitted}\\"`)
  ) {
    fail(
      `the docker Pod rule does not admit the image the scheduler runs, ${admitted}`,
    );
  }

  // The start script: one immutable ConfigMap in the docker namespace, named
  // for files/docker-start.sh as it is, the name the scheduler and the rule
  // both have; the scheduler cannot touch ConfigMaps there.
  const script = readFileSync(join(chart, "files/docker-start.sh"), "utf8");
  const scriptHash = createHash("sha256").update(script).digest("hex");
  const start = schedulerEnv(manifests).EXECUTION_K8S_DOCKER_START_CONFIGMAP;
  const startMaps = manifests.filter(
    (m) => m.kind === "ConfigMap" && m.metadata.name.includes("docker-start"),
  ) as (Rendered & { immutable?: boolean; data?: Record<string, string> })[];
  if (
    start !== `ap-werft-docker-start-${scriptHash.slice(0, 16)}` ||
    JSON.stringify(
      startMaps.map((m) => [
        m.metadata.name,
        m.metadata.namespace,
        m.immutable,
        m.data,
      ]),
    ) !== JSON.stringify([[start, DOCKER, true, { "docker-start.sh": script }]])
  ) {
    fail(
      `the start script is not one immutable ConfigMap in ${DOCKER} named for its hash, as the scheduler is told (${start})`,
    );
  }
  // The networks dockerd makes take the Pod's MTU, read where the script runs.
  for (const part of [
    'mtu=$(cat "$sys/class/net/eth0/mtu"',
    '--mtu="$mtu"',
    '--default-network-opt="bridge=com.docker.network.driver.mtu=$mtu"',
  ]) {
    if (!script.includes(part)) {
      fail(`the start script does not give dockerd the Pod's MTU: ${part}`);
    }
  }
  if (!expressions.some((e) => e.includes(`v.configMap.name == "${start}"`))) {
    fail(`the docker Pod rule admits a ConfigMap other than ${start}`);
  }
  const dockerRole = find(manifests, "Role", "ap-werft-scheduler", DOCKER);
  if (!dockerRole || JSON.stringify(dockerRole.rules).includes("configmaps")) {
    fail("the scheduler's Role in the docker namespace names ConfigMaps");
  }
  // One character more in the script: another name, rule digest and so
  // isolation stamp.
  const edited = join(mkdtempSync(join(tmpdir(), "docker-start-")), "werft");
  cpSync(chart, edited, { recursive: true });
  appendFileSync(join(edited, "files/docker-start.sh"), "#");
  const moved = helm("template", on, edited);
  const movedEnv = moved.ok ? schedulerEnv(parse(moved.out)) : {};
  for (const name of [
    "EXECUTION_K8S_DOCKER_START_CONFIGMAP",
    "EXECUTION_K8S_DOCKER_POLICY_DIGEST",
  ]) {
    if (!movedEnv[name] || movedEnv[name] === schedulerEnv(manifests)[name]) {
      fail(`a changed start script leaves ${name} as it was`);
    }
  }
  rmSync(dirname(edited), { force: true, recursive: true });
  if (
    JSON.stringify(
      find(manifests, "RoleBinding", "ap-werft-scheduler", DOCKER)?.subjects,
    ) !==
    JSON.stringify([
      {
        kind: "ServiceAccount",
        name: "ap-werft-scheduler",
        namespace: RELEASE,
      },
    ])
  ) {
    fail("no RoleBinding of the scheduler in it");
  }
  const ports = (namespace: string) =>
    (
      find(manifests, "NetworkPolicy", "ap-werft-worker", namespace)?.spec
        ?.egress ?? []
    ).flatMap((rule: { ports: { port: number }[] }) =>
      rule.ports.map((p) => p.port),
    );
  if (JSON.stringify(ports(DOCKER)) !== JSON.stringify([3128, 3129])) {
    fail(
      `its worker NetworkPolicy lets out to ports ${JSON.stringify(ports(DOCKER))}, not the proxy's alone`,
    );
  }
  if (!ports(WORKERS).includes(3200)) {
    fail(
      "allowDirectGateway no longer reaches the worker namespace (the check is broken)",
    );
  }
  const peersOf = (name: string, port: number) =>
    JSON.stringify(
      (find(manifests, "NetworkPolicy", name)?.spec?.ingress ?? []).filter(
        (rule: { ports: { port: number }[] }) =>
          rule.ports.some((p) => p.port === port),
      ),
    );
  if (
    !peersOf("ap-werft-egress-proxy", 3128).includes(
      `"kubernetes.io/metadata.name":"${DOCKER}"`,
    )
  ) {
    fail("the egress proxy takes no connection from the docker namespace");
  }
  if (peersOf("ap-werft-api", 3200).includes(DOCKER)) {
    fail("the api takes connections from the docker namespace directly");
  }

  // What the Docker check tries: the Services as they are drawn, the internal
  // one too though allowDirectGateway opens it to the other workers.
  const targets = schedulerEnv(manifests).EXECUTION_K8S_DOCKER_GATE_TARGETS;
  const tried = (targets ?? "").split(" ").map((entry) => {
    const [, name = "", service = "", port] =
      /^([a-z-]+)=([a-z0-9-]+):(\d+)$/.exec(entry) ?? [];
    const drawn = find(manifests, "Service", service)?.spec?.ports?.some(
      (p: { port: number }) => p.port === Number(port),
    );
    return drawn ? name : `${entry} (no such Service)`;
  });
  if (tried.sort().join(" ") !== "api authorizer internal") {
    fail(`the Docker check tries ${targets}: ${tried.join(", ")}`);
  }

  // The rules' digest: a hash, and another once the rules are drawn otherwise.
  const digestOf = (args: string[]) => {
    const { ok, out } = helm("template", args);
    if (!ok) return `(render failed) ${out.slice(0, 300)}`;
    return schedulerEnv(parse(out)).EXECUTION_K8S_DOCKER_POLICY_DIGEST;
  };
  const digest = digestOf(on);
  if (!/^[a-f0-9]{64}$/.test(digest ?? "")) {
    fail(`the scheduler's docker policy digest is ${digest}`);
  }
  for (const [label, args] of [
    [
      "another RuntimeClass",
      [...on, "--set", "worker.vm.runtimeClassName=kata-clh"],
    ],
    [
      "another docker image",
      [
        ...on,
        "--set",
        `worker.vm.docker.image=docker@sha256:${"0".repeat(64)}`,
      ],
    ],
    [
      "another worker namespace",
      [...on, "--set", "worker.namespace.name=elsewhere"],
    ],
  ] as const) {
    if (digestOf([...args]) === digest) fail(`the digest stays with ${label}`);
  }

  // A namespace the operator made: no Namespace, the rest as before; NOTES
  // name the labels it needs, and that nothing was read.
  const existing = [...on, "--set", "worker.vm.docker.namespace.create=false"];
  const made = helm("template", existing);
  const without = made.ok ? parse(made.out) : [];
  if (
    without.some((m) => m.kind === "Namespace" && m.metadata.name === DOCKER)
  ) {
    fail("create=false still makes the namespace");
  }
  if (!without.some((m) => m.kind === "ValidatingAdmissionPolicy")) {
    fail("create=false drops the policies");
  }
  const notes = helm("install", existing).out;
  for (const words of [
    "No session runs Docker on this version yet.",
    `with a Pod in namespace ${DOCKER} on RuntimeClass\n  ${VM};`,
    `${PSA}enforce: privileged`,
    `whether RuntimeClass ${VM} exists is not checked`,
    "before turning docker off or renaming",
  ]) {
    if (!notes.includes(words)) fail(`NOTES do not say "${words}"`);
  }
  if (
    !helm("install", [...vm, ...ENABLED]).out.includes(
      "holds\n  worker-labelled Pods only",
    )
  ) {
    fail(
      "NOTES do not say the rule holds only worker Pods in the release namespace",
    );
  }

  // Refused.
  const REFUSED: [string, string[], string][] = [
    [
      "on without the VM's RuntimeClass",
      [...workers, "--set", "worker.vm.docker.enabled=true"],
      "needs worker.vm.runtimeClassName",
    ],
    [
      "on with NetworkPolicy off",
      [...on, "--set", "networkPolicy.enabled=false"],
      "needs networkPolicy.enabled",
    ],
    [
      "on below Kubernetes 1.30",
      [...on, "--kube-version", "1.29.9"],
      "needs Kubernetes 1.30 or newer (got v1.29.9)",
    ],
    [
      "the release namespace as the docker namespace",
      [...on, "--set", `worker.vm.docker.namespace.name=${RELEASE}`],
      "must be a namespace of its own",
    ],
    [
      "the worker namespace as the docker namespace",
      [...on, "--set", `worker.vm.docker.namespace.name=${WORKERS}`],
      "must be a namespace of its own",
    ],
    [
      "on as text",
      [...workers, ...vm, "--set-string", "worker.vm.docker.enabled=true"],
      'worker.vm.docker.enabled must be true or false (got "true")',
    ],
    [
      "on without an image",
      [...workers, ...vm, "--set", "worker.vm.docker.enabled=true"],
      "first empties the docker namespace and deletes it), or name your own image",
    ],
    [
      "a docker image by tag",
      [...on, "--set", "worker.vm.docker.image=docker:29-dind"],
      "worker.vm.docker.image must name an image by digest",
    ],
  ];
  for (const [label, args, words] of REFUSED) {
    const { ok, out } = helm("template", args);
    if (ok || !out.includes(words))
      fail(`${label}: not refused with "${words}"`);
  }

  // Against a cluster: the RuntimeClass, and what a deployed scheduler says
  // docker used.
  const kinds = [
    ...manifests,
    { apiVersion: "v1", kind: "ServiceAccount" },
    { apiVersion: "apps/v1", kind: "Deployment" },
    { apiVersion: "v1", kind: "Pod" },
    { apiVersion: "v1", kind: "PersistentVolumeClaim" },
    { apiVersion: "v1", kind: "Secret" },
    { apiVersion: "node.k8s.io/v1", kind: "RuntimeClass" },
  ].map(({ apiVersion, kind }) => ({ apiVersion, kind }));
  const account: FakeObject = {
    apiVersion: "v1",
    kind: "ServiceAccount",
    metadata: { name: "default", namespace: RELEASE },
  };
  const runtimeClass: FakeObject = {
    apiVersion: "node.k8s.io/v1",
    kind: "RuntimeClass",
    metadata: { name: VM },
  };
  const scheduler = (env: Record<string, string>): FakeObject => ({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "ap-werft-scheduler", namespace: RELEASE },
    spec: {
      template: {
        spec: {
          containers: [
            {
              name: "scheduler",
              env: Object.entries({
                EXECUTION_K8S_NAMESPACE: WORKERS,
                ...env,
              }).map(([name, value]) => ({ name, value })),
            },
          ],
        },
      },
    },
  });
  const sessionIn = (namespace: string): FakeObject => ({
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name: "worker-1",
      namespace,
      labels: { ...WORKER_LABELS, "werft.session-execution-id": "exec-1" },
    },
  });
  const against = (objects: FakeObject[], args: string[]) =>
    helmTemplateAgainst({
      args: ["-f", ciDigests, "--is-upgrade", ...workers, ...vm, ...args],
      chart,
      kinds,
      namespace: RELEASE,
      objects: [account, ...objects],
    });
  const renamed = (name: string) => [
    ...ENABLED,
    "--set",
    `worker.vm.docker.namespace.name=${name}`,
  ];
  const turnedOn = { EXECUTION_K8S_DOCKER_NAMESPACE: DOCKER };
  const SCENES: [
    string,
    FakeObject[],
    string[],
    ReturnType<typeof dockerSide>,
  ][] = [
    [
      "turned off",
      [scheduler(turnedOn)],
      [],
      {
        levels: { [DOCKER]: "restricted" },
        fenced: [DOCKER],
        bound: [DOCKER],
        runs: "nothing",
        env: { EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE: DOCKER },
      },
    ],
    [
      "off, the old namespace still holding a session",
      [
        scheduler({ EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE: DOCKER }),
        sessionIn(DOCKER),
      ],
      [],
      {
        levels: { [DOCKER]: "restricted" },
        fenced: [DOCKER],
        bound: [DOCKER],
        runs: "nothing",
        env: { EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE: DOCKER },
      },
    ],
    [
      "off, the old namespace empty",
      [scheduler({ EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE: DOCKER })],
      [],
      { levels: {}, fenced: [], bound: [], runs: null, env: {} },
    ],
    [
      "renamed",
      [scheduler(turnedOn)],
      renamed("werft-docker-2"),
      {
        levels: { [DOCKER]: "restricted", "werft-docker-2": "privileged" },
        fenced: [DOCKER, "werft-docker-2"],
        bound: ["werft-docker-2", DOCKER],
        runs: DOCKER_IMAGE,
        env: {
          EXECUTION_K8S_DOCKER_NAMESPACE: "werft-docker-2",
          EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE: DOCKER,
        },
      },
    ],
  ];
  for (const [label, objects, args, want] of SCENES) {
    const { ok, out } = await against([runtimeClass, ...objects], args);
    const got = ok
      ? JSON.stringify(dockerSide(parse(out)))
      : `render failed: ${out.slice(0, 1500)}`;
    if (got !== JSON.stringify(want)) {
      fail(`${label}: draws ${got}, not ${JSON.stringify(want)}`);
    }
  }
  const REFUSED_AGAINST: [string, FakeObject[], string[], string][] = [
    [
      "a cluster without the RuntimeClass",
      [],
      ENABLED,
      `the cluster has no RuntimeClass "${VM}"`,
    ],
    [
      "renamed again while sessions leave the first",
      [
        runtimeClass,
        scheduler({
          EXECUTION_K8S_DOCKER_NAMESPACE: "werft-docker-2",
          EXECUTION_K8S_PREVIOUS_DOCKER_NAMESPACE: DOCKER,
        }),
        sessionIn(DOCKER),
      ],
      renamed("werft-docker-3"),
      `docker sessions are still leaving ${DOCKER}`,
    ],
  ];
  for (const [label, objects, args, words] of REFUSED_AGAINST) {
    const { ok, out } = await against(objects, args);
    if (ok || !out.includes(words)) {
      fail(`${label}: not refused with "${words}":\n${out.slice(0, 1500)}`);
    }
  }
  return errors;
}
