import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type CheckpointBlockReason,
  type SaveCause,
  saveBlockLine,
  unsavedWorkOf,
} from "@werft-ai/contracts";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  LEAVES_UNSAVED,
  type SessionCatalog,
  UNSAVED_RULES,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresSessionReader,
  createSessionUnitOfWorkWithoutSurface as createPostgresSessionUnitOfWork,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  events,
  sessionEndingNotices,
  sessionEndings,
  sessions,
  turns,
  workerLaunches,
} from "../schema.ts";
import { slackSessionThreadNotices } from "../surface/model-cut-notices.ts";
import { TEST_WORKER_OPTIONS, testWorkerGateway } from "../testing/gateway.ts";
import { confirmExecutionGone } from "../testing/launches.ts";
import { claimedSession, claimLaunch } from "../testing/sessions.ts";
import { testSessionCatalog } from "../testing/spec-pins.ts";
import { readPlatformMetrics } from "../usage/metrics-reader.ts";
import { turnRequestersOf, turnsWithNext } from "./attempt-requesters.ts";
import { contextCoverage, contextGap } from "./context-gap.ts";
import { requestContextRestart } from "./context-restart.ts";
import {
  NEW_REQUEST_LINE,
  NEW_WORKER_LINE,
  UNSAVED_REQUEST_LINE,
  unsavedWorkLine,
} from "./cut-off-input.ts";
import { causeOf } from "./ending-rows.ts";
import { acquireFence } from "./fence.ts";
import { pauseBlocker } from "./pause-control.ts";
import { unsavedAtPoll } from "./unsaved-leave.ts";

/*
 * An idle worker whose saves keep failing gives its seat back without them:
 * the thread is told first, the worker goes only once told to by its poll,
 * and its session goes on from its last checkpoint with no one asked. What
 * no thread has is told in the console's inbox instead.
 */

const catalogOf = (model: string): SessionCatalog =>
  testSessionCatalog({
    provider: {
      kind: "litellm",
      endpoint: "https://litellm.invalid",
      auth: {
        kind: "api_key",
        value: crypto.randomUUID(),
        ref: { stored: "connection:test-connection" },
      },
    },
    models: [model],
    repositories: {
      "sample-app": {
        url: "https://example.invalid/app.git",
        branch: "main",
        auth: { kind: "github_app", registered: true },
      },
    },
  });
const CATALOG = catalogOf("claude-sonnet-5");
const LIMITS = { storageLimitBytes: 1e15 };
const DOCKER = "local_docker";
const MINUTE = 60;
const HOUR = 60 * MINUTE;
/** Past every limit but the one a test is about. */
const LATE = UNSAVED_RULES.unwaitedMs / 1_000 + MINUTE;

let client: PGlite;
let db: Database;
let logs: MemoryLogSink;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  logs = new MemoryLogSink();
});

afterEach(async () => {
  await client.close();
});

const ago = (seconds: number) =>
  sql`clock_timestamp() - ${seconds} * interval '1 second'`;

/** `false` is a release that sends no worker away, as v0.6.20. */
const work = (leavesUnsaved = LEAVES_UNSAVED) =>
  createPostgresWorkerUnitOfWork(db, {
    logger: createLogger({ sinks: [logs] }),
    leavesUnsaved,
  });
const gateway = (leavesUnsaved = LEAVES_UNSAVED) =>
  testWorkerGateway(db, CATALOG, { work: work(leavesUnsaved) });
const store = (leavesUnsaved = LEAVES_UNSAVED) =>
  createPostgresSchedulerStore(db, {
    connectForLock: () => Promise.reject(new Error("no pass runs here")),
    sessionBudget: { costUsd: 1_000, tokens: null },
    leavesUnsaved,
  });

/** A claimed worker whose session's first turn is still running. */
async function attached() {
  const caller = testCaller(crypto.randomUUID());
  const worker = await claimedSession(db, gateway(), caller);
  const first = await gateway().nextInput(worker.principal, worker.scope);
  if (!first.input) throw new Error("no input delivered");
  return {
    ...worker,
    caller,
    ref: { executionId: worker.executionId, generation: 1 },
    fence: {
      sessionId: worker.sessionId,
      attemptId: worker.scope.attempt_id,
      leaseEpoch: worker.scope.lease_epoch,
      executionGeneration: worker.scope.execution_generation,
      authRevision: worker.scope.auth_revision,
    },
  };
}
type Worker = Awaited<ReturnType<typeof attached>>;

async function turnEnds(worker: Worker, turnId: string, revision?: number) {
  await gateway().finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint:
      revision === undefined
        ? null
        : {
            revision,
            manifest_ref: `manifests/${worker.sessionId}/${revision}`,
            manifest_sha256: "c".repeat(64),
          },
  });
}

async function append(worker: Worker) {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: worker.caller,
    sessionId: worker.sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    message: "go on",
    limits: LIMITS,
  });
  expect(appended.outcome).toBe("accepted");
}

