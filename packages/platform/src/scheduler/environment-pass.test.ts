import { describe, expect, test } from "bun:test";
import type {
  EnvironmentBuildStore,
  EnvironmentFacts,
  RunningEnvironment,
} from "../environments/index.ts";
import {
  ENVIRONMENT_BUILD_LIMIT_MS,
  ENVIRONMENT_WITNESS_LIMIT_MS,
} from "./environment-pass.ts";
import type {
  ExecutionBackend,
  ExecutionObservation,
  LaunchIntent,
} from "./ports/execution-backend.ts";
import type { SchedulerStore } from "./ports/scheduler-store.ts";
import { runScheduler } from "./session-scheduler.ts";

const NOW = new Date("2027-01-02T03:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const facts = (over: Partial<EnvironmentFacts> = {}): EnvironmentFacts => ({
  workspaceId: "w1",
  repositoryId: "web",
  plan: { hash: "p1", commands: ["bun install"], env: {} } as never,
  commitSha: "c1",
  baseHash: "b1",
  askedAt: null,
  wantedAt: ago(60_000),
  latest: null,
  secretNames: [],
  ...over,
});
const standing = (
  over: Partial<RunningEnvironment> = {},
): RunningEnvironment => ({
  id: "e1",
  operationId: "environment-e1",
  image: "sha256:worker",
  state: "running",
  fetched: true,
  reportedAt: null,
  startedAt: ago(60_000),
  ...over,
});

/** One pass over an installation with `slots` of which `active` are taken. */
async function pass(
  given: {
    slots?: number;
    active?: number;
    waiting?: number;
    build?: RunningEnvironment | null;
    seen?: Partial<ExecutionObservation>;
    candidates?: EnvironmentFacts[];
    terminate?: "terminated" | "stopping";
    ensureFails?: boolean;
  } = {},
) {
  const did: string[] = [];
  const ensured: LaunchIntent[] = [];
  let build = given.build ?? null;
  const lane: EnvironmentBuildStore = {
    standing: async () => build,
    candidates: async () => given.candidates ?? [],
    start: async (next, { stops }) => {
      did.push(`start ${next.repositoryId} after ${stops} stops`);
      build = standing({ startedAt: NOW });
      return build;
    },
    issueNonce: async () => "nonce",
    end: async (_id, state) => void did.push(`end ${state}`),
    released: async () => void did.push("released"),
  };
  const waiting = Array.from({ length: given.waiting ?? 0 }, (_, i) => ({
    sessionId: `s${i}`,
    owner: "o",
    source: "o",
    since: NOW,
    line: NOW,
    releasedAt: null,
    waitedMs: 0,
    long: false,
  }));
  const calls: Partial<Record<keyof SchedulerStore, unknown>> = {
    acquirePassLock: async () => ({
      signal: new AbortController().signal,
      release: async () => {},
    }),
    inspectDemand: async () => ({
      activeExecutionCount: given.active ?? 0,
      waiting,
      owners: [{ owner: "o", running: 0, releasedAt: null, lastSource: null }],
      truncated: false,
    }),
    // No slot this pass gives it: what counts is that it waits.
    reserveLaunch: async () => null,
    idleWorkers: async () => ({ idle: [], stopping: [] }),
    personWaits: async () => ({ later: [], parking: 0 }),
  };
  // What a pass asks of an installation with nothing in it.
  const store = new Proxy(calls, {
    get: (of, name: keyof SchedulerStore) => of[name] ?? (async () => []),
  }) as unknown as SchedulerStore;
  const backend = {
    kind: "local_docker",
    resolveImage: async () => "sha256:worker",
    listManaged: async () =>
      build === null
        ? []
        : [
            {
              executionId: build.id,
              generation: 1,
              providerRef: "c1",
              sessionId: build.id,
              state: "running",
              current: true,
            },
          ],
    inspect: async () => ({
      found: true,
      state: "running",
      providerRef: "c1",
      observedAt: NOW,
      ...given.seen,
    }),
    terminate: async () => {
      did.push("terminate");
      return { outcome: given.terminate ?? "terminated", providerRef: "c1" };
    },
    listWorkspaces: async () => [
      { id: "v1", sessionId: "e1", createdAt: new Date() },
      { id: "v2", sessionId: "s1", createdAt: new Date() },
    ],
    removeWorkspace: async (id: string) => {
      did.push(`remove ${id}`);
      return { outcome: "removed" };
    },
    ensureExecution: async (intent: LaunchIntent) => {
      if (given.ensureFails) throw new Error("docker unavailable");
      ensured.push(intent);
      return { created: true, providerRef: "c2", state: "running" };
    },
  } as unknown as ExecutionBackend;
  const quiet = () => {};
  await runScheduler({
    backend,
    store,
    environments: { store: lane, minReleaseAgeDays: async () => 3 },
    image: "worker",
    installedIsolation: { standard: true, highest: false },
    logger: { debug: quiet, info: quiet, warn: quiet, error: quiet } as never,
    now: () => NOW,
    resources: { cpus: 1, memoryBytes: 1, pidsLimit: 1 },
    slotLimit: given.slots ?? 2,
  });
  return { did, ensured };
}

