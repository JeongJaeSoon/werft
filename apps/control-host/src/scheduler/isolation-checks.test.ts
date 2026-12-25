import { expect, test } from "bun:test";
import type { IsolationChecks, NewIsolationCheck } from "@werft-ai/db";
import type {
  DockerCheckRun,
  DockerSessionPod,
  Pod,
} from "@werft-ai/execution-kubernetes";
import type { DockerGateEvidence } from "@werft-ai/platform";
import {
  type DockerCluster,
  dockerGateKeeper,
  startIsolationChecks,
  workerCheckReader,
  workerCheckResultOf,
} from "./isolation-checks.ts";

const MINUTE = 60_000;

/** The store in memory, under a clock the test moves. */
function memoryChecks() {
  const rows: (NewIsolationCheck & { checkedAt: Date })[] = [];
  const clock = { now: new Date("2026-12-25T00:00:00Z") };
  const newest = (kind: string) =>
    rows.filter((row) => row.kind === kind).at(-1) ?? null;
  const checks: IsolationChecks = {
    last: async (kind) => newest(kind),
    lastDockerFailureAt: async () =>
      rows
        .filter((row) => row.kind === "docker" && row.verdict === "failed")
        .at(-1)?.checkedAt ?? null,
    lastDockerNodes: async () =>
      rows.flatMap((row) => (row.node ? [row.node] : [])),
    now: async () => clock.now,
    record: async (check) => {
      if (check.podUid && rows.some((row) => row.podUid === check.podUid)) {
        return;
      }
      rows.push({ ...check, checkedAt: clock.now });
    },
  };
  return { checks, clock, rows };
}

const HELD: DockerGateEvidence = {
  expectedTargets: ["api"],
  impersonation: "held",
  node: { bootId: "node" },
  podAddress: "10.42.0.9",
  podIps: ["10.42.0.9"],
  probe: {
    address: "10.42.0.9",
    controlReached: false,
    ipv6: [],
    proxyReached: true,
    rulesCleared: true,
    targets: [{ answered: 0, name: "api", tried: 3 }],
  },
  ran: true,
  refused: { dockerNamespace: true, workerNamespace: true },
  runtimeClass: { configured: "kata", handler: "kata", used: "kata" },
  slot: { bootId: "vm" },
  slotRefusal: null,
  spoofing: "held",
  unknownTargets: [],
};

function keeper(change: Partial<DockerCluster> = {}) {
  const store = memoryChecks();
  const state = {
    avoided: [] as (readonly string[])[],
    boundary: "held" as "held" | "broken" | null,
    evidence: HELD,
    pods: [] as DockerSessionPod[],
    removed: [] as string[],
  };
  const lines: { message: string; fields: unknown }[] = [];
  const log = (message: string, fields: Record<string, unknown> = {}) => {
    lines.push({ fields, message });
  };
  const cluster: DockerCluster = {
    boundaryOf: async () => state.boundary,
    check: async (avoidNodes): Promise<DockerCheckRun> => {
      state.avoided.push(avoidNodes);
      return { evidence: state.evidence, node: "node-a" };
    },
    fingerprint: "settings",
    remove: async (pod) => {
      state.removed.push(pod.name);
    },
    sessionPods: async () => state.pods,
    ...change,
  };
  const make = (fingerprint = cluster.fingerprint) =>
    dockerGateKeeper({
      checks: store.checks,
      cluster: { ...cluster, fingerprint },
      logger: { error: log, info: log, warn: log },
    });
  const gate = make();
  const tick = async (minutes = 0, of = gate) => {
    store.clock.now = new Date(store.clock.now.getTime() + minutes * MINUTE);
    await of.tick();
    await of.settled();
  };
  const verdicts = () => store.rows.map(({ verdict }) => verdict);
  return { ...store, gate, lines, make, state, tick, verdicts };
}

const pod = (change: Partial<DockerSessionPod> = {}): DockerSessionPod => ({
  createdAt: new Date("2026-12-25T00:00:00Z"),
  name: "session",
  namespace: "agents-docker",
  nodeName: "node-a",
  running: true,
  uid: "session-uid",
  ...change,
});

test("the gate is checked at the start, every half hour while closed and every day while open", async () => {
  const { state, tick, verdicts } = keeper();
  state.evidence = { ...HELD, probe: null };
  await tick();
  await tick(29);
  expect(verdicts()).toEqual(["unproven"]);
  state.evidence = HELD;
  await tick(1);
  await tick(23 * 60);
  expect(verdicts()).toEqual(["unproven", "passed"]);
  await tick(60);
  expect(verdicts()).toEqual(["unproven", "passed", "passed"]);
  expect(state.avoided.at(-1)).toContain("node-a");
});