/** Every turn that ended, ended `seconds` ago. */
async function idleFor(worker: Worker, seconds: number) {
  await db
    .update(turns)
    .set({ endedAt: ago(seconds) })
    .where(
      and(eq(turns.sessionId, worker.sessionId), isNotNull(turns.endedAt)),
    );
  await db
    .update(workerLaunches)
    .set({ slotReservedAt: ago(seconds + HOUR) })
    .where(eq(workerLaunches.executionId, worker.executionId));
}

type State = {
  idleS?: number;
  /** When the thread was told, in seconds ago; null for not yet. */
  toldS?: number | null;
  reason?: CheckpointBlockReason | null;
};

/** A worker whose second turn's save fails, its first one's kept. */
async function failing({
  idleS = LATE,
  toldS = LATE,
  reason = "publish_failed",
}: State = {}): Promise<Worker> {
  const worker = await attached();
  await turnEnds(worker, "1", 0);
  await append(worker);
  expect((await poll(worker)).input?.turn_id).toBe("2");
  await turnEnds(worker, "2");
  await idleFor(worker, idleS);
  await db
    .update(sessions)
    .set({
      checkpointPendingReason: reason,
      checkpointPendingAttemptId: worker.scope.attempt_id,
      unsavedToldAt: toldS === null ? null : ago(toldS),
    })
    .where(eq(sessions.id, worker.sessionId));
  return worker;
}

/** Another session whose checkpoint committed `savedS` seconds ago. */
async function otherSaved(savedS: number): Promise<Worker> {
  const worker = await attached();
  await turnEnds(worker, "1", 0);
  await db
    .update(sessions)
    .set({ checkpointCommittedAt: ago(savedS) })
    .where(eq(sessions.id, worker.sessionId));
  return worker;
}

const poll = (worker: Worker) =>
  gateway(true).nextInput(worker.principal, worker.scope);
const leaves = async (worker: Worker) =>
  (await poll(worker)).leave_unsaved === true;

async function rowOf(worker: Pick<Worker, "sessionId">) {
  const [row] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, worker.sessionId));
  if (row === undefined) throw new Error("session vanished");
  return row;
}

const release = (worker: Worker, turnId = "2") =>
  gateway().release(worker.principal, {
    ...worker.scope,
    reason: "idle",
    unsaved: { turn_id: turnId, reason: "publish_failed" },
  });

async function dropped(worker: Worker) {
  const rows = await db
    .select({ payload: events.payload })
    .from(events)
    .where(eq(events.sessionId, worker.sessionId));
  return rows.flatMap(({ payload }) => unsavedWorkOf(payload) ?? []);
}

async function gap(worker: Worker): Promise<boolean> {
  const row = await rowOf(worker);
  return contextGap(row, await contextCoverage(db, row));
}

/** What the inbox was given of the session's saves. */
const endingsOf = (worker: Worker) =>
  db
    .select()
    .from(sessionEndings)
    .where(eq(sessionEndings.sessionId, worker.sessionId));

describe("telling that saves fail, in the inbox of a session with no thread", () => {
  test.each([
    ["publish_failed", UNSAVED_RULES.tellAfterMs],
    ["workspace_too_large", UNSAVED_RULES.tellAfterMs],
    [null, UNSAVED_RULES.tellAfterMs],
    ["background_writer", UNSAVED_RULES.tellWaitingAfterMs],
  ] as const)("%s is told only past %s ms", async (reason, afterMs) => {
    const seconds = afterMs / 1_000;
    const early = await failing({
      idleS: seconds - 30,
      toldS: null,
      reason,
    });
    await poll(early);
    expect(await endingsOf(early)).toEqual([]);

    const due = await failing({ idleS: seconds + 5, toldS: null, reason });
    expect(await leaves(due)).toBe(false);
    expect(await endingsOf(due)).toHaveLength(1);
    for (const worker of [early, due]) {
      expect((await rowOf(worker)).unsavedToldAt).toBeNull();
    }
  });

  test.each([
    ["the last telling", { unsavedTurnSequence: 2 }],
    ["a fresh start", { contextResetTurnSequence: 2 }],
  ])(
    "with no turn that ran since %s, there is nothing to tell",
    async (_since, at) => {
      const worker = await failing({ toldS: null });
      await db
        .update(sessions)
        .set(at)
        .where(eq(sessions.id, worker.sessionId));
      expect(await leaves(worker)).toBe(false);
      expect((await rowOf(worker)).unsavedToldAt).not.toBeNull();
      expect(await endingsOf(worker)).toEqual([]);
    },
  );

  test("says nothing of a session that is saved, or whose reason a person settles", async () => {
    const saved = await attached();
    await turnEnds(saved, "1", 0);
    await idleFor(saved, LATE);
    const held = await failing({ toldS: null, reason: "transcript_too_large" });
    for (const worker of [saved, held]) {
      expect(await leaves(worker)).toBe(false);
      expect((await rowOf(worker)).unsavedToldAt).toBeNull();
      expect(await endingsOf(worker)).toEqual([]);
    }
  });

  test("a save that commits,and the next claim, end what was told", async () => {
    const worker = await failing({ idleS: MINUTE });
    await append(worker);
    expect((await poll(worker)).input?.turn_id).toBe("3");
    await turnEnds(worker, "3", 1);
    expect((await rowOf(worker)).unsavedToldAt).toBeNull();
  });
});

