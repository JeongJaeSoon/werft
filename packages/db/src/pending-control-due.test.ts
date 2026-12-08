import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { ENDED_ATTEMPT_STATES } from "@werft-ai/contracts";
import {
  createAuthorizationPolicy,
  createPendingRequestService,
  type SessionCatalog,
  type WorkerGateway,
  type WorkerPendingStore,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresTurnInterrupts,
} from "./index.ts";
import * as schema from "./schema.ts";
import { attempts, sessions, turns } from "./schema.ts";
import { createPostgresWorkerPendingStore } from "./sessions/pending-control.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * A turn's one-second pendingControl poll that reports nothing asks without
 * a lock whether the fenced read would hand anything over, and is answered
 * empty when it would not. Anything that read would hand over, write or
 * refuse sends the poll to it, so its answers are the ones it always gave.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000000a");
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: ["claude-sonnet-5"],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: WorkerPendingStore;
let gateway: WorkerGateway;
/** pendingControlAtomic calls, the ones that lock the session row. */
let fencedReads: number;
/** Run right after the lock-free question is answered, before the poll is. */
let afterQuestion: (() => Promise<void>) | undefined;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  store = createPostgresWorkerPendingStore(db);
  fencedReads = 0;
  afterQuestion = undefined;
  gateway = testWorkerGateway(db, CATALOG, {
    pending: {
      ...store,
      pendingControlAtomic(input) {
        fencedReads += 1;
        return store.pendingControlAtomic(input);
      },
      async pendingControlDue(input) {
        const due = await store.pendingControlDue(input);
        await afterQuestion?.();
        return due;
      },
    },
  });
});

afterEach(async () => {
  await client.close();
});

/** A claimed session whose first turn runs on its worker. */
async function runningTurn() {
  const worker = await claimedSession(db, gateway, OWNER);
  const { principal, scope } = worker;
  const next = await gateway.nextInput(principal, scope);
  if (!next.input) throw new Error("no input delivered");
  const turnId = next.input.turn_id;
  const fence = {
    sessionId: scope.session_id,
    attemptId: scope.attempt_id,
    leaseEpoch: scope.lease_epoch,
    executionGeneration: scope.execution_generation,
    authRevision: scope.auth_revision,
  };
  const poll = (extra: Record<string, unknown> = {}) =>
    gateway.pendingControl(principal, {
      ...scope,
      answers_after: 0,
      capabilities: { boundary_stop: true },
      ...extra,
    });
  const due = (answersAfter = 0) =>
    store.pendingControlDue({ fence, answersAfter, settled: [] });
  return { ...worker, turnId, fence, poll, due };
}

type Running = Awaited<ReturnType<typeof runningTurn>>;

async function ask({ principal, scope, turnId }: Running) {
  const requestId = `req_${crypto.randomUUID()}`;
  await gateway.registerPending(principal, {
    ...scope,
    turn_id: turnId,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request: { kind: "permission", tool: "Bash", input: { command: "ls" } },
  });
  return requestId;
}

async function answer(sessionId: string, requestId: string) {
  await createPendingRequestService({
    authorization: createAuthorizationPolicy(),
    store: createPostgresPendingRequests(db),
  }).answer(OWNER, sessionId, {
    idempotencyKey: crypto.randomUUID(),
    body: { request_id: requestId, kind: "permission", decision: "allow" },
  });
}

async function interrupt(sessionId: string, turnId: string) {
  const accepted = await createPostgresTurnInterrupts(db).interruptAtomic({
    principal: OWNER,
    sessionId,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    targetTurnId: turnId,
  });
  expect(accepted.outcome).toBe("accepted");
}

function stopAsked(running: Running) {
  return db
    .update(turns)
    .set({ boundaryStopRequestedAt: new Date(), boundaryStopReason: "yield" })
    .where(
      and(
        eq(turns.sessionId, running.sessionId),
        eq(turns.attemptId, running.fence.attemptId),
      ),
    );
}

const EMPTY = { control: null, answers: [] };