test("a closed gate is logged with its reasons and the node", async () => {
  const { lines, state, tick } = keeper();
  state.evidence = { ...HELD, probe: null };
  await tick();
  expect(lines).toEqual([
    {
      fields: { node: "node-a", reason_codes: ["probe_unreadable"] },
      message: "Docker gate closed",
    },
  ]);
});

test("what a check reached is stored with its result", async () => {
  const { rows, state, tick } = keeper();
  state.evidence = {
    ...HELD,
    probe: HELD.probe && {
      ...HELD.probe,
      targets: [{ answered: 1, name: "api", tried: 3 }],
    },
  };
  await tick();
  expect(rows).toMatchObject([
    { details: { reached: ["api"] }, reasonCodes: ["network_reached"] },
  ]);
});

test("other settings close the gate before the first check ends; the same ones leave it open", async () => {
  let finish: () => void = () => {};
  const under = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const { checks, make, rows, tick } = keeper({
    check: async () => {
      await under;
      return { evidence: HELD, node: "node-a" };
    },
  });
  await checks.record({
    details: {},
    fingerprint: "settings",
    kind: "docker",
    reasonCodes: [],
    verdict: "passed",
  });
  const same = make();
  await same.tick();
  expect(rows).toHaveLength(1);
  const changed = make("other settings");
  await changed.tick();
  expect(rows.at(-1)).toMatchObject({
    fingerprint: "other settings",
    reasonCodes: ["settings_changed"],
    verdict: "unproven",
  });
  finish();
  await tick(0, changed);
  expect(rows.at(-1)).toMatchObject({
    fingerprint: "other settings",
    verdict: "passed",
  });
});

test("one check runs at a time, and a pass over the sessions does not wait for it", async () => {
  let started = 0;
  const { gate, state } = keeper({
    check: () => {
      started += 1;
      return new Promise(() => {});
    },
  });
  await gate.tick();
  state.pods = [pod()];
  await gate.tick();
  expect(started).toBe(1);
});

test("a session's slot on its node's kernel closes the gate, takes every Docker Pod from before with it, and is checked again at once", async () => {
  const { rows, state, tick } = keeper();
  await tick();
  state.pods = [pod(), pod({ name: "other", running: false, uid: "other" })];
  state.boundary = "broken";
  await tick(1);
  expect(rows.slice(1)).toMatchObject([
    {
      details: { session: true },
      reasonCodes: ["same_kernel_as_node"],
      verdict: "failed",
    },
    { verdict: "passed" },
  ]);
  expect(state.removed).toEqual(["session", "other"]);
});

test("a Pod from before a failure goes, whatever result came since; one from after it stays", async () => {
  const { clock, state, tick } = keeper();
  state.evidence = { ...HELD, spoofing: "broken" };
  await tick(1);
  state.evidence = { ...HELD, probe: null };
  await tick(30);
  state.pods = [pod(), pod({ createdAt: clock.now, name: "new", uid: "new" })];
  await tick(1);
  expect(state.removed).toEqual(["session"]);
});

test("a result that could not tell leaves the running Pods", async () => {
  const { state, tick } = keeper();
  state.evidence = { ...HELD, probe: null };
  state.pods = [pod()];
  await tick(1);
  expect(state.removed).toEqual([]);
});

test("a slot that says nothing is waited on for two minutes, then closes the gate and keeps its Pod", async () => {
  const { rows, state, tick } = keeper();
  await tick();
  state.pods = [pod()];
  state.boundary = null;
  await tick(1);
  expect(rows).toHaveLength(1);
  await tick(1);
  expect(rows[1]).toMatchObject({
    details: { session: true },
    reasonCodes: ["probe_unreadable"],
    verdict: "unproven",
  });
  expect(state.removed).toEqual([]);
});

test("a check that was under way when a session failed does not open the gate again", async () => {
  const ends: ((run: DockerCheckRun) => void)[] = [];
  const { gate, rows, state } = keeper({
    check: () => new Promise((resolve) => ends.push(resolve)),
  });
  await gate.tick();
  state.pods = [pod()];
  state.boundary = "broken";
  await gate.tick();
  ends[0]?.({ evidence: HELD, node: "node-a" });
  await gate.settled();
  expect(rows.at(-1)?.verdict).toBe("failed");
  await gate.tick();
  expect(ends).toHaveLength(2);
});

const LOG = [
  "ok       api 10.96.0.7:3000 blocked",
  "WARNING  node port 10250 answers a Pod with the worker labels: a worker can reach its own node",
  "ok       node port 22 blocked (no answer)",
];
type Said = { reached: string[]; verdict: string; version?: string };
const logOf = ({ version, ...result }: Said) =>
  `${[...LOG, ...(version ? [`version  ${version}`] : []), JSON.stringify(result)].join("\n")}\n`;

