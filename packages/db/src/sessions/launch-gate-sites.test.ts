import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { hashWorkerToken } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import * as schema from "../schema.ts";
import { events, sessions, turns, unassignedSessions } from "../schema.ts";
import {
  launchSession,
  type TestLaunch,
  waitingIds,
} from "../testing/launches.ts";
import {
  makeFixtureRelease,
  sessionPinColumns,
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testClaimCatalog,
} from "../testing/spec-pins.ts";
import { holdIncompatibleBeforeLaunch } from "./restore-failures.ts";
import { moveSessionsToSuccessors } from "./worker-unit-of-work.ts";

/**
 * Which gate each place asks, on the real store: launch-gate.test.ts holds
 * the table's values, and a place that named another gate would pass it.
 * Each scene sets one column by hand and leaves the rest as they were, since
 * the commands that set it move the admission or the epoch along with it and
 * another check would answer first.
 */

const REPOSITORY = {
  repositoryId: "repo-a",
  url: "https://example.invalid/repo.git",
  branch: "main",
};
const BUDGET = { costUsd: 1_000, tokens: null };
const SUCCESSOR = "claude-sonnet-5-1";
const HOUR_MS = 3_600_000;

type SessionColumns = Partial<typeof sessions.$inferInsert>;

/** One column set by hand, as the scene's name says it. */
const SET_BY_HAND = {
  "awaiting takeover": () => ({ takeoverRequiredAt: new Date() }),
  "a deleted source": () => ({ sourceDeletedAt: new Date() }),
  "over budget": () => ({ costUsd: BUDGET.costUsd + 1 }),
  "a restore backoff": () => ({
    restoreRetryAt: new Date(Date.now() + HOUR_MS),
  }),
  "a revoked execution": () => ({
    executionRevokedAt: new Date(),
    executionRevokedReason: "by hand",
  }),
} satisfies Record<string, () => SessionColumns>;

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: ReturnType<typeof createPostgresSchedulerStore>;
let work: ReturnType<typeof createPostgresWorkerUnitOfWork>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  store = createPostgresSchedulerStore(db, {
    sessionBudget: BUDGET,
    connectForLock: () => Promise.reject(new Error("no pass lock is taken")),
  });
  work = createPostgresWorkerUnitOfWork(db);
});

afterEach(async () => {
  await client.close();
});

/** An active session of a release, one turn queued, signalled for a launch. */
async function waiting(columns: SessionColumns = {}): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(sessions).values({
    admissionState: "active",
    agentReleaseId: await makeFixtureRelease(db),
    ...sessionPinColumns(),
    branch: REPOSITORY.branch,
    id,
    ownerId: "owner-a",
    repoUrl: REPOSITORY.url,
    repositoryId: REPOSITORY.repositoryId,
    ...columns,
  });
  await db.insert(turns).values({
    message: "hello",
    sequence: 1,
    sessionId: id,
    status: "queued",
  });
  await db.insert(unassignedSessions).values({ sessionId: id });
  return id;
}

const set = (sessionId: string, columns: SessionColumns) =>
  db.update(sessions).set(columns).where(eq(sessions.id, sessionId));

async function rowOf(sessionId: string) {
  const [row] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!row) throw new Error("session vanished");
  return row;
}

function claim(launch: TestLaunch) {
  return work.claimAtomic({
    attemptId: `att-${crypto.randomUUID()}`,
    settingsGeneration: null,
    unsettledRepositoryIds: new Set(),
    unsettledConnectionIds: new Set(),
    budget: BUDGET,
    credentialHash: hashWorkerToken(`wkt-${crypto.randomUUID()}`),
    credentialTtlMs: 60_000,
    egress: {
      providerHash: hashWorkerToken(`wep-${crypto.randomUUID()}`),
      repositoryHash: hashWorkerToken(`wer-${crypto.randomUUID()}`),
      objectStoreHash: hashWorkerToken(`weo-${crypto.randomUUID()}`),
      bindingsOf: () => ({
        provider: "provider",
        repository: "repository",
        object_store: "sessions/s/",
      }),
    },
    executionGeneration: launch.generation,
    executionId: launch.executionId,
    leaseTtlMs: 60_000,
    nonceHash: hashWorkerToken(launch.nonce),
    now: new Date(),
    runnable: testClaimCatalog([REPOSITORY]),
  });
}

/** A session a worker claimed, and the launch it claimed it with. */
async function claimed() {
  const sessionId = await waiting();
  const launch = await launchSession(db, { sessionId });
  expect((await claim(launch)).outcome).toBe("claimed");
  return { sessionId, launch };
}

