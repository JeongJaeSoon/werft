import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type EnsureExecutionResult,
  type ExecutionBackend,
  type ExecutionObservation,
  type ExecutionRef,
  InstallationConfigUnavailableError,
  type LaunchIntent,
  LaunchOutcomeUnknownError,
  type ResourceRef,
  runScheduler,
  type SchedulerLogger,
  type SchedulerOptions,
  type SchedulerRunSummary,
  type TerminateOptions,
  type WarmLaunchIntent,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { eq, isNull } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresSchedulerStore } from "../index.ts";
import * as schema from "../schema.ts";
import {
  executionQueueSamples,
  executions,
  sessions,
  turns,
  unassignedSessions,
  workerImageRefusals,
  workerLaunches,
} from "../schema.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { sessionPinColumns } from "../testing/spec-pins.ts";
import { readPlatformMetrics } from "../usage/metrics-reader.ts";

/** Workers started ahead of any session: whole passes on the real store. */

const RESOURCES = { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 256 };
const NO_ROOM = {
  state: "pending",
  unschedulable: { message: "0/1 nodes are available: 1 Insufficient memory." },
} as const;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: ReturnType<typeof createPostgresSchedulerStore>;
let backend: WarmBackend;
let statements = 0;

const nameOf = (ref: ExecutionRef) => `${ref.executionId}#${ref.generation}`;

type TestPod = {
  intent: LaunchIntent | WarmLaunchIntent;
  sessionId: string | null;
  /** What the provider says of it; running when nothing is. */
  seen: Partial<ExecutionObservation>;
};

/** `calls` is what the pass asked of it. */
class PodBackend implements ExecutionBackend {
  readonly kind = "kubernetes" as const;
  readonly pods = new Map<string, TestPod>();
  readonly calls: string[] = [];
  /** How each Pod made from now on is seen. */
  startsAs: Partial<ExecutionObservation> = {};

  capabilities() {
    return { suspend: false };
  }

  async resolveImage(reference: string) {
    this.calls.push("resolveImage");
    return `sha256:${reference}`;
  }

  async ensureExecution(intent: LaunchIntent) {
    this.calls.push("ensureExecution");
    return this.build(intent);
  }

  protected async build(
    intent: LaunchIntent | WarmLaunchIntent,
  ): Promise<EnsureExecutionResult> {
    await intent.issueBootstrapNonce();
    this.pods.set(nameOf(intent), {
      intent,
      seen: this.startsAs,
      sessionId: intent.sessionId,
    });
    return {
      created: true,
      providerRef: nameOf(intent),
      state: this.startsAs.state ?? "running",
    };
  }

  async inspect(ref: ResourceRef): Promise<ExecutionObservation> {
    this.calls.push("inspect");
    // None here runs with Docker, and the pass says so.
    if (ref.docker !== false) throw new Error("asked without its docker");
    const pod = this.pods.get(nameOf(ref));
    return {
      found: pod !== undefined,
      observedAt: new Date(),
      providerRef: pod ? nameOf(ref) : null,
      state: pod ? "running" : "unknown",
      ...pod?.seen,
    };
  }

  async listManaged() {
    this.calls.push("listManaged");
    return [...this.pods.values()].map(({ intent, seen, sessionId }) => ({
      current: seen.stale !== true,
      executionId: intent.executionId,
      generation: intent.generation,
      providerRef: nameOf(intent),
      sessionId,
      state: seen.state ?? ("running" as const),
    }));
  }

  async terminate(ref: ResourceRef, options: TerminateOptions = {}) {
    this.calls.push("terminate");
    // An orphan, which is pinned, has no row to say it.
    if (ref.docker !== false && options.providerRef === undefined) {
      throw new Error("asked without its docker");
    }
    return this.pods.delete(nameOf(ref))
      ? { outcome: "terminated" as const, providerRef: nameOf(ref) }
      : { outcome: "absent" as const };
  }
}

class WarmBackend extends PodBackend {
  /** What the next warm start throws. */
  startFails: ((ref: ExecutionRef) => Error) | null = null;
  markFails = false;

  async ensureWarm(intent: WarmLaunchIntent) {
    this.calls.push("ensureWarm");
    if (this.startFails !== null) throw this.startFails(intent);
    return this.build(intent);
  }

