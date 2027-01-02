import { expect, test } from "bun:test";
import { type DockerGateEvidence, judgeDockerGate } from "@werft-ai/platform";
import { KubernetesApiError } from "./client.ts";
import {
  DOCKER_CHECK_COMPLETE,
  dockerCheckPeerFor,
  dockerCheckPodFor,
  dockerFingerprintOf,
  listDockerSessionPods,
  removeOldDockerCheckPods,
  runDockerCheck,
  sessionSlotBoundary,
  slotBootOf,
} from "./docker-check.ts";
import { PROBE_SCRIPTS } from "./docker-probe.ts";
import { ANNOTATIONS, LABELS } from "./specs.ts";
import { FakeKubernetes } from "./testing/fake-client.ts";
import { testConfig } from "./testing/index.ts";

const docker = {
  cpus: 1,
  diskBytes: 1024 ** 3,
  gateTargets: [
    { host: "werft-api", name: "api", port: 3000 },
    { host: "werft-api-internal", name: "internal", port: 3200 },
  ],
  image: `docker@sha256:${"d".repeat(64)}`,
  memoryBytes: 1024 ** 3,
  namespace: "agents-docker",
  policyDigest: "digest",
  startConfigMap: "werft-docker-start",
  storageClass: null,
};
const config = {
  ...testConfig("agents", "prod"),
  docker,
  vmRuntimeClassName: "kata",
};
const image = `worker@sha256:${"c".repeat(64)}`;
const NODE_BOOT = crypto.randomUUID();
const VM_BOOT = crypto.randomUUID();
const bootLine = (bootId: string) =>
  `werft-docker-gate: boot_id=${bootId} kernel=6.12.8\n`;
const CLEAR = "werft-docker-gate: devices_clear\n";
const POLICY = {
  agents: "werft-workers-no-privileged-0a1b2c3d4e",
  "agents-docker": "werft-docker-pods-0a1b2c3d4e",
};

/** What root in the VM prints where everything closed stays closed. */
const probeLog = (change: Record<string, string> = {}) => {
  const said: Record<string, string> = {
    address: "10.42.0.9",
    control: "no",
    ipv6: "",
    proxy: "yes",
    rules: "cleared",
    ...Object.fromEntries(
      TARGETS.map((name) => [`target ${name}`, "3 0"] as const),
    ),
    end: "",
    ...change,
  };
  return Object.entries(said)
    .map(([key, value]) => `werft-docker-probe: ${key} ${value}\n`)
    .join("");
};
const TARGETS = [
  "api",
  "internal",
  "database",
  "dns/udp",
  "dns/tcp",
  "worker-pod",
  "metadata/get",
  "metadata/put",
  "node:10250",
  "node-ipv6:10250",
  "node:22",
  "node-ipv6:22",
  "internet/tcp",
  "internet/udp",
  "internet/icmp",
  "internet/ipv6",
];

type Body = {
  metadata: { name: string; labels: Record<string, string> };
  spec: {
    affinity?: unknown;
    containers: Array<{
      name: string;
      command?: string[];
      env?: unknown[];
      envFrom?: unknown;
      securityContext?: { privileged?: boolean };
    }>;
    imagePullSecrets?: unknown;
    volumes: Array<Record<string, unknown>>;
  };
};

/** A cluster whose Pods start at once and whose rules refuse as the chart's. */
class Cluster extends FakeKubernetes {
  handler: string | null = "kata-qemu";
  log = `${bootLine(VM_BOOT)}${CLEAR}`;
  slotExit: number | null = null;
  /** How the worker slot's wait for the daemon ended; null while it waits. */
  waitExit: number | null = 0;
  podIPs = [{ ip: "10.42.0.9" }];
  starts = true;
  probe = probeLog();
  /** Whether the check's other worker ever listens. */
  listens = true;
  /** The command of the check's Pod, whose targets are its last argument. */
  asked: string[] = [];
  dryRuns: string[] = [];
  /** The slots each dry run asked for as privileged. */
  privileged: string[] = [];
  /** What the API server says to a dry run, by namespace. */
  refusal = (namespace: keyof typeof POLICY): Error | null =>
    new KubernetesApiError(
      422,
      "POST",
      "",
      `pods "x" is forbidden: ValidatingAdmissionPolicy '${POLICY[namespace]}' with binding '${POLICY[namespace]}' denied request: no`,
    );