describe("telling the worker to go", () => {
  const untilS = UNSAVED_RULES.unwaitedMs / 1_000;
  const toldS = UNSAVED_RULES.toldMs / 1_000;

  test.each([
    ["idle for less", untilS - 30, LATE, false],
    ["told of less long ago", LATE, toldS - 30, false],
    ["both past", untilS + 5, toldS + 5, true],
  ] as const)("nobody waits, %s", async (_, idleS, told, goes) => {
    const worker = await failing({ idleS, toldS: told });
    await otherSaved(MINUTE);
    expect(await leaves(worker)).toBe(goes);
  });

  test.each([
    ["none saved at all", null],
    ["one saved before the thread was told, after the last turn", LATE + 5],
  ] as const)(
    "stays however long while no other session is saved: %s",
    async (_, savedS) => {
      const worker = await failing({ idleS: LATE * 2, toldS: LATE });
      if (savedS !== null) await otherSaved(savedS);
      expect(await leaves(worker)).toBe(false);
      await otherSaved(MINUTE);
      expect(await leaves(worker)).toBe(true);
    },
  );

  test("not while a turn waits: it is handed out instead, and nobody is told", async () => {
    const worker = await failing({ toldS: null });
    await append(worker);
    const answer = await poll(worker);
    expect(answer.input?.turn_id).toBe("3");
    expect((await rowOf(worker)).unsavedToldAt).toBeNull();
  });

  test.each([
    ["drained", {}],
    [
      "over its budget",
      {
        options: {
          ...TEST_WORKER_OPTIONS,
          sessionBudget: { costUsd: 0, tokens: null },
        },
      },
    ],
    [
      "on a model its connection no longer lists",
      {
        catalog: testSessionCatalog({
          models: ["claude-haiku-5"],
          repositories: CATALOG.repositories,
        }),
      },
    ],
  ] as const)(
    "not a worker that goes for another reason: %s",
    async (why, deps) => {
      const worker = await failing();
      await otherSaved(MINUTE);
      if (why === "drained") {
        await db
          .update(workerLaunches)
          .set({ drainRequestedAt: new Date() })
          .where(eq(workerLaunches.executionId, worker.executionId));
      }
      const answer = await testWorkerGateway(db, CATALOG, {
        work: work(true),
        ...deps,
      }).nextInput(worker.principal, worker.scope);
      expect(answer.draining === true || answer.reason !== undefined).toBe(
        true,
      );
      expect(answer.leave_unsaved).toBeUndefined();
    },
  );
});

describe("a person waits for the seat", () => {
  const waitedS = UNSAVED_RULES.waitedMs / 1_000;

  /** Whether the scheduler may ask the worker, and what its poll then says. */
  async function askable(worker: Worker) {
    const { workers } = await store(true).backgroundWaits(DOCKER);
    const listed = workers.find((w) => w.executionId === worker.executionId);
    const outcome = await store(true).requestSeatHandover(worker.ref, 120);
    return { listed, outcome };
  }

  test("asked once ten minutes idle, while another session's save goes through", async () => {
    const worker = await failing({ idleS: waitedS + 5, toldS: waitedS + 5 });
    await otherSaved(MINUTE);
    const { listed, outcome } = await askable(worker);
    expect(listed).toMatchObject({ unsaved: true, stayed: false, busy: false });
    expect(outcome).toBe("requested");
    expect(await poll(worker)).toMatchObject({
      stop_background: true,
      leave_unsaved: true,
    });
  });

  test("a save of a session whose worker went since counts too", async () => {
    const worker = await failing({ idleS: waitedS + 5, toldS: waitedS + 5 });
    const other = await otherSaved(MINUTE);
    await db
      .update(workerLaunches)
      .set({ slotReleasedAt: ago(30) })
      .where(eq(workerLaunches.executionId, other.executionId));
    expect((await askable(worker)).outcome).toBe("requested");
  });

  test.each([
    ["no session saved since", waitedS + 5, waitedS + 5, waitedS + 60],
    ["one saved since the turn only", waitedS + 90, waitedS + 5, waitedS + 60],
    ["idle for less than ten minutes", waitedS - 30, waitedS + 5, MINUTE],
    ["told less than ten minutes ago", waitedS + 5, waitedS - 30, MINUTE],
  ] as const)("not asked: %s", async (_, idleS, toldS, savedS) => {
    const worker = await failing({ idleS, toldS });
    await otherSaved(savedS);
    const { listed, outcome } = await askable(worker);
    expect(listed).toBeUndefined();
    expect(outcome).toBe("not_waiting");
  });

  test("its own save does not count as another's", async () => {
    const worker = await failing({ idleS: waitedS + 5, toldS: waitedS + 5 });
    await db
      .update(sessions)
      .set({ checkpointCommittedAt: ago(MINUTE) })
      .where(eq(sessions.id, worker.sessionId));
    expect((await askable(worker)).outcome).toBe("not_waiting");
  });

  test("one that was told so and stayed is not asked again", async () => {
    const worker = await failing({ idleS: LATE, toldS: LATE });
    await otherSaved(MINUTE);
    await db
      .update(workerLaunches)
      .set({ handoverToldAt: ago(MINUTE) })
      .where(eq(workerLaunches.executionId, worker.executionId));
    const { listed, outcome } = await askable(worker);
    expect(listed).toMatchObject({ unsaved: true, stayed: true });
    expect(outcome).toBe("not_waiting");
  });
});