  async markWarmGiven(ref: ExecutionRef, sessionId: string) {
    this.calls.push("markWarmGiven");
    if (this.markFails) throw new Error("the provider is away");
    const pod = this.pods.get(nameOf(ref));
    if (pod) pod.sessionId = sessionId;
  }

  /** The Pods no session was given, oldest first. */
  warm(): TestPod[] {
    return [...this.pods.values()].filter((pod) => pod.sessionId === null);
  }
}

const quiet: SchedulerLogger = {
  error: () => undefined,
  info: () => undefined,
  warn: () => undefined,
};

const pass = (
  over: Partial<SchedulerOptions> = {},
): Promise<SchedulerRunSummary> =>
  runScheduler({
    backend,
    image: "worker:test",
    installedIsolation: { standard: true, highest: false },
    logger: quiet,
    resources: RESOURCES,
    slotLimit: 3,
    store,
    ...over,
  });

const warmPass = (seats: number, over: Partial<SchedulerOptions> = {}) =>
  pass({ warmSeats: async () => seats, ...over });

/** A session in line with one queued turn. */
async function sessionInLine(): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(sessions).values({
    ...sessionPinColumns(),
    branch: "main",
    id,
    ownerId: "owner-a",
    repoUrl: "https://example.invalid/repo.git",
    repositoryId: "repo-a",
  });
  await db
    .insert(turns)
    .values({ message: "hi", sequence: 1, sessionId: id, status: "queued" });
  await db.insert(unassignedSessions).values({ sessionId: id });
  return id;
}

/** A session in line again whose files are on its own volume alone. */
async function sessionOnItsVolume(): Promise<string> {
  const id = await sessionInLine();
  const [ref] = (await pass()).launched;
  if (ref === undefined) throw new Error("the session did not launch");
  backend.pods.delete(nameOf(ref));
  await confirmExecutionGone(db, ref.executionId);
  await db
    .insert(unassignedSessions)
    .values({ sessionId: id })
    .onConflictDoNothing();
  return id;
}

/** The launches no session was given, as the ledger has them. */
const standing = async () =>
  (
    await db
      .select({ id: workerLaunches.executionId })
      .from(workerLaunches)
      .where(isNull(workerLaunches.sessionId))
  ).map((row) => row.id);

const launchOf = async (sessionId: string) =>
  (
    await db
      .select()
      .from(workerLaunches)
      .where(eq(workerLaunches.sessionId, sessionId))
  ).at(-1);

async function freshInstallation() {
  client = await migratedPGlite();
  db = drizzle(client, {
    logger: {
      logQuery: () => {
        statements += 1;
      },
    },
    schema,
  });
  backend = new WarmBackend();
  store = createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: async () => ({
      query: async (text: string) => {
        const result = await client.query<Record<string, unknown>>(text);
        return { rows: result.rows };
      },
      release: () => undefined,
      on: () => undefined,
      off: () => undefined,
    }),
  });
}

beforeEach(freshInstallation);

afterEach(async () => {
  await client.close();
});

/** What one pass asked: of the store by name, of the database, of the provider. */
async function askedBy(over: Partial<SchedulerOptions> = {}) {
  const ofStore: string[] = [];
  const recorded = new Proxy(store, {
    get(target, name, receiver) {
      const member = Reflect.get(target, name, receiver);
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        ofStore.push(String(name));
        return member.apply(target, args);
      };
    },
  });
  // The line is sampled once a minute: here by every pass, whenever it runs.
  await db.delete(executionQueueSamples);
  backend.calls.length = 0;
  statements = 0;
  const summary = await pass({ store: recorded, ...over });
  return {
    asked: { ofStore, ofProvider: [...backend.calls], statements },
    summary,
  };
}