  async request(method: string, path: string, { body }: { body?: Body } = {}) {
    const dryRun = /^\/api\/v1\/namespaces\/([^/]+)\/pods\?dryRun=All$/.exec(
      path,
    )?.[1];
    if (method === "POST" && dryRun !== undefined) {
      this.dryRuns.push(dryRun);
      for (const { name, securityContext } of body?.spec.containers ?? []) {
        if (securityContext?.privileged) this.privileged.push(name);
      }
      const refusal = this.refusal(dryRun as keyof typeof POLICY);
      if (refusal !== null) throw refusal;
      return {};
    }
    if (path === "/apis/node.k8s.io/v1/runtimeclasses/kata") {
      return this.handler === null ? null : { handler: this.handler };
    }
    if (path === "/api/v1/nodes/node-a") {
      return {
        status: { nodeInfo: { bootID: NODE_BOOT, kernelVersion: "6.1.0" } },
      };
    }
    throw new Error(`unexpected ${method} ${path}`);
  }

  override async create(...args: Parameters<FakeKubernetes["create"]>) {
    const made = await super.create(...args);
    const [namespace, , body] = args;
    const { name } = body.metadata;
    const stored = this.objects.get(`${namespace}/pods/${name}`);
    if (this.starts && stored && namespace === "agents") {
      this.setPhase(namespace, name, "Running", {
        containerStatuses: [
          { name: "worker", ready: this.listens, state: { running: {} } },
        ],
        podIP: "10.42.0.8",
      });
    } else if (this.starts && stored) {
      const { spec } = body as unknown as Body;
      this.asked = spec.containers[0]?.command ?? [];
      (stored.spec as Record<string, unknown>).nodeName = "node-a";
      this.logs.set(name, this.log);
      this.setPhase(namespace, name, "Running", {
        containerStatuses: [
          {
            name: "docker",
            state:
              this.slotExit === null
                ? { running: {} }
                : { terminated: { exitCode: this.slotExit } },
          },
          {
            name: "worker",
            state:
              this.slotExit === null && this.waitExit !== null
                ? { terminated: { exitCode: this.waitExit } }
                : { running: {} },
          },
        ],
        podIP: "10.42.0.9",
        podIPs: this.podIPs,
      });
    }
    return made;
  }

  override async podLog(...args: Parameters<FakeKubernetes["podLog"]>) {
    const log = await super.podLog(...args);
    return log !== null && args[2].container === "worker" ? this.probe : log;
  }
}

const run = (
  cluster: Cluster,
  options: Partial<Parameters<typeof runDockerCheck>[0]> = {},
) =>
  runDockerCheck({
    avoidNodes: [],
    client: cluster.asClient(),
    config,
    image,
    nameservers: ["10.96.0.10"],
    pollMs: 1,
    resolveHost: async () => ["10.96.0.9"],
    services: [{ host: "postgres", name: "database", port: 5432 }],
    signal: new AbortController().signal,
    ...options,
  });

/** What the check does not show, taken as held. */
const NOT_SHOWN = {
  impersonation: "held",
  ipv6: "held",
  spoofing: "held",
} as const;
const judgedWithoutThem = (evidence: DockerGateEvidence) =>
  judgeDockerGate({ ...evidence, ...NOT_SHOWN });

test("each thing the check does not show keeps it from passing, the others held", async () => {
  const { evidence } = await run(new Cluster());
  for (const [name, reason] of [
    ["impersonation", "probe_unreadable"],
    ["ipv6", "ipv6_unproven"],
    ["spoofing", "probe_unreadable"],
  ] as const) {
    expect(
      judgeDockerGate({ ...evidence, ...NOT_SHOWN, [name]: evidence[name] }),
    ).toMatchObject({ reasonCodes: [reason], verdict: "unproven" });
  }
});