test("this release sends workers away", async () => {
  expect(LEAVES_UNSAVED).toBe(true);
  const worker = await failing();
  await otherSaved(MINUTE);
  const answer = await gateway().nextInput(worker.principal, worker.scope);
  expect(answer.leave_unsaved).toBe(true);
});

describe.each([
  ["Slack never took", async () => "undelivered" as const],
  ["no thread has", slackSessionThreadNotices.tellSavesFailing],
] as const)("a warning %s", (_, tellSavesFailing) => {
  const toldS = UNSAVED_RULES.toldMs / 1_000;
  const unseenS = UNSAVED_RULES.unseenMs / 1_000;

  async function polled(worker: Worker, asked = false) {
    const fenced = await acquireFence(db, worker.fence);
    if (fenced.outcome !== "ok") throw new Error(fenced.outcome);
    return unsavedAtPoll(
      db,
      {
        tellNotSaved: () => Promise.reject(new Error("gives nothing up")),
        tellSaveCause: () => Promise.reject(new Error("the cause is the same")),
        tellSavesFailing,
      },
      fenced,
      { asked, leaves: true },
    );
  }
  /** One undelivered, in the inbox since `putS` seconds ago. */
  async function inInbox(putS = 0, idleS = LATE * 5) {
    const worker = await failing({ idleS, toldS: null });
    expect(await polled(worker)).toBeNull();
    const [ending] = await endingsOf(worker);
    if (ending === undefined) throw new Error("nothing in the inbox");
    await db
      .update(sessionEndings)
      .set({ createdAt: ago(putS) })
      .where(eq(sessionEndings.receiptId, ending.receiptId));
    await db
      .update(sessions)
      .set({ checkpointCommittedAt: ago(LATE * 5 + HOUR) })
      .where(eq(sessions.id, worker.sessionId));
    const reader = crypto.randomUUID();
    await db.insert(sessionEndingNotices).values({
      receiptId: ending.receiptId,
      userId: reader,
      askedAs: "requester",
      way: "inbox",
    });
    return {
      worker,
      seen: (seconds: number) =>
        db
          .update(sessionEndingNotices)
          .set({ seenAt: ago(seconds) })
          .where(eq(sessionEndingNotices.userId, reader)),
    };
  }

  test("is put in the inbox once, and does not count as told", async () => {
    const { worker } = await inInbox();
    expect(await polled(worker)).toBeNull();
    const endings = await endingsOf(worker);
    expect(endings).toHaveLength(1);
    expect(endings[0]).toMatchObject({ work: [], goneAt: null, savedAt: null });
    expect(causeOf({ ...endings[0]!, handedByAgentId: null })).toBe(
      "saves_failing",
    );
    expect((await rowOf(worker)).unsavedToldAt).toBeNull();
  });

  test.each([
    ["for less than ten minutes", toldS - 30, null],
    ["ten minutes ago", toldS + 30, { leaveUnsaved: true }],
  ] as const)("once seen, %s", async (_, seenS, goes) => {
    const { worker, seen } = await inInbox(HOUR);
    await seen(seenS);
    await polled(worker);
    expect((await rowOf(worker)).unsavedToldAt).not.toBeNull();
    await otherSaved(1);
    expect(await polled(worker)).toEqual(goes);
  });

  test.each([
    ["for less than a day", unseenS - 60, null],
    ["for a day", unseenS + 60, { leaveUnsaved: true }],
  ] as const)("not seen %s", async (_, putS, goes) => {
    const { worker } = await inInbox(putS);
    await otherSaved(MINUTE);
    await polled(worker);
    expect(await polled(worker)).toEqual(goes);
  });

  test("a person who waits for the seat has it ten minutes after the warning is seen, and not while it is unseen", async () => {
    const waitedS = UNSAVED_RULES.waitedMs / 1_000;
    const { worker, seen } = await inInbox(HOUR, waitedS + HOUR);
    const handover = () => store(true).requestSeatHandover(worker.ref, 120);
    await otherSaved(1);
    await polled(worker, true);
    expect(await polled(worker, true)).toBeNull();
    expect(await handover()).toBe("not_waiting");

    await seen(toldS + 30);
    await polled(worker, true);
    // Nobody waits: it stays its six hours.
    expect(await polled(worker)).toBeNull();
    expect(await polled(worker, true)).toEqual({ leaveUnsaved: true });
    expect(await handover()).toBe("requested");
  });

  test("with no one to tell, it counts as told after a day too", async () => {
    const { worker } = await inInbox(unseenS + 60);
    await db.delete(sessionEndingNotices);
    await otherSaved(MINUTE);
    await polled(worker);
    expect(await polled(worker)).toEqual({ leaveUnsaved: true });
  });

  test("a save that goes through ends it: failing again is told anew", async () => {
    const { worker } = await inInbox(HOUR);
    await append(worker);
    expect((await poll(worker)).input?.turn_id).toBe("3");
    await turnEnds(worker, "3", 1);
    await append(worker);
    expect((await poll(worker)).input?.turn_id).toBe("4");
    await turnEnds(worker, "4");
    await idleFor(worker, LATE);
    expect(await polled(worker)).toBeNull();
    expect(await endingsOf(worker)).toHaveLength(2);
  });
});