describe("with no warm seats, a pass asks what it asked before there were any", () => {
  const settings: Record<string, Partial<SchedulerOptions>> = {
    "none said": {},
    "0": { warmSeats: async () => 0 },
    "NaN is none": { warmSeats: async () => Number.NaN },
    "-1 is none": { warmSeats: async () => -1 },
  };
  for (const [name, over] of Object.entries(settings)) {
    test(`an empty line, then a session that launches: ${name}`, async () => {
      // Taken from a pass before warm seats were built.
      expect((await askedBy(over)).asked).toEqual({
        ofStore: [
          "sessionsToPlan",
          "acquirePassLock",
          "listActiveExecutions",
          "markOverdueTerminations",
          "filterKnown",
          "inspectDemand",
          "runningTurns",
          "inspectDemand",
          "recordQueueSample",
          "recordPass",
        ],
        ofProvider: ["listManaged"],
        statements: 14,
      });
      await sessionInLine();
      const { ofStore, ...asked } = (await askedBy(over)).asked;
      // Beside the start, the pass looks twice for who joined the line: as the
      // start goes out and once it answered. Nobody did, so one statement each.
      const looks = (name: string, at: number) =>
        name === "sessionsToPlan" && at > 0;
      expect(ofStore.filter(looks)).toHaveLength(2);
      expect({
        ...asked,
        ofStore: ofStore.filter((name, at) => !looks(name, at)),
      }).toEqual({
        ofStore: [
          "sessionsToPlan",
          "recordLaunchPlan",
          "acquirePassLock",
          "listActiveExecutions",
          "markOverdueTerminations",
          "filterKnown",
          "inspectDemand",
          "reserveLaunch",
          "beginLaunchAttempt",
          "issueBootstrapNonce",
          "recordObservation",
          "desiredStateOf",
          "runningTurns",
          "inspectDemand",
          "recordQueueSample",
          "recordPass",
        ],
        ofProvider: ["listManaged", "resolveImage", "ensureExecution"],
        statements: 33 + 2,
      });
    });
  }

  test("nor does a backend that starts none, whatever the setting says", async () => {
    const summary = await warmPass(3, { backend: new PodBackend() });

    expect(summary.warmStarted).toEqual([]);
    expect(await standing()).toEqual([]);
  });
});