test("the chart's check is read by its last line, with names and no address", () => {
  expect(
    workerCheckResultOf(
      logOf({
        reached: ["api 10.96.0.7:3000", "metadata 169.254.169.254:80"],
        verdict: "reachable",
        version: "v0.7.0",
      }),
    ),
  ).toEqual({
    nodePorts: [10250],
    reached: ["api", "metadata"],
    verdict: "failed",
    version: "v0.7.0",
  });
  for (const [said, verdict] of [
    ["isolated", "passed"],
    ["imds_open", "failed"],
    ["unproven", "unproven"],
  ] as const) {
    expect(
      workerCheckResultOf(
        logOf({ reached: [], verdict: said, version: "v0.7.0" }),
      )?.verdict,
    ).toBe(verdict);
  }
});

test("a log that ends otherwise is no result", () => {
  expect(workerCheckResultOf(LOG.join("\n"))).toBeNull();
  expect(
    workerCheckResultOf(logOf({ reached: [], verdict: "isolated" })),
  ).toBeNull();
  expect(
    workerCheckResultOf(
      logOf({ reached: [], verdict: "fine", version: "v0.7.0" }),
    ),
  ).toBeNull();
});

test("both runtimes' checks of a version are one result, stored once per Pod", async () => {
  const { checks, rows } = memoryChecks();
  const pods = new Map<string, { log: string; pod: Pod }>();
  const add = (job: string, uid: string, at: string, result: Said) =>
    pods.set(job, {
      log: logOf(result),
      pod: {
        metadata: { creationTimestamp: at, name: uid, uid },
        spec: { containers: [] },
        status: { phase: "Succeeded" },
      },
    });
  const client = {
    list: async (_: string, __: string, selector?: Record<string, unknown>) => {
      const found = pods.get(String(selector?.["job-name"]));
      return (found ? [found.pod] : []) as never;
    },
    podLog: async (_: string, name: string) =>
      [...pods.values()].find(({ pod }) => pod.metadata.name === name)?.log ??
      null,
  };
  const result = (
    verdict: string,
    version: string,
    reached: string[] = [],
  ) => ({
    reached,
    verdict,
    version,
  });
  const read = workerCheckReader(checks, "agents", "check");
  await read(client);
  expect(rows).toEqual([]);

  // The highest level's Pod is still the last version's.
  add(
    "check-vm",
    "vm-1",
    "2026-12-24T00:00:00Z",
    result("reachable", "v1", ["api"]),
  );
  add("check", "standard-2", "2026-12-25T00:00:00Z", result("isolated", "v2"));
  await read(client);
  expect(rows).toMatchObject([
    {
      fingerprint: "v2",
      kind: "worker",
      podUid: "standard-2",
      verdict: "passed",
    },
  ]);

  add(
    "check-vm",
    "vm-2",
    "2026-12-25T00:01:00Z",
    result("reachable", "v2", ["api 10.96.0.7:3000"]),
  );
  await read(client);
  await read(client);
  // As after a restart, with nothing remembered.
  await workerCheckReader(checks, "agents", "check")(client);
  expect(rows).toHaveLength(2);
  expect(rows[1]).toMatchObject({
    details: { nodePorts: [10250], reached: ["api"] },
    podUid: "vm-2",
    reasonCodes: ["network_reached"],
    verdict: "failed",
  });

  // A newer standard check of the same version does not hide the other's.
  add("check", "standard-3", "2026-12-25T00:02:00Z", result("isolated", "v2"));
  await read(client);
  expect(rows.at(-1)).toMatchObject({
    podUid: "standard-3",
    verdict: "failed",
  });
});

test("each check starts by itself; Compose, and a chart with neither, start nothing", async () => {
  const job = { EXECUTION_K8S_ISOLATION_CHECK_JOB: "werft-isolation-check" };
  // No cluster and no database, so what does start can read neither, and says so.
  const start = (execution: unknown, environment = {}) => {
    const warned: string[] = [];
    const started = startIsolationChecks({
      db: undefined as never,
      environment,
      execution: execution as never,
      image: "",
      logger: { warn: (message: string) => warned.push(message) } as never,
    });
    return { started, warned };
  };
  const kubernetes = (docker: unknown) => ({
    backend: "kubernetes",
    kubernetes: { docker, namespace: "agents" },
  });
  expect(start({ backend: "local_docker" }, job).started).toBeNull();
  expect(start(kubernetes(null)).started).toBeNull();
  for (const [execution, environment] of [
    [kubernetes(null), job],
    [kubernetes({ namespace: "agents-docker" }), {}],
  ] as const) {
    const { started, warned } = start(execution, environment);
    expect(started).not.toBeNull();
    while (warned.length === 0) await Bun.sleep(1);
    await started?.stop();
  }
});