describe("a release that sends no worker away", () => {
  /** The ways it may tell the thread, and which a poll took. */
  async function polled(worker: Worker) {
    const fenced = await acquireFence(db, worker.fence);
    if (fenced.outcome !== "ok") throw new Error(fenced.outcome);
    const said: unknown[] = [];
    const answer = await unsavedAtPoll(
      db,
      {
        tellNotSaved: async (_, input) => void said.push(input),
        tellSaveCause: () => Promise.reject(new Error("a later release's")),
        tellSavesFailing: () => Promise.reject(new Error("gives work up")),
      },
      fenced,
      { asked: false, leaves: false },
    );
    expect(answer).toBeNull();
    return said;
  }

  test.each([["never told", null] as const, ["told by a later one", LATE]])(
    "keeps a worker past every limit, whoever waits for its seat: %s",
    async (_, toldS) => {
      const worker = await failing({ toldS });
      await otherSaved(MINUTE);
      const before = await rowOf(worker);
      const { workers } = await store(false).backgroundWaits(DOCKER);
      expect(workers).toEqual([]);
      expect(await store(false).requestSeatHandover(worker.ref, 120)).toBe(
        "not_waiting",
      );
      // Nor when a later release's scheduler asked it to.
      await db
        .update(workerLaunches)
        .set({ handoverRequestedAt: ago(1) })
        .where(eq(workerLaunches.executionId, worker.executionId));
      const answer = await gateway(false).nextInput(
        worker.principal,
        worker.scope,
      );
      expect(answer.leave_unsaved).toBeUndefined();
      // What it says is no warning a later release may count.
      expect((await rowOf(worker)).unsavedToldAt).toEqual(before.unsavedToldAt);
    },
  );

  test("tells the thread that nothing is saved, as late as a later one would warn it", async () => {
    const afterS = UNSAVED_RULES.tellAfterMs / 1_000;
    const early = await failing({ idleS: afterS - 30, toldS: null });
    expect(await polled(early)).toEqual([]);

    const due = await failing({ idleS: afterS + 5, toldS: null });
    const stretch = {
      sessionId: due.sessionId,
      pointerRevision: 0,
      unsavedTurn: null,
      pushable: true,
      block: { kind: "unknown", path: null },
    };
    expect(await polled(due)).toEqual([{ ...stretch, tooLarge: false }]);
    // A push is refused for the same size, and there is none with no repository.
    await db
      .update(sessions)
      .set({ checkpointPendingReason: "workspace_too_large" })
      .where(eq(sessions.id, due.sessionId));
    expect(await polled(due)).toEqual([
      {
        ...stretch,
        tooLarge: true,
        pushable: false,
        block: { kind: "too_large", path: null },
      },
    ]);
    await db
      .update(sessions)
      .set({
        checkpointPendingReason: "publish_failed",
        repositoryMode: "none",
        repositoryId: null,
        repoUrl: null,
        branch: null,
      })
      .where(eq(sessions.id, due.sessionId));
    expect(await polled(due)).toEqual([
      { ...stretch, tooLarge: false, pushable: false },
    ]);
  });

  test("says nothing more of a session a later one warned", async () => {
    expect(await polled(await failing())).toEqual([]);
  });
});