describe("keeping workers up", () => {
  test("starts up to the warm seats, and no more on the next pass", async () => {
    expect((await warmPass(2)).warmStarted).toHaveLength(2);
    expect(backend.warm().map((pod) => pod.intent)).toEqual([
      expect.objectContaining({ generation: 0, runtime: "standard" }),
      expect.objectContaining({ generation: 0, runtime: "standard" }),
    ]);

    const again = await warmPass(2);
    expect(again.warmStarted).toEqual([]);
    expect(again.warmRetired).toEqual([]);
    expect(again.activeBefore).toBe(0);
  });

  test("starts none while no slot is free", async () => {
    await sessionInLine();
    const full = await warmPass(1, { slotLimit: 1 });

    expect(full.launched).toHaveLength(1);
    expect(full.warmStarted).toEqual([]);
    expect((await warmPass(1, { slotLimit: 1 })).warmStarted).toEqual([]);
    expect((await warmPass(1, { slotLimit: 2 })).warmStarted).toHaveLength(1);
  });

  test("starts none while a pass cut at its time left sessions in line", async () => {
    await sessionInLine();
    await sessionInLine();
    const cut = await warmPass(1, { passIntervalMs: 0 });

    expect(cut.moreToLaunch).toBe(true);
    expect(cut.launched).toHaveLength(1);
    expect(cut.warmStarted).toEqual([]);
    const rest = await warmPass(1);
    expect(rest.launched).toHaveLength(1);
    expect(rest.warmStarted).toHaveLength(1);
  });

  test("a lowered setting takes down only what no session was given", async () => {
    await warmPass(2);
    const sessionId = await sessionInLine();
    const given = (await warmPass(2)).warmGiven[0]?.executionId;

    const lowered = await warmPass(0);

    expect(lowered.warmRetired).toHaveLength(2);
    expect(backend.warm()).toEqual([]);
    expect(await standing()).toEqual([]);
    expect((await launchOf(sessionId))?.executionId).toBe(given as string);
    expect(backend.pods.has(`${given}#0`)).toBe(true);
  });

  test("a setting that cannot be read starts none, takes none down and is said", async () => {
    await warmPass(1);
    const summary = await pass({
      warmSeats: async () => {
        throw new InstallationConfigUnavailableError("warm_seats");
      },
    });

    expect(summary.settingsUnread).toBe(true);
    expect(summary.warmStarted).toEqual([]);
    expect(summary.warmRetired).toEqual([]);
    expect(backend.warm()).toHaveLength(1);
  });

  test("starts none on an image no session launches on: one that does not resolve, or one its worker contradicted", async () => {
    const imageRuntime = {
      engine: "claude",
      sdkVersion: "0.3.1",
      cliVersion: "2.1.1",
      profileDigestScheme: 1,
    };
    const resolveImage = backend.resolveImage.bind(backend);
    backend.resolveImage = async () => {
      throw new Error("the registry is away");
    };
    expect((await warmPass(1, { imageRuntime })).warmStarted).toEqual([]);

    backend.resolveImage = resolveImage;
    await db.insert(workerImageRefusals).values({
      assumedCliVersion: imageRuntime.cliVersion,
      assumedEngine: imageRuntime.engine,
      assumedProfileScheme: imageRuntime.profileDigestScheme,
      assumedSdkVersion: imageRuntime.sdkVersion,
      claimed: {},
      executionId: "exec-refused",
      image: "sha256:worker:test",
    });
    expect((await warmPass(1, { imageRuntime })).warmStarted).toEqual([]);

    await db.delete(workerImageRefusals);
    expect((await warmPass(1, { imageRuntime })).warmStarted).toHaveLength(1);
  });

  const changes: Record<string, Partial<SchedulerOptions>> = {
    "the standard runtime is gone": {
      installedIsolation: { standard: false, highest: false },
    },
    "another image": { image: "worker:next" },
    "other resources": { resources: { ...RESOURCES, cpus: 2 } },
    "other worker limits": {
      workerLimits: async () => ({ maxTurnSeconds: 60, providerMaxRetries: 1 }),
    },
  };
  for (const [name, over] of Object.entries(changes)) {
    test(`${name}: the one up is replaced by one a session can be given`, async () => {
      await warmPass(1);
      const [before] = await standing();

      const changed = await warmPass(1, over);

      expect(changed.warmRetired).toHaveLength(1);
      expect(changed.warmStarted).toHaveLength(1);
      expect(await standing()).not.toContain(before);
      const sessionId = await sessionInLine();
      expect((await warmPass(1, over)).warmGiven).toHaveLength(1);
      expect((await launchOf(sessionId))?.warm).toBe(true);
    });
  }

  const losses: Record<string, (executionId: string) => Promise<unknown>> = {
    "its credential ran out": (id) =>
      db
        .update(workerLaunches)
        .set({ nonceExpiresAt: new Date(0) })
        .where(eq(workerLaunches.executionId, id)),
    "its Pod is gone": async (id) => backend.pods.delete(`${id}#0`),
    "it was built under older isolation": async (id) => {
      const pod = backend.pods.get(`${id}#0`);
      if (pod) pod.seen = { stale: true };
    },
  };
  for (const [name, lose] of Object.entries(losses)) {
    test(`${name}: it is replaced, and no row of it stays`, async () => {
      await warmPass(1);
      for (let round = 0; round < 3; round += 1) {
        const [before] = await standing();
        await lose(before as string);

        expect((await warmPass(1)).warmStarted).toHaveLength(1);
        expect(await standing()).toHaveLength(1);
        expect(await standing()).not.toContain(before);
      }
      expect(await db.select().from(executions)).toHaveLength(1);
      expect(backend.warm()).toHaveLength(1);
    });
  }

  test("a start the provider did not answer is looked at by the next pass", async () => {
    backend.startFails = (ref) =>
      new LaunchOutcomeUnknownError(ref, { cause: "timeout" });
    const unanswered = await warmPass(1);
    expect(unanswered.warmFailed).toEqual([]);
    expect(unanswered.warmStarted).toEqual([]);

    backend.startFails = null;
    expect((await warmPass(1)).warmStarted).toHaveLength(1);
    expect(await standing()).toHaveLength(1);
  });
});

describe("a warm worker that fails is not started again on every pass", () => {
  const failures: Record<string, () => Promise<unknown>> = {
    "the provider refuses it": async () => {
      backend.startFails = () => new Error("quota exceeded");
      const summary = await warmPass(1);
      backend.startFails = null;
      return expect(summary.warmFailed).toHaveLength(1);
    },
    "it starts and exits": async () => {
      await warmPass(1);
      for (const pod of backend.warm()) {
        pod.seen = { exitCode: 1, state: "terminated" };
      }
      return expect((await warmPass(1)).warmFailed).toHaveLength(1);
    },
  };
  for (const [name, fail] of Object.entries(failures)) {
    test(name, async () => {
      await fail();
      expect(backend.warm()).toEqual([]);
      const [failed] = await standing();

      const waiting = await warmPass(1);
      expect(waiting.warmStarted).toEqual([]);
      expect(waiting.warmFailed).toEqual([]);

      // Nobody waits on it: a session launches on its own meanwhile.
      await sessionInLine();
      const meanwhile = await warmPass(1);
      expect(meanwhile.warmGiven).toEqual([]);
      expect(meanwhile.launched).toHaveLength(1);

      await db
        .update(workerLaunches)
        .set({ launchRetryAt: new Date(0) })
        .where(eq(workerLaunches.executionId, failed as string));
      expect((await warmPass(1)).warmStarted).toHaveLength(1);
      expect(await standing()).toHaveLength(1);
      expect(await standing()).not.toContain(failed);
    });
  }
});

