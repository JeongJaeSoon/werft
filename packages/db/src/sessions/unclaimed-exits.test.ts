import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ExecutionRef,
  hashWorkerToken,
  unclaimedExit,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSchedulerStore,
  createPostgresWorkerUnitOfWork,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { TEST_QUEUE, workerLeaves } from "../testing/launches.ts";
import { queuedSession, sessionRow } from "../testing/sessions.ts";
import {
  fixtureRelease,
  TEST_CONNECTION_ID,
  testClaimCatalog,
} from "../testing/spec-pins.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

const HERE = "https://example.invalid/app.git";
const MOVED = "https://moved.invalid/app.git";

const store = () =>
  createPostgresSchedulerStore(db, {
    sessionBudget: { costUsd: 1_000, tokens: null },
    connectForLock: () => Promise.reject(new Error("no pass runs here")),
  });

const ASKED_IN_VAIN = unclaimedExit({
  exitCode: 0,
  terminationReason: "Completed",
});

/**
 * A session of a repository at an address this API does not have, over a
 * connection whose credential it could not read: another API may run it.
 */
async function unreadableHere() {
  const sessionId = await queuedSession(db, {
    principal: { ownerId: randomUUID() },
    agentReleaseId: await fixtureRelease(db),
    repository: { id: "sample-app", url: MOVED, branch: "main" },
  });
  const launched = async () => {
    const intent = await store().reserveLaunch({
      backend: "local_docker",
      image: "worker:test",
      now: new Date(),
      queue: TEST_QUEUE,
      resources: { cpus: 1, memoryBytes: 512 * 1024 * 1024, pidsLimit: 64 },
      sessionId,
      slotLimit: 1_000,
    });
    if (!intent) throw new Error("no reservation");
    return intent;
  };
  return { launched, sessionId };
}

/** What a worker of the launch is answered, by an API that can run it or not. */
async function asks(ref: ExecutionRef, readable = false) {
  const nonce = await store().issueBootstrapNonce(ref);
  const { outcome } = await createPostgresWorkerUnitOfWork(db).claimAtomic({
    settingsGeneration: Number.MAX_SAFE_INTEGER,
    unsettledRepositoryIds: new Set(),
    unsettledConnectionIds: new Set(readable ? [] : [TEST_CONNECTION_ID]),
    runnable: testClaimCatalog([
      {
        repositoryId: "sample-app",
        url: readable ? MOVED : HERE,
        branch: "main",
      },
    ]),
    budget: { costUsd: 1_000, tokens: null },
    nonceHash: hashWorkerToken(nonce),
    executionId: ref.executionId,
    executionGeneration: ref.generation,
    attemptId: `att_${randomUUID()}`,
    credentialHash: hashWorkerToken(`tok-${randomUUID()}`),
    credentialTtlMs: 60_000,
    egress: {
      providerHash: hashWorkerToken(`wep-${randomUUID()}`),
      repositoryHash: hashWorkerToken(`wer-${randomUUID()}`),
      objectStoreHash: hashWorkerToken(`weo-${randomUUID()}`),
      bindingsOf: () => ({
        provider: "provider",
        repository: "repository",
        object_store: "sessions/s/",
      }),
    },
    leaseTtlMs: 60_000,
    now: new Date(),
  });
  return outcome;
}

/** The launch's worker ended so, and another is due at once. */
async function ended(ref: ExecutionRef, error: string) {
  const [launch] = await db
    .select()
    .from(schema.workerLaunches)
    .where(eq(schema.workerLaunches.executionId, ref.executionId));
  if (!launch) throw new Error("no launch");
  expect(
    await store().recordLaunchFailure(ref, {
      error,
      expectedAttempts: launch.launchAttempts,
      expectedCount: launch.launchFailureCount,
      quarantine: false,
      retryDelayMs: 0,
    }),
  ).toBe("backing_off");
}

describe("a session whose connection this API could not read", () => {
  test("is given another worker after one left without it, and stops after a second in a row", async () => {
    const { launched, sessionId } = await unreadableHere();
    const launch = await launched();
    expect(await asks(launch)).toBe("no_session");

    await ended(launch, ASKED_IN_VAIN);
    expect(await asks(launch)).toBe("no_session");
    expect((await sessionRow(db, sessionId)).status).toBe("queued");

    await ended(launch, ASKED_IN_VAIN);
    expect(await asks(launch)).toBe("catalog_mismatch");
    const turns = await db
      .select({
        reason: schema.turns.terminalReason,
        status: schema.turns.status,
      })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, sessionId));
    expect(turns).toEqual([{ reason: "catalog_mismatch", status: "failed" }]);
  });

  test.each([
    ["the launch never came up", "the provider never answered the launch"],
    ["the worker crashed", unclaimedExit({ exitCode: 1 })],
    ["how the worker ended is not known", unclaimedExit({})],
  ])(
    "is not stopped where the two are not in a row: %s between",
    async (_how, between) => {
      const { launched } = await unreadableHere();
      const launch = await launched();
      for (const error of [ASKED_IN_VAIN, between, ASKED_IN_VAIN]) {
        await ended(launch, error);
        expect(await asks(launch)).toBe("no_session");
      }
      await ended(launch, ASKED_IN_VAIN);
      expect(await asks(launch)).toBe("catalog_mismatch");
    },
  );

  test("is counted from the start once a worker was given it", async () => {
    const { launched, sessionId } = await unreadableHere();
    const first = await launched();
    await ended(first, ASKED_IN_VAIN);
    expect(await asks(first, true)).toBe("claimed");
    await workerLeaves(db, sessionId);
    // It left before it was ready, so the next waits a moment.
    await db
      .update(schema.sessions)
      .set({ restoreRetryAt: null })
      .where(eq(schema.sessions.id, sessionId));

    const second = await launched();
    await ended(second, ASKED_IN_VAIN);
    expect(await asks(second)).toBe("no_session");
  });
});