describe("why saves fail, as the worker reports it", () => {
  const changed = { kind: "submodule_changed", path: "vendor/lib" } as const;

  const noStore = () => Promise.reject(new Error("a refusal asks no store"));
  const reports = (worker: Worker, cause?: SaveCause) =>
    testWorkerGateway(db, CATALOG, {
      work: work(),
      checkpointProtocol: {
        requestCheckpoint: noStore,
        getRestorePlan: noStore,
      },
    }).requestCheckpoint(worker.principal, {
      ...worker.scope,
      preparation: {
        status: "rejected",
        reason: "publish_failed",
        detail: "workspace: https://example.invalid/app.git said no",
        ...(cause && { cause }),
      },
    });

  /** What the thread is told at a poll: the warning, or another cause. */
  async function told(worker: Worker) {
    const fenced = await acquireFence(db, worker.fence);
    if (fenced.outcome !== "ok") throw new Error(fenced.outcome);
    const said: unknown[] = [];
    await unsavedAtPoll(
      db,
      {
        tellNotSaved: () => Promise.reject(new Error("gives work up")),
        tellSavesFailing: async (_, { block }) => {
          said.push(["warned", block]);
          return new Date();
        },
        tellSaveCause: async (_, { block }) => said.push(["cause", block]),
      },
      fenced,
      { asked: false, leaves: true },
    );
    return said;
  }

  test("is told with the warning, and again only once it is another one that is known", async () => {
    const worker = await failing({ toldS: null });
    await reports(worker, changed);
    expect(await told(worker)).toEqual([["warned", changed]]);

    for (const [cause, expected] of [
      [changed, []],
      [undefined, []],
      [{ kind: "storage" }, [["cause", { kind: "storage", path: null }]]],
      [{ kind: "storage" }, []],
    ] as const) {
      await reports(worker, cause);
      expect(await told(worker)).toEqual([...expected]);
    }
  });

  test("goes with the save that goes through", async () => {
    const worker = await failing();
    await reports(worker, changed);
    const shown = async () =>
      (
        await createPostgresSessionReader(db).getSession(
          worker.caller.ownerId,
          worker.sessionId,
        )
      )?.durability;
    expect(await shown()).toMatchObject({
      checkpoint_pending_reason: "publish_failed",
      checkpoint_pending_cause: changed,
    });
    await append(worker);
    expect((await poll(worker)).input?.turn_id).toBe("3");
    await turnEnds(worker, "3", 1);
    expect(await shown()).toMatchObject({
      checkpoint_pending_reason: null,
      checkpoint_pending_cause: null,
    });
  });

  test.each([
    ["one it can put right", changed, `${saveBlockLine(changed)}\n\ngo on`],
    ["one it can do nothing about", { kind: "storage" }, "go on"],
    ["one nobody knows", undefined, "go on"],
  ] as const)(
    "is said to the agent with the next turn: %s",
    async (_, cause, message) => {
      const worker = await failing();
      await reports(worker, cause);
      await append(worker);
      expect((await poll(worker)).input?.message).toBe(message);
    },
  );
});