describe("giving them", () => {
  test("a new session gets one with every slot taken, and its Pod is marked as the session's", async () => {
    await warmPass(2, { slotLimit: 1 });
    await sessionInLine();
    expect((await warmPass(2, { slotLimit: 1 })).warmGiven).toHaveLength(1);

    const sessionId = await sessionInLine();
    const full = await warmPass(2, { slotLimit: 1 });

    expect(full.warmGiven).toHaveLength(1);
    expect(full.launched).toEqual([]);
    expect(full.warmStarted).toEqual([]);
    const launch = await launchOf(sessionId);
    expect(launch).toMatchObject({ generation: 1, warm: true });
    expect(backend.pods.get(`${launch?.executionId}#0`)?.sessionId).toBe(
      sessionId,
    );
    expect(backend.calls).not.toContain("ensureExecution");
  });

  test("a session whose files are on its volume alone launches on a Pod of its own", async () => {
    const sessionId = await sessionOnItsVolume();
    // Out of the line while the warm one starts.
    await db.delete(unassignedSessions);
    await warmPass(1);
    await db.insert(unassignedSessions).values({ sessionId });

    const summary = await warmPass(1);

    expect(summary.warmGiven).toEqual([]);
    expect(summary.launched).toHaveLength(1);
    expect((await launchOf(sessionId))?.warm).toBe(false);
    expect(await standing()).toHaveLength(1);
  });

  test("a mark that failed is made by the next pass, once", async () => {
    await warmPass(1);
    const sessionId = await sessionInLine();
    backend.markFails = true;
    expect((await warmPass(1)).warmGiven).toHaveLength(1);
    const { executionId } = (await launchOf(sessionId)) ?? {};
    const pod = backend.pods.get(`${executionId}#0`);
    expect(pod?.sessionId).toBeNull();

    backend.markFails = false;
    await warmPass(1);
    expect(pod?.sessionId).toBe(sessionId);

    backend.calls.length = 0;
    const settled = await warmPass(1);
    expect(backend.calls).not.toContain("markWarmGiven");
    // The Pod under the filler generation is the session's launch, not lost.
    expect(settled.orphansTerminated).toEqual([]);
    expect(settled.activeBefore).toBe(1);
  });
});