describe("starting a preparation", () => {
  test("runs it in a slot of no session, marked as what it is", async () => {
    const { did, ensured } = await pass({ active: 1, candidates: [facts()] });
    expect(did).toEqual(["start web after 0 stops"]);
    expect(ensured).toHaveLength(1);
    expect(ensured[0]).toMatchObject({
      environment: true,
      forPerson: false,
      image: "sha256:worker",
      runtime: "standard",
      sessionId: "e1",
      warm: true,
    });
  });

  test("leaves the last slot to a session that runs or waits", async () => {
    const candidates = [facts()];
    expect((await pass({ active: 2, candidates })).did).toEqual([]);
    expect((await pass({ active: 1, waiting: 1, candidates })).did).toEqual([]);
  });

  test("passes over a repository whose commands name a secret", async () => {
    const plan = { hash: "p1", commands: ["login $TOKEN_A"], env: {} } as never;
    const named = facts({ plan, secretNames: ["TOKEN_A"] });
    expect((await pass({ candidates: [named] })).did).toEqual([]);
  });

  test("takes what was asked for first, then what has waited longest", async () => {
    const late = facts({ repositoryId: "late" });
    const early = facts({ repositoryId: "early", wantedAt: ago(120_000) });
    const asked = facts({ repositoryId: "asked", askedAt: ago(1) });
    const first = async (candidates: EnvironmentFacts[]) =>
      (await pass({ candidates })).did;
    expect(await first([late, early])).toEqual(["start early after 0 stops"]);
    expect(await first([late, early, asked])).toEqual([
      "start asked after 0 stops",
    ]);
  });

  test("counts the stops in a row, which lengthen the wait", async () => {
    const latest = {
      state: "stopped",
      planHash: "p1",
      baseHash: "b1",
      startedAt: ago(11 * 60_000),
      discarded: false,
      blockedUntil: null,
      stops: 2,
    } as const;
    expect((await pass({ candidates: [facts({ latest })] })).did).toEqual([
      "start web after 2 stops",
    ]);
  });

  test("one that could not be started is no failure of the repository", async () => {
    expect(
      (await pass({ candidates: [facts()], ensureFails: true })).did,
    ).toEqual(["start web after 0 stops", "end stopped"]);
  });
});

describe("seeing to the one that stands", () => {
  const over = ["terminate", "remove v1", "released"];

  test("leaves one at work alone, and starts no second", async () => {
    const at = await pass({ build: standing(), candidates: [facts()] });
    expect(at.did).toEqual([]);
  });

  test("gives its room to a session, and does not call that a failure", async () => {
    const build = standing();
    const way = ["end stopped", ...over];
    expect((await pass({ build, active: 1, waiting: 1 })).did).toEqual(way);
    expect((await pass({ build, active: 2 })).did).toEqual(way);
  });

  test.each([
    ["exited at its commands", true, { state: "terminated" }, "failed"],
    [
      "could not go on for a reason of Werft's",
      true,
      { state: "terminated", exitCode: 1 },
      "stopped",
    ],
    ["exited with no repository", false, { state: "terminated" }, "stopped"],
    ["is gone", true, { found: false, state: "unknown" }, "stopped"],
    ["has settings of before", true, { stale: true }, "stopped"],
    [
      "has no node to run on",
      true,
      { state: "pending", unschedulable: { message: "0/1 nodes" } },
      "stopped",
    ],
  ] as const)("ends one whose worker %s", async (_, fetched, seen, state) => {
    const { did } = await pass({ build: standing({ fetched }), seen });
    expect(did).toEqual([`end ${state}`, ...over]);
  });

  test("ends one that ran too long", async () => {
    const build = standing({ startedAt: ago(ENVIRONMENT_BUILD_LIMIT_MS) });
    expect((await pass({ build })).did).toEqual(["end failed", ...over]);
  });

  test("keeps the record of a finished one until every proxy answered, and no longer than that takes", async () => {
    const reported = standing({ reportedAt: ago(1000) });
    expect((await pass({ build: reported })).did).toEqual([
      "terminate",
      "remove v1",
    ]);
    const unanswered = standing({
      reportedAt: ago(ENVIRONMENT_WITNESS_LIMIT_MS),
    });
    expect((await pass({ build: unanswered })).did).toEqual([
      "end stopped",
      ...over,
    ]);
    const ready = standing({ state: "ready", reportedAt: ago(1000) });
    expect((await pass({ build: ready })).did).toEqual(over);
  });

  test("waits out a container that is still stopping", async () => {
    const build = standing({ state: "failed" });
    const { did } = await pass({ build, terminate: "stopping" });
    expect(did).toEqual(["terminate"]);
  });
});
