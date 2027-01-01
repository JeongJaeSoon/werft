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
  databaseOf,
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
    record: async (check, began) => {
      if (
        (check.podUid && rows.some((row) => row.podUid === check.podUid)) ||
        (began !== undefined &&
          check.verdict === "passed" &&
          rows.some(
            (row) =>
              row.kind === check.kind &&
              row.checkedAt >= began &&
              (row.verdict === "failed" || row.details.session),
          ))
      ) {
        return false;
      }
      rows.push({ ...check, checkedAt: clock.now });
      return true;
    },
  };
  return { checks, clock, rows };
}

const HELD: DockerGateEvidence = {
  expectedTargets: ["api"],
  impersonation: "held",
  ipv6: "held",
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
  slotDevices: "clear",
  spoofing: "held",
  unknownTargets: [],
};

function keeper(change: Partial<DockerCluster> = {}) {
  const store = memoryChecks();
  // Each at an instant of its own, as the database stamps them.
  const now = store.checks.now;
  store.checks.now = async () => {
    store.clock.now = new Date(store.clock.now.getTime() + 1);
    return now();
  };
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
    complete: true,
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

test("while no check can pass, one a day is made, however often the scheduler starts", async () => {
  const { make, state, tick, verdicts } = keeper({ complete: false });
  state.evidence = { ...HELD, probe: null };
  await tick();
  await tick(23 * 60);
  await tick(59, make());
  expect(verdicts()).toEqual(["unproven"]);
  await tick(1, make());
  expect(verdicts()).toEqual(["unproven", "unproven"]);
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

test("other settings, and a pass from before this start, close the gate before the first check ends", async () => {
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
  await make().tick();
  expect(rows.slice(1)).toMatchObject([
    {
      details: { restarted: true },
      fingerprint: "settings",
      reasonCodes: ["probe_unreadable"],
      verdict: "unproven",
    },
  ]);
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
  // Told of once, however long the Pod runs on.
  const after = rows.length;
  await tick(1);
  expect(rows).toHaveLength(after);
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

test("a check does not open the gate over a failure another scheduler stored since it began, and the gate is checked again", async () => {
  const ends: ((run: DockerCheckRun) => void)[] = [];
  const { checks, gate, lines, state, verdicts } = keeper({
    check: () => new Promise((resolve) => ends.push(resolve)),
  });
  await gate.tick();
  while (ends.length === 0) await Bun.sleep(1);
  // The one it overlaps with, over the same store.
  await checks.record({
    details: { session: true },
    fingerprint: "settings",
    kind: "docker",
    reasonCodes: ["same_kernel_as_node"],
    verdict: "failed",
  });
  ends[0]?.({ evidence: HELD, node: "node-a" });
  await gate.settled();
  expect(verdicts()).toEqual(["failed"]);
  expect(lines.map(({ message }) => message)).not.toContain("Docker gate open");
  state.pods = [];
  await gate.tick();
  while (ends.length === 1) await Bun.sleep(1);
});

/** A check that ends when told to, and a store whose writes a test holds. */
function held() {
  const ends: ((run: DockerCheckRun) => void)[] = [];
  const kept = keeper({
    check: () => new Promise((resolve) => ends.push(resolve)),
  });
  const { checks } = kept;
  const record = checks.record;
  const state = { refuse: false, wait: Promise.resolve() };
  checks.record = async (check, began) => {
    if (state.refuse) throw new Error("no database");
    const stored = await record(check, began);
    await state.wait;
    return stored;
  };
  const end = () => ends.shift()?.({ evidence: HELD, node: "node-a" });
  return { ...kept, end, ends, store: state };
}

test("a check that ends while a session's failure is being stored does not open the gate", async () => {
  const { end, gate, state, store, verdicts } = held();
  await gate.tick();
  const { promise, resolve } = Promise.withResolvers<void>();
  store.wait = promise;
  state.pods = [pod()];
  state.boundary = "broken";
  const second = gate.tick();
  while (verdicts().length === 0) await Bun.sleep(1);
  end();
  await gate.settled();
  resolve();
  await second;
  expect(verdicts()).toEqual(["failed"]);
});

test("a session's failure seen while a pass is being stored is stored after it", async () => {
  const { end, gate, state, store, verdicts } = held();
  await gate.tick();
  const { promise, resolve } = Promise.withResolvers<void>();
  store.wait = promise;
  end();
  while (verdicts().length === 0) await Bun.sleep(1);
  state.pods = [pod()];
  state.boundary = "broken";
  const second = gate.tick();
  await Bun.sleep(5);
  expect(verdicts()).toEqual(["passed"]);
  resolve();
  await second;
  expect(verdicts()).toEqual(["passed", "failed"]);
});

test("a session's failure that could not be stored still holds the gate closed, and is stored first when it can be", async () => {
  const { end, ends, gate, rows, state, store, verdicts } = held();
  await gate.tick();
  state.pods = [pod(), pod({ name: "other", uid: "other" })];
  state.boundary = "broken";
  store.refuse = true;
  await expect(gate.tick()).rejects.toThrow("no database");
  // The Pod is gone by the time the database answers again.
  state.pods = [];
  store.refuse = false;
  end();
  await gate.settled();
  expect(verdicts()).toEqual([]);
  await gate.tick();
  expect(rows).toMatchObject([
    { details: { session: true }, node: "node-a", verdict: "failed" },
  ]);
  // Only then is it checked again, and once stored it is not stored again.
  expect(ends).toHaveLength(1);
  end();
  await gate.settled();
  await gate.tick();
  expect(verdicts()).toEqual(["failed", "passed"]);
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
      `UNKNOWN  node port 10250 over IPv6 was not determined: this Pod has no IPv6 address
WARNING  node port 2222 over IPv6: an address not confirmed to be the node's answers a Pod with the worker labels
WARNING  node port 22 answers a Pod with the worker labels over IPv6: a worker can reach its own node
${logOf({
  reached: ["api 10.96.0.7:3000", "metadata 169.254.169.254:80"],
  verdict: "reachable",
  version: "v0.7.0",
})}`,
    ),
  ).toEqual({
    nodePorts: [22, 10250],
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

/** The chart's check Jobs over a store: what each upgrade runs, and found. */
function upgrades() {
  const { checks, clock, rows } = memoryChecks();
  const pods: { job: string; log: string; pod: Pod }[] = [];
  let read = workerCheckReader(checks, "agents");
  const minutes = (n: number) => {
    clock.now = new Date(clock.now.getTime() + n * MINUTE);
  };
  return {
    checks,
    rows,
    /** The migrate Job of an install or upgrade that runs these. */
    async due(...jobs: string[]) {
      minutes(1);
      await checks.record({
        details: { due: { jobs, since: clock.now.toISOString() } },
        fingerprint: "v2",
        kind: "worker",
        reasonCodes: ["probe_unreadable"],
        verdict: "unproven",
      });
    },
    /** A Job's Pod, made a minute later, that says so or stays in `phase`. */
    pod(job: string, said: string, phase = "Succeeded", version = "v2") {
      minutes(1);
      const uid = `${job}-${pods.length + 1}`;
      const reached = said === "reachable" ? ["api 10.96.0.7:3000"] : [];
      pods.push({
        job,
        log: logOf({ reached, verdict: said, version }),
        pod: {
          metadata: {
            creationTimestamp: clock.now.toISOString(),
            name: uid,
            uid,
          },
          spec: { containers: [] },
          status: { phase },
        },
      });
      return uid;
    },
    /** As after a restart, with nothing remembered. */
    restart() {
      read = workerCheckReader(checks, "agents");
    },
    async verdict() {
      await read({
        list: async (_, __, selector) =>
          pods
            .filter(({ job }) => job === selector?.["job-name"])
            .map(({ pod }) => pod) as never,
        podLog: async (_, name) =>
          pods.find(({ pod }) => pod.metadata.name === name)?.log ?? null,
      });
      return rows.at(-1)?.verdict;
    },
  };
}

test("an upgrade passes once every check it runs has ended and held, stored once", async () => {
  const { due, pod, restart, rows, verdict } = upgrades();
  pod("check", "isolated");
  expect(await verdict()).toBeUndefined();
  await due("check", "check-vm");
  expect(await verdict()).toBe("unproven");
  const standard = pod("check", "isolated");
  // While the highest level's check is still to come.
  expect(await verdict()).toBe("unproven");
  const vm = pod("check-vm", "isolated");
  expect(await verdict()).toBe("passed");
  await verdict();
  restart();
  await verdict();
  expect(rows).toHaveLength(2);
  expect(rows[1]).toMatchObject({
    details: { nodePorts: [10250], reached: [] },
    fingerprint: "v2",
    kind: "worker",
    podUid: `${standard} ${vm}`,
    reasonCodes: [],
  });
});

test("a check that did not end leaves the upgrade without a pass", async () => {
  for (const phase of ["Pending", "Running", "Failed"]) {
    const { due, pod, verdict } = upgrades();
    await due("check", "check-vm");
    pod("check", "isolated");
    pod("check-vm", "isolated", phase);
    expect([phase, await verdict()]).toEqual([phase, "unproven"]);
  }
  const { due, pod, verdict } = upgrades();
  await due("check");
  pod("check", "isolated");
  pod("check", "isolated", "Failed");
  expect(await verdict()).toBe("unproven");
});

test("a check left from before the upgrade counts neither for it nor against it", async () => {
  const { due, pod, verdict } = upgrades();
  await due("check", "check-vm");
  pod("check", "isolated");
  pod("check-vm", "isolated");
  expect(await verdict()).toBe("passed");
  // The same version again: the last run's Pods stand until the next ones.
  await due("check", "check-vm");
  expect(await verdict()).toBe("unproven");
  pod("check", "isolated");
  expect(await verdict()).toBe("unproven");
  pod("check-vm", "reachable");
  expect(await verdict()).toBe("failed");
  // The highest level is turned off: its Job stays, and is not asked any more.
  await due("check");
  expect(await verdict()).toBe("unproven");
  pod("check", "isolated");
  expect(await verdict()).toBe("passed");
});

test("a place one check reached is stored before the others end, and stays in the whole", async () => {
  const { due, pod, rows, verdict } = upgrades();
  await due("check", "check-vm");
  pod("check", "reachable");
  expect(await verdict()).toBe("failed");
  expect(rows.at(-1)).toMatchObject({
    details: { nodePorts: [10250], reached: ["api"] },
    reasonCodes: ["network_reached", "probe_unreadable"],
  });
  pod("check-vm", "isolated");
  expect(await verdict()).toBe("failed");
  expect(rows).toHaveLength(3);
  expect(rows.at(-1)?.reasonCodes).toEqual(["network_reached"]);
});

test("a check that could not tell, and one of another version, make no pass", async () => {
  for (const [said, version] of [
    ["unproven", "v2"],
    ["isolated", "v1"],
    ["no result", "v2"],
  ] as const) {
    const { due, pod, verdict } = upgrades();
    await due("check", "check-vm");
    pod("check", "isolated");
    pod("check-vm", said, "Succeeded", version);
    expect([said, await verdict()]).toEqual([said, "unproven"]);
  }
});

test("without the checks an upgrade named, nothing is stored", async () => {
  const { checks, pod, rows, verdict } = upgrades();
  await checks.record({
    details: {},
    fingerprint: "v2",
    kind: "worker",
    reasonCodes: ["probe_unreadable"],
    verdict: "unproven",
  });
  pod("check", "isolated");
  await verdict();
  expect(rows).toHaveLength(1);
});

test("results read while another upgrade begins are not stored over it", async () => {
  const { checks, due, pod, rows, verdict } = upgrades();
  await due("check");
  pod("check", "isolated");
  const last = checks.last;
  let asked = 0;
  checks.last = async (kind) => {
    asked += 1;
    if (asked === 2) await due("check");
    return last(kind);
  };
  await verdict();
  expect(rows.map((row) => row.verdict)).toEqual(["unproven", "unproven"]);
});

test("the database the check tries is the scheduler's own, by host and port alone", () => {
  for (const [url, host, port] of [
    ["postgresql://someone@db.internal:6432/werft", "db.internal", 6432],
    ["postgresql://someone@db.internal/werft", "db.internal", 5432],
    ["postgresql://someone@[fd00::5]/werft", "fd00::5", 5432],
    // No host leaves it unknown, which never counts as closed.
    ["postgresql:///werft?host=/run/postgresql", "", 5432],
    [undefined, "", 5432],
  ] as const) {
    expect(databaseOf(url)).toEqual({ host, name: "database", port });
  }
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