describe("when the nodes have no room", () => {
  test("a warm worker without room waits, is given to nobody and asks nobody to go; it goes once a session's launch waits too", async () => {
    backend.startsAs = NO_ROOM;
    await warmPass(1);
    const { asked, summary } = await askedBy({ warmSeats: async () => 1 });
    expect(summary.warmRetired).toEqual([]);
    expect(summary.waitingForCapacity).toEqual([]);
    expect(asked.ofStore).not.toContain("idleWorkers");
    expect(await standing()).toHaveLength(1);

    await sessionInLine();
    const launching = await warmPass(1);
    expect(launching.warmGiven).toEqual([]);
    expect(launching.launched).toHaveLength(1);

    const short = await askedBy({ warmSeats: async () => 1 });
    expect(short.summary.waitingForCapacity).toHaveLength(1);
    expect(short.summary.warmRetired).toHaveLength(1);
    expect(short.summary.warmStarted).toEqual([]);
    // It held no room to give, so an idle worker is asked for some.
    expect(short.asked.ofStore).toContain("idleWorkers");
    expect(await standing()).toEqual([]);
  });

  test("the metrics count warm workers by how far they came, and only sessions as waiting for room", async () => {
    const counted = async () => {
      const { warmSeats, waitingForCapacity } = await readPlatformMetrics(db, {
        budget: null,
        buckets: [1],
        storageLimitBytes: null,
      });
      return { ...warmSeats, waitingForCapacity };
    };
    const none = { starting: 0, ready: 0, failed: 0, waitingForCapacity: 0 };
    backend.startsAs = NO_ROOM;
    await warmPass(1);
    await warmPass(1);
    expect(await counted()).toEqual({ ...none, starting: 1 });

    await db.update(workerLaunches).set({ warmFirstPolledAt: new Date() });
    expect(await counted()).toEqual({ ...none, ready: 1 });

    for (const pod of backend.warm()) {
      pod.seen = { exitCode: 1, state: "terminated" };
    }
    await warmPass(1);
    expect(await counted()).toEqual({ ...none, failed: 1 });

    await sessionInLine();
    await warmPass(1);
    await warmPass(1);
    expect((await counted()).waitingForCapacity).toBe(1);
  });

  test("one that found room is given again", async () => {
    backend.startsAs = NO_ROOM;
    await warmPass(1);
    await warmPass(1);
    // On a node now, its image still on the way.
    for (const pod of backend.warm()) pod.seen = { state: "pending" };
    await warmPass(1);

    await sessionInLine();
    expect((await warmPass(1)).warmGiven).toHaveLength(1);
  });

  test("a session's launch without room takes a warm worker's before any idle worker is asked, one at a time, and none is started until it has room", async () => {
    const sessionId = await sessionOnItsVolume();
    await db.delete(unassignedSessions);
    await warmPass(2);
    await db.insert(unassignedSessions).values({ sessionId });
    backend.startsAs = NO_ROOM;
    await warmPass(2);
    backend.startsAs = {};
    const seats = { warmSeats: async () => 2 };

    for (const left of [1, 0]) {
      const { asked, summary } = await askedBy(seats);
      expect(summary.waitingForCapacity).toHaveLength(1);
      expect(summary.warmRetired).toHaveLength(1);
      expect(summary.warmStarted).toEqual([]);
      expect(asked.ofStore).not.toContain("idleWorkers");
      expect(backend.warm()).toHaveLength(left);
    }
    // None left to give way: from here the idle workers are asked, as before.
    expect((await askedBy(seats)).asked.ofStore).toContain("idleWorkers");

    for (const pod of backend.pods.values()) pod.seen = {};
    expect((await warmPass(2)).warmStarted).toHaveLength(2);
  });
});

describe("in any order of passes, sessions, settings and losses", () => {
  const SLOTS = 2;
  const event = fc.oneof(
    { weight: 4, arbitrary: fc.constantFrom(0, 1, 2) },
    {
      weight: 5,
      arbitrary: fc.constantFrom("session", "warm dies", "no room", "room"),
    },
  );

  test("no more stand than the seats, each serves one session once, and none leaves a row or a Pod behind", async () => {
    await assertProperty(
      fc.asyncProperty(
        fc.array(event, { minLength: 4, maxLength: 9 }),
        async (events) => {
          await client.close();
          await freshInstallation();
          const inLine: string[] = [];
          for (const step of events) {
            if (step === "session") inLine.push(await sessionInLine());
            if (step === "warm dies") {
              for (const pod of backend.warm()) {
                pod.seen = { exitCode: 1, state: "terminated" };
              }
            }
            if (step === "no room") backend.startsAs = NO_ROOM;
            if (step === "room") {
              backend.startsAs = {};
              for (const pod of backend.pods.values()) {
                if (pod.seen === NO_ROOM) pod.seen = {};
              }
            }
            if (typeof step !== "number") continue;

            await warmPass(step, { slotLimit: SLOTS });

            const rows = await db.select().from(workerLaunches);
            const given = rows.filter((row) => row.sessionId !== null);
            expect(rows.length - given.length).toBeLessThanOrEqual(step);
            expect(new Set(given.map((row) => row.sessionId)).size).toBe(
              given.length,
            );
            expect(given.filter((row) => !row.warm).length).toBeLessThanOrEqual(
              SLOTS,
            );
            for (const row of given) expect(row.generation).toBe(1);
            // Every Pod up is a launch's, marked as the session's it serves.
            for (const { intent, sessionId } of backend.pods.values()) {
              const row = rows.find(
                (r) => r.executionId === intent.executionId,
              );
              expect<string | null | undefined>(row?.sessionId).toBe(sessionId);
            }
            // Until its worker claims it, a session stays active and in line.
            const waiting = (await db.select().from(unassignedSessions)).map(
              (row): string => row.sessionId,
            );
            expect(waiting.sort()).toEqual([...inLine].sort());
            const states = await db
              .select({ state: sessions.admissionState })
              .from(sessions);
            expect(states.every((row) => row.state === "active")).toBe(true);
          }
        },
      ),
      { runs: 25 },
    );
  }, 180_000);
});