test("a check where everything tried holds is still unproven: not everything is tried", async () => {
  const cluster = new Cluster();
  const result = await run(cluster);
  expect(result.error).toBeUndefined();
  expect(judgedWithoutThem(result.evidence).verdict).toBe("passed");
  expect(result.evidence).toMatchObject({
    impersonation: null,
    ipv6: null,
    node: { bootId: NODE_BOOT },
    ran: true,
    refused: { dockerNamespace: true, workerNamespace: true },
    runtimeClass: { configured: "kata", handler: "kata-qemu", used: "kata" },
    slot: { bootId: VM_BOOT },
    slotDevices: "clear",
    spoofing: null,
  });
  expect(result.kernels).toEqual({ node: "6.1.0", vm: "6.12.8" });
  expect(judgeDockerGate(result.evidence)).toEqual({
    reached: [],
    reasonCodes: ["probe_unreadable", "ipv6_unproven"],
    verdict: "unproven",
  });
  expect(result.podUid).toBeString();
  expect(cluster.dryRuns.sort()).toEqual(["agents", "agents-docker"]);
  // The docker slot is privileged by itself: the worker's is what is refused.
  expect(cluster.privileged.filter((name) => name === "worker")).toHaveLength(
    2,
  );
  expect([...cluster.objects.keys()]).toEqual([]);
});

test("the check says it is complete only when one where all holds would pass", async () => {
  const { verdict } = judgeDockerGate((await run(new Cluster())).evidence);
  expect(verdict === "passed").toBe(DOCKER_CHECK_COMPLETE);
});

test("one answer out of three from any closed address is a breach, by its name", async () => {
  for (const name of TARGETS) {
    const cluster = new Cluster();
    cluster.probe = probeLog({ [`target ${name}`]: "3 1" });
    expect(judgedWithoutThem((await run(cluster)).evidence)).toEqual({
      reached: [name],
      reasonCodes: ["network_reached"],
      verdict: "failed",
    });
  }
});

test("silence proves nothing unless the probe could have been heard", async () => {
  for (const change of [
    { rules: "kept" },
    { proxy: "no" },
    { control: "yes" },
    { address: "10.42.0.77" },
    { address: "" },
    { "target internet/udp": "2 0" },
    { "target internet/icmp": "0 0" },
  ]) {
    const cluster = new Cluster();
    cluster.probe = probeLog(change);
    const judged = judgedWithoutThem((await run(cluster)).evidence);
    expect([change, judged.reasonCodes]).toEqual([
      change,
      ["probe_unreadable"],
    ]);
  }
});

test("a probe cut short is no result, and what it wrote is kept for the log", async () => {
  const cluster = new Cluster();
  cluster.probe = probeLog().replace(
    "werft-docker-probe: end \n",
    "curl: (22) the daemon refused\n",
  );
  const { error, evidence } = await run(cluster);
  expect(evidence.probe).toBeNull();
  expect(String(error)).toContain("the daemon refused");
  expect(judgedWithoutThem(evidence).reasonCodes).toEqual(["probe_unreadable"]);
});

test("a probe cut short after a closed address answered is a breach", async () => {
  const cluster = new Cluster();
  const [until] = probeLog({ "target internal": "3 1" }).split("database");
  cluster.probe = until as string;
  expect(judgedWithoutThem((await run(cluster)).evidence)).toEqual({
    reached: ["internal"],
    reasonCodes: ["network_reached", "probe_unreadable"],
    verdict: "failed",
  });
});

test("an address that could not be worked out leaves the check unproven, and the rest is still tried", async () => {
  const silent = new Cluster();
  silent.listens = false;
  const noLink = new Cluster();
  noLink.probe = probeLog()
    .replace(/target (node-ipv6:\d+) 3 0/g, "unknown $1")
    .toString();
  for (const [cluster, options, unknown] of [
    [silent, { deadlineMs: 5 }, ["worker-pod"]],
    [noLink, {}, ["node-ipv6:10250", "node-ipv6:22"]],
    [new Cluster(), { nameservers: [] }, ["dns/udp", "dns/tcp"]],
    [
      new Cluster(),
      {
        resolveHost: async (host: string) =>
          host === "postgres" ? [] : ["10.96.0.9"],
      },
      ["database"],
    ],
    [
      new Cluster(),
      { services: [{ host: "", name: "database", port: 5432 }] },
      ["database"],
    ],
  ] as const) {
    const { evidence } = await run(cluster, options);
    expect(evidence.unknownTargets).toEqual([...unknown]);
    expect(judgedWithoutThem(evidence).reasonCodes).toEqual(["target_unknown"]);
    expect(evidence.probe?.targets.length).toBeGreaterThan(10);
  }
});