/* The worker and the warning may be a later release's: this one takes it. */
describe("the release of a worker that went without its last save", () => {
  test("leaves the session active on its last checkpoint, told once, with no one asked", async () => {
    const worker = await failing();
    expect(await gap(worker)).toBe(true);
    expect(await release(worker)).toEqual({ released: true });

    const row = await rowOf(worker);
    expect(row).toMatchObject({
      admissionState: "active",
      checkpointRevision: 0,
      checkpointPendingReason: null,
      unsavedTurnSequence: 2,
      unsavedToldAt: null,
    });
    expect(await gap(worker)).toBe(false);
    expect(await dropped(worker)).toEqual([
      {
        savedAt: row.checkpointCommittedAt?.toISOString() ?? null,
        leftFor: "saves_failing",
        repository: true,
      },
    ]);
    expect(
      logs.records.filter(
        (record) => record.fields?.metric === "unsaved_releases_total",
      ),
    ).toHaveLength(1);
    // It can still be paused and closed, resting on that checkpoint.
    expect(await pauseBlocker(db, row)).toBeNull();
    expect(await pauseBlocker(db, row, { closing: true })).toBeNull();
    // Again, as a lost answer has it sent: the attempt is no longer its own.
    expect(await release(worker)).toEqual({ released: false });
    expect(await dropped(worker)).toHaveLength(1);
  });

  test.each([
    ["it names a turn that is not the last that ran", {}, "1"],
    ["the thread was not told", { toldS: null }, "2"],
    ["the thread was told just now", { toldS: MINUTE }, "2"],
    ["a person is to settle the reason", { reason: "mirror_error" }, "2"],
  ] as const)("keeps the gap when %s", async (_, state, turnId) => {
    const worker = await failing(state);
    expect(await release(worker, turnId)).toEqual({ released: true });
    expect((await rowOf(worker)).unsavedTurnSequence).toBeNull();
    expect(await gap(worker)).toBe(true);
    expect(await dropped(worker)).toEqual([]);
  });

  test("keeps the gap when the worker names no turn", async () => {
    const worker = await failing();
    const { released } = await gateway().release(worker.principal, {
      ...worker.scope,
      reason: "idle",
    });
    expect(released).toBe(true);
    expect(await gap(worker)).toBe(true);
    expect(await dropped(worker)).toEqual([]);
  });

  /** The session's next worker, once `worker`'s execution is gone, with its first input. */
  async function nextWorker(
    worker: Worker,
    capabilities?: Parameters<typeof claimLaunch>[3],
  ) {
    await append(worker);
    await confirmExecutionGone(db, worker.executionId);
    const next = await claimLaunch(
      db,
      gateway(),
      worker.sessionId,
      capabilities,
    );
    const { input } = await gateway().nextInput(
      next.worker.principal,
      next.worker.scope,
    );
    return { ...next, input };
  }

  test("the next worker starts from the last checkpoint, and its engine is told what it does not remember, once", async () => {
    const worker = await failing();
    await release(worker);
    const next = await nextWorker(worker);

    expect(next.claimed.restore?.revision).toBe(0);
    expect(next.input?.message).toBe(
      [
        `${unsavedWorkLine(true)}\n${UNSAVED_REQUEST_LINE}`,
        "go on",
        NEW_WORKER_LINE,
        NEW_REQUEST_LINE,
        "go on",
      ].join("\n\n"),
    );
    // Whoever asked for that work is counted with it, as long as it runs.
    const counted = async (sequence: number) =>
      (
        await turnRequestersOf(db, {
          sessionId: worker.sessionId,
          sequence,
          prepended: null,
        })
      ).map((turn) => turn.sequence);
    expect(await counted(3)).toEqual([2, 3]);
    // Sent again, as when the answer was lost.
    const again = await gateway().nextInput(
      next.worker.principal,
      next.worker.scope,
    );
    expect(again.input?.message).toBe(next.input?.message);

    await turnEnds({ ...worker, ...next.worker }, "3");
    await append(worker);
    const later = await gateway().nextInput(
      next.worker.principal,
      next.worker.scope,
    );
    expect(later.input?.message).toBe("go on");
    expect(await counted(4)).toEqual([4]);
  });

  test("who asked for that work is known before the next turn is handed out", async () => {
    const worker = await failing();
    await release(worker);
    await append(worker);
    const none = { own: [], counted: [] };
    const next = await turnsWithNext(db, worker.sessionId, none);
    expect(next?.counted.map(({ sequence }) => sequence)).toEqual([2, 3]);
  });

  test("a context a person started afresh since is told nothing of it", async () => {
    const worker = await failing();
    await release(worker);
    await requestContextRestart(db, { id: worker.sessionId }, new Date());
    const next = await nextWorker(worker, {
      workspace_restore: true,
      workspace_stale: true,
    });

    expect(next.input?.message).toBe(`${NEW_WORKER_LINE}\n\ngo on`);
  });

  test("a session with no repository says it had none", async () => {
    const worker = await failing();
    await db
      .update(sessions)
      .set({
        repositoryMode: "none",
        repositoryId: null,
        repoUrl: null,
        branch: null,
      })
      .where(eq(sessions.id, worker.sessionId));
    await release(worker);
    expect(await dropped(worker)).toMatchObject([{ repository: false }]);
  });

  test("a session that was never saved starts over, and its engine is told so", async () => {
    const worker = await attached();
    await turnEnds(worker, "1");
    await idleFor(worker, LATE);
    await db
      .update(sessions)
      .set({ unsavedToldAt: ago(LATE) })
      .where(eq(sessions.id, worker.sessionId));
    await release(worker, "1");

    expect(await dropped(worker)).toEqual([
      { savedAt: null, leftFor: "saves_failing", repository: true },
    ]);
    // Nothing to resume from: it can be closed, not paused.
    const row = await rowOf(worker);
    expect(row.admissionState).toBe("active");
    expect(await pauseBlocker(db, row)).not.toBeNull();
    expect(await pauseBlocker(db, row, { closing: true })).toBeNull();

    const next = await nextWorker(worker);
    expect(next.claimed.restore).toBeNull();
    expect(next.input?.message).toStartWith(
      `${unsavedWorkLine(false)}\n${UNSAVED_REQUEST_LINE}\n\nfirst input\n\n`,
    );
    // A volume that is still there is taken as it is (GitWorkspace.prepare).
    expect(unsavedWorkLine(false)).toContain("check what is there first");
  });

  describe.each([
    ["session_limit", "whose session reached its limit"],
    ["model_removed", "whose session's model is no longer offered"],
    ["worker_replaced", "asked to go for another"],
    ["server_stopped", "whose server shuts down"],
  ] as const)("%s: a worker %s", (leftFor, _whose) => {
    /** Sent away with its last turn just ended, and no one warned ahead. */
    async function sentAway(saved: boolean): Promise<Worker> {
      const worker = saved
        ? await failing({ idleS: 0, toldS: null })
        : await attached();
      if (!saved) await turnEnds(worker, "1");
      if (leftFor === "worker_replaced") {
        await store().requestDrain(worker.ref, null);
      } else if (leftFor === "session_limit") {
        await db
          .update(sessions)
          .set({ costUsd: 5 })
          .where(eq(sessions.id, worker.sessionId));
      }
      return worker;
    }
    const catalog =
      leftFor === "model_removed" ? catalogOf("claude-haiku-5") : CATALOG;
    const goes = (worker: Worker, turnId: string) =>
      testWorkerGateway(db, catalog, {
        work: work(),
        options: {
          ...TEST_WORKER_OPTIONS,
          sessionBudget: { costUsd: 5, tokens: null },
        },
      }).release(worker.principal, {
        ...worker.scope,
        reason: "gone",
        ...(leftFor === "server_stopped" ? { stop_kind: "drain" } : {}),
        unsaved: { turn_id: turnId, reason: "publish_failed" },
      });

    test.each([
      [true, "2", ["go on"]],
      [false, "1", ["first input"]],
    ] as const)(
      "leaves the session active with a save %p, says why, and tells the next turn",
      async (saved, turnId, asked) => {
        const worker = await sentAway(saved);
        expect(await goes(worker, turnId)).toEqual({ released: true });

        const row = await rowOf(worker);
        expect(row).toMatchObject({
          admissionState: "active",
          unsavedTurnSequence: Number(turnId),
        });
        expect(await dropped(worker)).toEqual([
          {
            savedAt: saved
              ? (row.checkpointCommittedAt?.toISOString() ?? null)
              : null,
            leftFor,
            repository: true,
          },
        ]);

        const next = await nextWorker(worker);
        expect((await rowOf(worker)).admissionState).toBe("active");
        expect(next.claimed.restore?.revision).toBe(saved ? 0 : undefined);
        expect(next.input?.message).toStartWith(
          `${unsavedWorkLine(saved)}\n${UNSAVED_REQUEST_LINE}\n\n${asked.join("")}\n\n`,
        );
      },
    );

    test("leaves the gap when a turn ran since, or one is open", async () => {
      const since = await sentAway(true);
      expect(await goes(since, "1")).toEqual({ released: true });
      expect(await gap(since)).toBe(true);
      expect(await dropped(since)).toEqual([]);

      const open = await sentAway(true);
      await db.insert(turns).values({
        sessionId: open.sessionId,
        sequence: 3,
        message: "running",
        status: "running",
      });
      expect(await goes(open, "2")).toEqual({ released: true });
      expect(await dropped(open)).toEqual([]);
    });

    test("gives up nothing a checkpoint covers", async () => {
      const worker = await sentAway(true);
      await db
        .update(turns)
        .set({ status: "cancelled", deliveryStartedAt: null })
        .where(
          and(eq(turns.sessionId, worker.sessionId), eq(turns.sequence, 2)),
        );
      expect(await gap(worker)).toBe(false);
      expect(await goes(worker, "1")).toEqual({ released: true });
      expect((await rowOf(worker)).unsavedTurnSequence).toBeNull();
      expect(await dropped(worker)).toEqual([]);
    });
  });

  test("a gateway that cannot read the session's limits leaves the gap", async () => {
    const worker = await failing({ idleS: 0, toldS: null });
    const released = await testWorkerGateway(db, CATALOG, {
      work: work(),
      options: {
        ...TEST_WORKER_OPTIONS,
        sessionBudget: async () => {
          throw new Error("no answer");
        },
      },
    }).release(worker.principal, {
      ...worker.scope,
      reason: "gone",
      unsaved: { turn_id: "2", reason: "publish_failed" },
    });
    expect(released).toEqual({ released: true });
    expect(await gap(worker)).toBe(true);
  });

  test("the metrics count it by its reason until it goes", async () => {
    const counted = async () =>
      (
        await readPlatformMetrics(db, {
          budget: null,
          buckets: [1],
          storageLimitBytes: null,
        })
      ).unsavedSessions.filter((row) => row.count > 0);
    const worker = await failing({ reason: "workspace_too_large" });
    await failing({ reason: "background_writer" });
    await otherSaved(0);

    expect(await counted()).toEqual([
      { reason: "background_writer", count: 1 },
      { reason: "workspace_too_large", count: 1 },
    ]);
    await release(worker);
    expect(await counted()).toEqual([
      { reason: "background_writer", count: 1 },
    ]);
  });

  test("a turn that runs after it is a gap again", async () => {
    const worker = await failing();
    await release(worker);
    await db.insert(turns).values({
      sessionId: worker.sessionId,
      sequence: 3,
      message: "ran on",
      status: "completed",
      deliveryStartedAt: new Date(),
      endedAt: new Date(),
    });
    expect(await gap(worker)).toBe(true);
  });
});