describe("the lock-free question of a pendingControl poll", () => {
  test("a running turn with nothing waiting has nothing due", async () => {
    const running = await runningTurn();
    expect(await running.due()).toBe(false);
  });

  test("an answer is due until the worker's cursor passes it", async () => {
    const running = await runningTurn();
    const requestId = await ask(running);
    expect(await running.due()).toBe(false);
    await answer(running.sessionId, requestId);
    expect(await running.due()).toBe(true);
    const polled = await running.poll();
    const sequence = polled.answers[0]?.sequence;
    expect(sequence).toBeNumber();
    // Handed over but not settled: redelivered to a cursor that is behind.
    expect(await running.due()).toBe(true);
    expect(await running.due(sequence)).toBe(false);
  });

  const DUE: [string, (running: Running) => Promise<unknown>][] = [
    [
      "an interrupt waits on the turn",
      (running) => interrupt(running.sessionId, running.turnId),
    ],
    ["the turn is asked to stop at its next tool", stopAsked],
    [
      "the session is pausing",
      (running) =>
        db
          .update(sessions)
          .set({ admissionState: "pausing" })
          .where(eq(sessions.id, running.sessionId)),
    ],
    [
      "the attempt was never accepted for anything yet",
      (running) =>
        db
          .update(attempts)
          .set({ state: "allocated" })
          .where(eq(attempts.id, running.fence.attemptId)),
    ],
    [
      "the lease ran out",
      (running) =>
        db
          .update(attempts)
          .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
          .where(eq(attempts.id, running.fence.attemptId)),
    ],
    [
      "the session's epoch moved on",
      (running) =>
        db
          .update(sessions)
          .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
          .where(eq(sessions.id, running.sessionId)),
    ],
    [
      "the attempt ended",
      (running) =>
        db
          .update(attempts)
          .set({ state: ENDED_ATTEMPT_STATES[0] })
          .where(eq(attempts.id, running.fence.attemptId)),
    ],
  ];
  for (const [what, change] of DUE) {
    test(`once ${what}, the poll is sent to the fenced read`, async () => {
      const running = await runningTurn();
      expect(await running.due()).toBe(false);
      await change(running);
      expect(await running.due()).toBe(true);
    });
  }

  test("a binding nobody holds is the fenced read's to refuse", async () => {
    const running = await runningTurn();
    expect(
      await store.pendingControlDue({
        fence: { ...running.fence, attemptId: "att_unknown" },
        answersAfter: 0,
        settled: [],
      }),
    ).toBe(true);
  });
});

describe("a pendingControl poll", () => {
  test("that reports nothing and finds nothing is answered empty without the fenced read", async () => {
    const running = await runningTurn();
    expect(await running.poll()).toEqual(EMPTY);
    expect(fencedReads).toBe(0);
  });

  const REPORTS: [string, Record<string, unknown>][] = [
    [
      "a settlement",
      { settled: [{ request_id: "req_unknown", outcome: "expired" }] },
    ],
    [
      "a parked delivery",
      { delivered: [{ request_id: "req_unknown", outcome: "applied" }] },
    ],
    [
      "an attach result",
      {
        attached: [
          {
            repository_id: "sample-app",
            receipt_id: "rcpt_unknown",
            status: "failed",
            failure: "fetch_failed",
          },
        ],
      },
    ],
  ];
  for (const [what, extra] of REPORTS) {
    test(`that carries ${what} takes the fenced read`, async () => {
      const running = await runningTurn();
      await running.poll(extra);
      expect(fencedReads).toBe(1);
    });
  }

  test("is handed an answer through the fenced read", async () => {
    const running = await runningTurn();
    const requestId = await ask(running);
    await answer(running.sessionId, requestId);
    const polled = await running.poll();
    expect(polled.answers).toHaveLength(1);
    expect(fencedReads).toBe(1);
  });

  test("is handed an interrupt through the fenced read", async () => {
    const running = await runningTurn();
    await interrupt(running.sessionId, running.turnId);
    const polled = await running.poll();
    expect(polled.control?.kind).toBe("interrupt");
    expect(fencedReads).toBe(1);
  });

  test("is handed a stop at the next tool through the fenced read", async () => {
    const running = await runningTurn();
    await stopAsked(running);
    const polled = await running.poll();
    expect(polled.control?.kind).toBe("boundary_stop");
    expect(fencedReads).toBe(1);
  });

  test("of an attempt never accepted yet moves it to starting under the fence", async () => {
    const running = await runningTurn();
    await db
      .update(attempts)
      .set({ state: "allocated" })
      .where(eq(attempts.id, running.fence.attemptId));
    expect(await running.poll()).toEqual(EMPTY);
    expect(fencedReads).toBe(1);
    const [row] = await db
      .select({ state: attempts.state })
      .from(attempts)
      .where(eq(attempts.id, running.fence.attemptId));
    expect(row?.state).toBe("starting");
  });

  test("whose lease ran out is told so, as the fenced read always told it", async () => {
    const running = await runningTurn();
    await db
      .update(attempts)
      .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
      .where(eq(attempts.id, running.fence.attemptId));
    await expect(running.poll()).rejects.toMatchObject({
      status: 409,
      code: "LEASE_EXPIRED",
    });
    expect(fencedReads).toBe(1);
  });

  test("of an epoch moved on is told another owns the session", async () => {
    const running = await runningTurn();
    await db
      .update(sessions)
      .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
      .where(eq(sessions.id, running.sessionId));
    await expect(running.poll()).rejects.toMatchObject({
      status: 409,
      code: "STALE_EPOCH",
    });
    expect(fencedReads).toBe(1);
  });

  test("answered empty just before an answer lands leaves it to the next poll, which is handed it", async () => {
    const running = await runningTurn();
    const requestId = await ask(running);
    afterQuestion = async () => {
      afterQuestion = undefined;
      await answer(running.sessionId, requestId);
    };
    expect(await running.poll()).toEqual(EMPTY);
    expect(fencedReads).toBe(0);
    const next = await running.poll();
    expect(next.answers).toHaveLength(1);
    expect(fencedReads).toBe(1);
  });
});