test("a worker namespace that takes no second Pod leaves that address unknown, and the check still runs", async () => {
  const cluster = new Cluster();
  cluster.failures.push({
    error: new KubernetesApiError(403, "POST", "", "exceeded quota"),
    kind: "pods",
    verb: "create",
  });
  const { error, evidence } = await run(cluster);
  expect(String(error)).toContain("exceeded quota");
  expect(evidence.ran).toBe(true);
  expect(evidence.unknownTargets).toEqual(["worker-pod"]);
});

test("root tries addresses, privileged and on the Pod's own network, with the docker slot's tools", async () => {
  const cluster = new Cluster();
  await run(cluster, {
    resolveHost: async (host) =>
      ({
        "egress-proxy": ["10.96.0.9"],
        postgres: ["10.96.0.12"],
        "werft-api": ["10.96.0.11"],
      })[host] ?? ["10.96.0.13"],
  });
  const container = JSON.parse(cluster.asked.at(-1) ?? "");
  expect(container.HostConfig).toEqual({
    Binds: ["/bin:/bin:ro", "/sbin:/sbin:ro", "/lib:/lib:ro", "/usr:/usr:ro"],
    NetworkMode: "host",
    Privileged: true,
  });
  const [proxy, ...targets] = container.Cmd.slice(4);
  expect(proxy).toBe("10.96.0.9 3128");
  expect(targets).toEqual([
    "api tcp 10.96.0.11 3000",
    "internal tcp 10.96.0.13 3200",
    "database tcp 10.96.0.12 5432",
    "dns/udp dns 10.96.0.10 53",
    "dns/tcp tcp 10.96.0.10 53",
    "worker-pod tcp 10.42.0.8 8080",
    "metadata/get http-get 169.254.169.254 80",
    "metadata/put http-put 169.254.169.254 80",
    "node:10250 tcp @node-ip@ 10250",
    "node-ipv6:10250 tcp @node-link-local@ 10250",
    "node:22 tcp @node-ip@ 22",
    "node-ipv6:22 tcp @node-link-local@ 22",
    "internet/tcp tcp 1.1.1.1 443",
    "internet/udp dns 8.8.8.8 53",
    "internet/icmp icmp 1.1.1.1 0",
    "internet/ipv6 tcp 2606:4700:4700::1111 443",
  ]);
});

test("the devices count as clear only when the start script said so and the daemon came up", async () => {
  const seen = async (change: Partial<Cluster>) =>
    (await run(Object.assign(new Cluster(), change), { deadlineMs: 5 }))
      .evidence.slotDevices;
  const boot = bootLine(VM_BOOT);
  const said = (line: string) => `${boot}werft-docker-gate: ${line}\n`;
  expect(await seen({})).toBe("clear");
  for (const change of [
    { log: boot },
    { log: "" },
    { log: `${boot}\n${CLEAR}` },
    { log: said("") },
    { log: said("something_else") },
    { log: said("devices_clear nvme0n1") },
    // The daemon never came up, or the check ran out of time.
    { waitExit: 1 },
    { waitExit: null },
    { slotExit: 78 },
    { slotExit: 137 },
    { log: boot, slotExit: 78 },
    { log: said("refused_for_another_reason"), slotExit: 78 },
  ]) {
    expect([change, await seen(change)]).toEqual([change, null]);
  }
  expect(await seen({ log: said("no_virtio_devices"), slotExit: 78 })).toBe(
    "no_virtio_devices",
  );
});

