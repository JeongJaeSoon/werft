import { afterEach, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  createPostgresIsolationChecks,
  type Database,
  type IsolationChecks,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  ANNOTATIONS,
  dockerFingerprintOf,
  KubernetesApiError,
  LABELS,
} from "@werft-ai/execution-kubernetes";
import {
  FakeKubernetes,
  testConfig,
} from "@werft-ai/execution-kubernetes/testing";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { isolationResultsReader } from "../api/isolation-results.ts";
import { isolationCheckDueMain } from "../cli/isolation-check-due.ts";
import { startIsolationChecks } from "./isolation-checks.ts";

// The scheduler's isolation checks from the database to the cluster and back,
// as `main.ts` starts them: only the API server is a stand-in.

const NODE = "ip-10-0-1-23.ap-northeast-1.compute.internal";
const NODE_ADDRESS = "10.0.1.23";
const NODE_BOOT = crypto.randomUUID();
const JOB = "ap-werft-isolation-check";
const ENVIRONMENT = {
  DATABASE_URL: "postgres://127.0.0.7:6543/werft",
  EXECUTION_K8S_DOCKER_NAMESPACE: "agents-docker",
  EXECUTION_K8S_ISOLATION_CHECK_JOB: JOB,
  WERFT_VERSION: "v0.7.0",
};
const config = {
  ...testConfig("agents", "prod"),
  docker: {
    cpus: 1,
    diskBytes: 1024 ** 3,
    gateTargets: [],
    image: `docker@sha256:${"d".repeat(64)}`,
    memoryBytes: 1024 ** 3,
    namespace: "agents-docker",
    policyDigest: "digest",
    startConfigMap: "werft-docker-start",
    storageClass: null,
  },
  // An address, so nothing is looked up.
  egressProxyUrl: "http://127.0.0.1:3128",
  vmRuntimeClassName: "kata",
};

/** Knows one node, and refuses every Pod the Docker check asks for. */
class Cluster extends FakeKubernetes {
  async request(_method: string, path: string) {
    if (path === `/api/v1/nodes/${NODE}`) {
      return { status: { nodeInfo: { bootID: NODE_BOOT } } };
    }
    throw new Error("no answer");
  }

  override async create(...args: Parameters<FakeKubernetes["create"]>) {
    if (args[2].metadata.name.startsWith("ap-docker-check-")) {
      if (args[0] === "agents-docker") {
        this.dockerChecks += 1;
        this.dockerAsked = JSON.stringify(args[2]);
      }
      throw new KubernetesApiError(
        500,
        "POST",
        "",
        `node ${NODE} (${NODE_ADDRESS}) said no`,
      );
    }
    return super.create(...args);
  }

  dockerChecks = 0;
  /** The last Docker check's Pod, as it was asked for. */
  dockerAsked = "";
}

let pg: PGlite;
let db: Database;
let checks: IsolationChecks;
let cluster: Cluster;

beforeEach(async () => {
  pg = await migratedPGlite();
  db = drizzle(pg, { schema });
  checks = createPostgresIsolationChecks(db);
  cluster = new Cluster();
});
afterEach(() => pg.close());

/** Starts the checks, waits until `done`, and stops them. */
async function run(
  done: () => Promise<boolean> | boolean,
  kubernetes: typeof config = config,
) {
  const started = startIsolationChecks({
    cluster: cluster.asClient(),
    db,
    environment: ENVIRONMENT,
    execution: { backend: "kubernetes", kubernetes } as never,
    image: `worker@sha256:${"c".repeat(64)}`,
    logger: { error() {}, info() {}, warn() {} } as never,
  });
  const deadline = Date.now() + 10_000;
  while (!(await done())) {
    if (Date.now() > deadline) throw new Error("the checks did not get there");
    await Bun.sleep(2);
  }
  await started?.stop();
}
/** One look over the cluster, with the check it starts, if any, given time. */
const look = (kubernetes?: typeof config) => {
  const before = cluster.calls.length;
  let quiet = 0;
  let seen = before;
  return run(() => {
    quiet =
      cluster.calls.length > before && cluster.calls.length === seen
        ? quiet + 1
        : 0;
    seen = cluster.calls.length;
    return quiet > 50;
  }, kubernetes);
};

const rows = () =>
  db
    .select()
    .from(schema.isolationChecks)
    .orderBy(schema.isolationChecks.checkedAt);
const told = () => isolationResultsReader(checks, ENVIRONMENT)();
const passed = (fingerprint = dockerFingerprintOf(config)) =>
  checks.record({
    details: {},
    fingerprint,
    kind: "docker",
    reasonCodes: [],
    verdict: "passed",
  });
/** Moves the database's clock alone; what is stored keeps its own time. */
const databaseClock = (ahead: string) =>
  pg.exec(`
    CREATE SCHEMA IF NOT EXISTS clock;
    CREATE OR REPLACE FUNCTION clock.clock_timestamp() RETURNS timestamptz VOLATILE LANGUAGE sql
      AS $$ SELECT pg_catalog.clock_timestamp() + interval '${ahead}' $$;
    SET search_path = clock, pg_catalog, public;
  `);