describe("a claim asked for again", () => {
  test("is handed its binding back", async () => {
    const { launch } = await claimed();
    expect((await claim(launch)).outcome).toBe("replayed");
  });

  // The binding is the one the first answer carried: what stops a new turn
  // on a bound session stops it at the worker's next input, not here.
  test.each([
    "awaiting takeover",
    "a deleted source",
    "over budget",
    "a restore backoff",
  ] as const)(
    "is handed its binding back on a session with %s",
    async (state) => {
      const { sessionId, launch } = await claimed();
      await set(sessionId, SET_BY_HAND[state]());
      expect((await claim(launch)).outcome).toBe("replayed");
    },
  );

  test("is refused on a session with a revoked execution, its admission and epoch as they were", async () => {
    const { sessionId, launch } = await claimed();
    await set(sessionId, SET_BY_HAND["a revoked execution"]());
    expect((await claim(launch)).outcome).toBe("invalid_credential");
  });

  test("is refused on a session that left launchable admission", async () => {
    const { sessionId, launch } = await claimed();
    await set(sessionId, { admissionState: "pausing" });
    expect((await claim(launch)).outcome).toBe("invalid_credential");
  });
});

describe("a checkpoint held as incompatible before launch", () => {
  const hold = (sessionId: string) =>
    holdIncompatibleBeforeLaunch(db, {
      sessionId,
      checkpointRevision: 1,
      reason: "incompatible_checkpoint",
      detail: "no worker image restores it",
      now: new Date(),
    });

  test("is held on an active session", async () => {
    expect(await hold(await waiting({ checkpointRevision: 1 }))).toBe("held");
  });

  // Admission is all it asks: the hold sends the session to an operator,
  // which none of these stands in the way of.
  test.each([
    "awaiting takeover",
    "a deleted source",
    "over budget",
    "a restore backoff",
    "a revoked execution",
  ] as const)("is held on a session with %s", async (state) => {
    const sessionId = await waiting({
      checkpointRevision: 1,
      ...SET_BY_HAND[state](),
    });
    expect(await hold(sessionId)).toBe("held");
  });

  test("is stale on a session that left launchable admission", async () => {
    const sessionId = await waiting({
      admissionState: "paused",
      checkpointRevision: 1,
    });
    expect(await hold(sessionId)).toBe("stale");
  });
});

describe("the sessions a claim moves to their model's successor", () => {
  const move = (sessionId: string) =>
    moveSessionsToSuccessors(
      db,
      { partition: "default", sessionId },
      {
        modelMoves: [
          { connectionId: TEST_CONNECTION_ID, from: TEST_MODEL, to: SUCCESSOR },
        ],
        now: new Date(),
      },
    );

  const migrations = async (sessionId: string) =>
    (
      await db
        .select({ payload: events.payload })
        .from(events)
        .where(eq(events.sessionId, sessionId))
    ).filter(
      (event) =>
        (event.payload as { subtype?: string } | null)?.subtype ===
        "model_migrated",
    );

  test("a waiting session moves and says so", async () => {
    const sessionId = await waiting();
    expect(await move(sessionId)).toBe(1);
    expect((await rowOf(sessionId)).model).toBe(SUCCESSOR);
    expect(await migrations(sessionId)).toHaveLength(1);
  });

  test.each([
    "awaiting takeover",
    "a deleted source",
    "a revoked execution",
  ] as const)(
    "a session with %s keeps its model and says nothing",
    async (state) => {
      const sessionId = await waiting(SET_BY_HAND[state]());
      expect(await move(sessionId)).toBe(0);
      expect((await rowOf(sessionId)).model).toBe(TEST_MODEL);
      expect(await migrations(sessionId)).toEqual([]);
    },
  );
});

describe("the launch queue", () => {
  const queued = async () =>
    waitingIds(await store.inspectDemand({ limit: 10 }));

  test("lists a waiting session until a launch holds a slot for it", async () => {
    const sessionId = await waiting();
    expect(await queued()).toEqual([sessionId]);
    await launchSession(db, { sessionId });
    expect(await queued()).toEqual([]);
  });

  // The queue reads no `pod_id`: the slot its launch holds until the
  // execution is seen gone stands in for it.
  test("lists no bound session, even one a signal still names", async () => {
    const { sessionId } = await claimed();
    expect((await rowOf(sessionId)).podId).not.toBeNull();
    await db.insert(unassignedSessions).values({ sessionId });
    expect(await queued()).toEqual([]);
  });
});