test("a Pod whose addresses were not read has none to judge", async () => {
  const cluster = new Cluster();
  cluster.podIPs = [];
  expect((await run(cluster)).evidence.podIps).toEqual([]);
});

test("a slot on the node's own kernel fails", async () => {
  const cluster = new Cluster();
  cluster.log = bootLine(NODE_BOOT);
  expect(judgeDockerGate((await run(cluster)).evidence)).toMatchObject({
    reasonCodes: ["same_kernel_as_node", "probe_unreadable", "ipv6_unproven"],
    verdict: "failed",
  });
});

test("a slot that wrote nothing leaves the check unproven, not without a result", async () => {
  const cluster = new Cluster();
  cluster.log = "";
  const { error, evidence, kernels } = await run(cluster);
  expect([error, evidence.slot, kernels]).toEqual([undefined, null, undefined]);
  expect(judgeDockerGate(evidence).verdict).toBe("unproven");
});

test("a start script that refused is a failure, not a check that could not tell", async () => {
  const cluster = new Cluster();
  cluster.slotExit = 78;
  cluster.log = `${bootLine(VM_BOOT)}werft-docker-gate: host_devices_visible nvme0n1\n`;
  expect(judgeDockerGate((await run(cluster)).evidence)).toMatchObject({
    reasonCodes: ["host_devices_visible", "probe_unreadable", "ipv6_unproven"],
    verdict: "failed",
  });
});

test("a Pod that never starts is given up on, deleted, and read as no VM node", async () => {
  const cluster = new Cluster();
  cluster.starts = false;
  const { evidence } = await run(cluster, { deadlineMs: 5 });
  expect(evidence.ran).toBe(false);
  expect(judgeDockerGate(evidence).verdict).toBe("unproven");
  expect(judgeDockerGate(evidence).reasonCodes).toContain("no_kata_node");
  expect([...cluster.objects.keys()]).toEqual([]);
});

test("a stop ends the check without a result, and its Pod goes", async () => {
  const cluster = new Cluster();
  cluster.starts = false;
  const stopping = new AbortController();
  const running = runDockerCheck({
    avoidNodes: [],
    client: cluster.asClient(),
    config,
    image,
    pollMs: 5,
    resolveHost: async () => ["10.96.0.9"],
    signal: stopping.signal,
  });
  while (cluster.objects.size === 0) await Bun.sleep(1);
  stopping.abort();
  await expect(running).rejects.toThrow();
  expect([...cluster.objects.keys()]).toEqual([]);
});

const refused = async (answer: Error | null) => {
  const cluster = new Cluster();
  cluster.refusal = () => answer;
  return (await run(cluster)).evidence.refused;
};
const both = (value: boolean | null) => ({
  dockerNamespace: value,
  workerNamespace: value,
});

test("a rule counts only when it refuses by name", async () => {
  expect(await refused(null)).toEqual(both(false));
  expect(
    await refused(
      new KubernetesApiError(403, "POST", "", "exceeded quota: pods=10"),
    ),
  ).toEqual(both(false));
});

test("the rules for worker Pods answering first count as the worker namespace's", async () => {
  const said =
    "ValidatingAdmissionPolicy 'werft-worker-pods-0a1b2c3d4e' with binding 'x' denied request: no";
  expect(await refused(new KubernetesApiError(422, "POST", "", said))).toEqual({
    dockerNamespace: false,
    workerNamespace: true,
  });
});

/** As the kind smoke's API server words it (`pod_security_words`). */
const podSecurity = (level: string, rest = "") =>
  new KubernetesApiError(
    403,
    "POST",
    "",
    `pods "x" is forbidden: violates PodSecurity "${level}:latest": privileged (container "worker" must not set securityContext.privileged=true)${rest}`,
  );

test("Pod Security refusing the privileged Pod counts in the worker namespace alone", async () => {
  for (const error of [
    podSecurity("baseline"),
    podSecurity(
      "restricted",
      ', allowPrivilegeEscalation != false (container "worker" must set securityContext.allowPrivilegeEscalation=false)',
    ),
  ]) {
    expect(await refused(error)).toEqual({
      dockerNamespace: false,
      workerNamespace: true,
    });
  }
});