test("a pass from before a start, for these settings or others, closes the gate and they are checked", async () => {
  await passed();
  expect((await told()).docker_gate?.state).toBe("open");
  await run(async () => (await rows()).length === 3);
  expect((await told()).docker_gate?.state).toBe("closed");

  await passed();
  const other = { ...config, vmRuntimeClassName: "kata-clh" };
  await run(async () => (await rows()).length === 6, other);
  expect(
    (await rows()).map(({ details, fingerprint, reasonCodes, verdict }) => [
      fingerprint,
      verdict,
      details.restarted === true,
      reasonCodes.includes("settings_changed"),
    ]),
  ).toEqual([
    [dockerFingerprintOf(config), "passed", false, false],
    [dockerFingerprintOf(config), "unproven", true, false],
    [dockerFingerprintOf(config), "unproven", false, false],
    [dockerFingerprintOf(config), "passed", false, false],
    [dockerFingerprintOf(other), "unproven", false, true],
    [dockerFingerprintOf(other), "unproven", false, false],
  ]);
  expect((await told()).docker_gate?.state).toBe("closed");
});

test("a pass is a week old by the database's clock", async () => {
  await passed();
  await databaseClock("8 days");
  expect((await told()).docker_gate).toMatchObject({
    reason_codes: ["check_expired"],
    state: "closed",
  });
});

test("this version checks Docker once a day, across starts", async () => {
  await run(async () => (await rows()).length === 1);
  await databaseClock("23 hours");
  await look();
  expect(cluster.dockerChecks).toBe(1);
  await databaseClock("24 hours");
  await run(async () => (await rows()).length === 2);
  expect(cluster.dockerChecks).toBe(2);
});

test("the check tries the database this scheduler is on", async () => {
  await run(async () => (await rows()).length === 1);
  expect(cluster.dockerAsked).toContain("database tcp 127.0.0.7 6543");
});

test("a session's new Pod under a doomed one's name stays, and no node name or address leaves the database", async () => {
  await cluster.create("agents-docker", "pods", {
    metadata: {
      annotations: { [ANNOTATIONS.docker]: "true" },
      labels: {
        [LABELS.component]: "worker",
        [LABELS.installation]: "prod",
        [LABELS.partOf]: "werft",
      },
      name: "session",
    },
    spec: { containers: [], nodeName: NODE },
  });
  cluster.setPhase("agents-docker", "session", "Running");
  cluster.logs.set(
    "session",
    `werft-docker-gate: boot_id=${NODE_BOOT} kernel=6.1.0\n`,
  );
  let renewed = "";
  const remove = cluster.delete.bind(cluster);
  cluster.delete = async (...args) => {
    if (renewed === "") {
      renewed = cluster.replace("agents-docker", "pods", "session");
    }
    return remove(...args);
  };
  await run(() => renewed !== "");
  expect(
    (await cluster.get("agents-docker", "pods", "session"))?.metadata.uid,
  ).toBe(renewed);
  expect(await rows()).toMatchObject([{ node: NODE, verdict: "failed" }]);
  const answer = JSON.stringify(await told());
  expect(answer).toContain("same_kernel_as_node");
  expect(answer).not.toContain(NODE);
  expect(answer).not.toContain(NODE_ADDRESS);
});

test("what the API server said of a check that did not run reaches no reader", async () => {
  await run(async () => (await rows()).length === 1);
  const answer = await told();
  expect(answer.docker_gate?.state).toBe("closed");
  expect(JSON.stringify([await rows(), answer])).not.toContain(NODE_ADDRESS);
  expect(JSON.stringify(answer)).not.toContain(NODE);
});

/** What the migrate Job runs last. */
const due = async (...argv: string[]) => {
  const out: string[] = [];
  const exit = await isolationCheckDueMain(argv, {
    env: { ...ENVIRONMENT, DATABASE_URL: "postgres://unused" },
    err: () => {},
    openDatabase: async () => ({ close: async () => {}, db }),
    out: (line) => out.push(line),
  });
  return { exit, out };
};
/** A check Job's Pod, made `inMs` from now, that found nothing open. */
const ended = async (job: string, inMs: number) => {
  await cluster.create("agents", "pods", {
    metadata: { labels: { "job-name": job }, name: job },
    spec: { containers: [] },
  });
  cluster.setPhase("agents", job, "Succeeded");
  cluster.age("agents", "pods", job, -inMs);
  cluster.logs.set(
    job,
    'version  v0.7.0\n{"verdict":"isolated","reached":[]}\n',
  );
};
const state = async () => (await told()).worker_isolation_check?.state;

test("the Pod of an earlier check, left behind, passes no later upgrade", async () => {
  await due("--job", JOB, "--job", `${JOB}-vm`);
  await Bun.sleep(5);
  await ended(JOB, 0);
  await ended(`${JOB}-vm`, 0);
  await run(async () => (await state()) === "passed");

  // The same version with one check less, not made yet: what is left of it
  // was stored only with the other's, so the table would take it for new.
  await Bun.sleep(5);
  await due("--job", JOB);
  await look();
  expect(await state()).toBe("unproven");
  expect(
    (await rows())
      .filter(({ kind }) => kind === "worker")
      .map(({ verdict }) => verdict),
  ).toEqual(["unproven", "passed", "unproven"]);
});

test("an upgrade's checks are its migrate Job's to name, and pass once each has ended", async () => {
  await passed();

  expect((await due()).exit).toBe(2);
  expect((await due("--job", "")).exit).toBe(2);
  expect(await state()).toBe("not_checked");
  const { exit, out } = await due("--job", JOB, "--job", `${JOB}-vm`);
  expect(exit).toBe(0);
  expect(JSON.parse(out[0] ?? "")).toEqual({
    jobs: [JOB, `${JOB}-vm`],
    since: expect.any(String),
  });
  await ended(JOB, 60_000);
  await look();
  expect(await state()).toBe("unproven");
  await ended(`${JOB}-vm`, 60_000);
  await run(async () => (await state()) === "passed");
});
