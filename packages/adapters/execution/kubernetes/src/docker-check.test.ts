import { expect, test } from "bun:test";
import { judgeDockerGate } from "@werft-ai/platform";
import { KubernetesApiError } from "./client.ts";
import {
  DOCKER_CHECK_COMPLETE,
  dockerCheckPodFor,
  dockerFingerprintOf,
  listDockerSessionPods,
  removeOldDockerCheckPods,
  runDockerCheck,
  sessionSlotBoundary,
  slotBootOf,
} from "./docker-check.ts";
import { ANNOTATIONS, LABELS } from "./specs.ts";
import { FakeKubernetes } from "./testing/fake-client.ts";
import { testConfig } from "./testing/index.ts";

const docker = {
  cpus: 1,
  diskBytes: 1024 ** 3,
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

type Body = {
  metadata: { name: string; labels: Record<string, string> };
  spec: {
    affinity?: unknown;
    containers: Array<{
      name: string;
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
    if (this.starts && stored) {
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
}

const run = (cluster: Cluster, options: { deadlineMs?: number } = {}) =>
  runDockerCheck({
    avoidNodes: [],
    client: cluster.asClient(),
    config,
    image,
    pollMs: 1,
    resolveHost: async () => ["10.96.0.9"],
    signal: new AbortController().signal,
    ...options,
  });

test("a check where everything read holds is still unproven: what the VM reaches was not tried", async () => {
  const cluster = new Cluster();
  const result = await run(cluster);
  expect(result.evidence).toMatchObject({
    impersonation: null,
    node: { bootId: NODE_BOOT },
    probe: null,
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
    reasonCodes: ["probe_unreadable"],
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
    reasonCodes: ["same_kernel_as_node", "probe_unreadable"],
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
    reasonCodes: ["host_devices_visible", "probe_unreadable"],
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

test("the check's Pod names no Secret, session, claim or environment of a worker's", () => {
  const pod = dockerCheckPodFor(config, {
    avoidNodes: [],
    image,
    proxyAddress: "10.96.0.9",
  }) as unknown as Body;
  const spelled = JSON.stringify(pod);
  expect(spelled).not.toContain("secretKeyRef");
  expect(spelled).not.toContain('"secret"');
  expect(spelled).not.toContain("persistentVolumeClaim");
  expect(pod.spec.containers.find((c) => c.name === "worker")?.env).toEqual([]);
  expect(pod.metadata.labels).toMatchObject({
    [LABELS.component]: "worker",
    [LABELS.gate]: "docker",
    [LABELS.installation]: "prod",
  });
  expect(pod.metadata.labels[LABELS.executionId]).toBeUndefined();
  expect(pod.metadata.labels[LABELS.sessionId]).toBeUndefined();
});

test("the check prefers a node the last ones did not run on", () => {
  const pod = dockerCheckPodFor(config, {
    avoidNodes: ["node-a", "node-b"],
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
    ...(["namespace", "image", "startConfigMap", "policyDigest"] as const).map(
      (key) => ({ ...config, docker: { ...docker, [key]: "other" } }),
    ),
  ]) {
    expect(dockerFingerprintOf(changed)).not.toBe(before);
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
  for (const name of ["old-check", "session"]) {
    cluster.age("agents-docker", "pods", name, 11 * 60_000);
  }
  await removeOldDockerCheckPods(cluster.asClient(), config);
  expect([...cluster.objects.keys()].sort()).toEqual([
    "agents-docker/pods/new-check",
    "agents-docker/pods/session",
  ]);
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