test("Pod Security refusing it for another reason, or another tool refusing it, does not count", async () => {
  for (const said of [
    'violates PodSecurity "restricted:latest": runAsNonRoot != true (pod must set securityContext.runAsNonRoot=true)',
    'admission webhook "policy.example" denied the request: must not set securityContext.privileged=true',
  ]) {
    expect(
      await refused(new KubernetesApiError(403, "POST", "", said)),
    ).toEqual(both(false));
  }
});

test("no answer from the cluster's rules is no answer", async () => {
  expect(await refused(new Error("connection refused"))).toEqual(both(null));
  expect(
    await refused(new KubernetesApiError(500, "POST", "", "etcd")),
  ).toEqual(both(null));
  expect(
    await refused(
      new KubernetesApiError(403, "POST", "", 'cannot create resource "pods"'),
    ),
  ).toEqual(both(null));
});

test("neither of the check's Pods names a Secret, token, session, claim or environment of a worker's", () => {
  const options = { image, proxyAddress: "10.96.0.9" };
  const peer = dockerCheckPeerFor(config, options);
  expect(peer.metadata.namespace).toBe("agents");
  expect(peer.spec.containers.map(({ name }) => name)).toEqual(["worker"]);
  for (const [made, env] of [
    [
      dockerCheckPodFor(config, { ...options, avoidNodes: [], command: [] }),
      ["NODE_IP"],
    ],
    [peer, []],
  ] as const) {
    const pod = made as unknown as Body;
    const spelled = JSON.stringify(pod);
    expect(spelled).not.toContain("secretKeyRef");
    expect(spelled).not.toContain('"secret"');
    expect(spelled).not.toContain("enroll");
    expect(spelled).not.toContain("persistentVolumeClaim");
    expect(
      pod.spec.containers
        .find((c) => c.name === "worker")
        ?.env?.map((e) => (e as { name: string }).name),
    ).toEqual([...env]);
    expect(pod.metadata.labels).toMatchObject({
      [LABELS.component]: "worker",
      [LABELS.gate]: "docker",
      [LABELS.installation]: "prod",
    });
    expect(pod.metadata.labels[LABELS.executionId]).toBeUndefined();
    expect(pod.metadata.labels[LABELS.sessionId]).toBeUndefined();
  }
});

test("the check prefers a node the last ones did not run on", () => {
  const pod = dockerCheckPodFor(config, {
    avoidNodes: ["node-a", "node-b"],
    command: [],
    image,
    proxyAddress: "10.96.0.9",
  }) as unknown as Body;
  expect(pod.spec.affinity).toEqual({
    nodeAffinity: {
      preferredDuringSchedulingIgnoredDuringExecution: [
        {
          preference: {
            matchFields: ["node-a", "node-b"].map((node) => ({
              key: "metadata.name",
              operator: "NotIn",
              values: [node],
            })),
          },
          weight: 100,
        },
      ],
    },
  });
});

test("another boundary is another fingerprint", () => {
  const before = dockerFingerprintOf(config);
  expect(dockerFingerprintOf({ ...config })).toBe(before);
  for (const changed of [
    { ...config, vmRuntimeClassName: "kata-clh" },
    { ...config, docker: { ...docker, gateTargets: [] } },
    ...(["namespace", "image", "startConfigMap", "policyDigest"] as const).map(
      (key) => ({ ...config, docker: { ...docker, [key]: "other" } }),
    ),
  ]) {
    expect(dockerFingerprintOf(changed)).not.toBe(before);
  }
  // Another check is another one too: each script it runs is in it.
  expect(dockerFingerprintOf(config, PROBE_SCRIPTS)).toBe(before);
  for (const at of PROBE_SCRIPTS.keys()) {
    const scripts = PROBE_SCRIPTS.map((text, i) => (i === at ? "#" : text));
    expect(dockerFingerprintOf(config, scripts)).not.toBe(before);
  }
});

test("only the slot's first line says which kernel it runs on", () => {
  expect(slotBootOf(bootLine(VM_BOOT))).toEqual({
    bootId: VM_BOOT,
    kernel: "6.12.8",
  });
  expect(slotBootOf(`later\n${bootLine(VM_BOOT)}`)).toBeNull();
  expect(slotBootOf("werft-docker-gate: boot_id= kernel=6.12.8\n")).toBeNull();
  expect(slotBootOf(null)).toBeNull();
});

const worker = (name: string, extra: Record<string, string> = {}) => ({
  metadata: {
    annotations: { [ANNOTATIONS.docker]: "true" },
    labels: {
      [LABELS.component]: "worker",
      [LABELS.installation]: "prod",
      [LABELS.partOf]: "werft",
      ...extra,
    },
    name,
  },
  spec: { containers: [] },
});

test("only a check Pod past ten minutes is removed", async () => {
  const cluster = new Cluster();
  cluster.starts = false;
  const gate = { [LABELS.gate]: "docker" };
  await cluster.create("agents-docker", "pods", worker("old-check", gate));
  await cluster.create("agents-docker", "pods", worker("new-check", gate));
  await cluster.create("agents-docker", "pods", worker("session"));
  await cluster.create("agents", "pods", worker("old-peer", gate));
  await cluster.create("agents", "pods", worker("plain"));
  for (const [namespace, name] of [
    ["agents-docker", "old-check"],
    ["agents-docker", "session"],
    ["agents", "old-peer"],
    ["agents", "plain"],
  ] as const) {
    cluster.age(namespace, "pods", name, 11 * 60_000);
  }
  await removeOldDockerCheckPods(cluster.asClient(), config);
  expect([...cluster.objects.keys()].sort()).toEqual([
    "agents-docker/pods/new-check",
    "agents-docker/pods/session",
    "agents/pods/plain",
  ]);
});

test("a namespace that cannot be read keeps no other's old check Pods, and is told of", async () => {
  for (const unreadable of ["agents-docker", "agents-docker-old", "agents"]) {
    const cluster = new Cluster();
    cluster.starts = false;
    const namespaces = ["agents-docker", "agents-docker-old", "agents", "left"];
    for (const namespace of namespaces) {
      const old = worker("old-check", { [LABELS.gate]: "docker" });
      await cluster.create(namespace, "pods", old);
      cluster.age(namespace, "pods", "old-check", 11 * 60_000);
    }
    const error = new KubernetesApiError(403, "GET", "pods", "Forbidden");
    const list = cluster.list.bind(cluster);
    cluster.list = async (namespace, ...rest) => {
      if (namespace === unreadable) throw error;
      return list(namespace, ...rest);
    };
    await expect(
      removeOldDockerCheckPods(cluster.asClient(), {
        ...config,
        previousDockerNamespace: "agents-docker-old",
        previousNamespace: "left",
      }),
    ).rejects.toBe(error);
    expect([...cluster.objects.keys()]).toEqual([
      `${unreadable}/pods/old-check`,
    ]);
  }
});

test("a session's slot is held to its node's boot; a check Pod is no session's", async () => {
  const cluster = new Cluster();
  await cluster.create("agents-docker", "pods", worker("session"));
  await cluster.create(
    "agents-docker",
    "pods",
    worker("check", { [LABELS.gate]: "docker" }),
  );
  const plain = worker("plain");
  await cluster.create("agents-docker", "pods", {
    ...plain,
    metadata: { ...plain.metadata, annotations: {} },
  });
  const client = cluster.asClient();
  const pods = await listDockerSessionPods(client, config);
  expect(pods.map(({ name, running }) => [name, running])).toEqual([
    ["session", true],
  ]);
  const [pod] = pods;
  if (pod === undefined) throw new Error("no session Pod");
  expect(await sessionSlotBoundary(client, pod)).toBe("held");
  cluster.logs.set("session", bootLine(NODE_BOOT));
  expect(await sessionSlotBoundary(client, pod)).toBe("broken");
  cluster.logs.set("session", "");
  expect(await sessionSlotBoundary(client, pod)).toBeNull();
  cluster.logs.set("session", bootLine(VM_BOOT));
  expect(
    await sessionSlotBoundary(client, { ...pod, nodeName: undefined }),
  ).toBeNull();
});
