import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  ENDED_ATTEMPT_STATES,
  type PendingControlRequest,
} from "@werft-ai/contracts";
import {
  type Caller,
  createPendingRequestService,
  type SessionCatalog,
  type WorkerGateway,
  type WorkerPendingStore,
  workerTokenHash,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, ne, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
} from "./index.ts";
import * as schema from "./schema.ts";
import { attempts, sessions, turns, workerCredentials } from "./schema.ts";
import { createPostgresRepositoryAttachments } from "./sessions/repository-attachments.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * A turn's one-second pendingControl poll that reports nothing asks without
 * a lock whether the fenced read would hand anything over, and is answered
 * empty when it would not. Anything that read would hand over, write or
 * refuse sends the poll to it, so its answers are the ones it always gave.
 */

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
    docs: {
      url: "https://example.invalid/docs.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
});

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let store: WorkerPendingStore;
let gateway: WorkerGateway;
let owner: Caller;
/** pendingControlAtomic calls, the ones that lock the session row. */
let fencedReads: number;
/** pendingControlDue calls. */
let dueAsked: number;
/** Run right after the lock-free question is answered, before the poll is. */
let afterQuestion: (() => Promise<void>) | undefined;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  owner = await newWorkspaceAdmin(db);
  store = createPostgresWorkerPendingStore(db);
  fencedReads = 0;
  dueAsked = 0;
  afterQuestion = undefined;
  gateway = testWorkerGateway(db, CATALOG, {
    pending: {
      ...store,
      pendingControlAtomic(input) {
        fencedReads += 1;
        return store.pendingControlAtomic(input);
      },
      async pendingControlDue(input) {
        dueAsked += 1;
        const due = await store.pendingControlDue(input);
        await afterQuestion?.();
        return due;
      },
      async pendingControlQuiet(input) {
        const quiet = await store.pendingControlQuiet(input);
        await afterQuestion?.();
        return quiet;
      },
    },
  });
});

afterEach(async () => {
  await client.close();
});

/** A claimed session whose first turn runs on its worker. */
async function runningTurn() {
  const worker = await claimedSession(db, gateway, owner);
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
    authorization: databasePolicy(db),
    store: createPostgresPendingRequests(db),
  }).answer(owner, sessionId, {
    idempotencyKey: crypto.randomUUID(),
    body: { request_id: requestId, kind: "permission", decision: "allow" },
  });
}

async function interrupt(sessionId: string, turnId: string) {
  const accepted = await createPostgresTurnInterrupts(db).interruptAtomic({
    principal: owner,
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

describe("a pendingControl poll asked with its token in one statement", () => {
  const bodyOf = (
    running: Running,
    extra: Record<string, unknown> = {},
  ): PendingControlRequest => ({
    ...running.scope,
    answers_after: 0,
    capabilities: { boundary_stop: true },
    ...extra,
  });

  /** As the route takes it: the one statement, then the whole poll. */
  async function polled(token: string, body: PendingControlRequest) {
    const quiet = await gateway.quietPendingControl(token, body);
    if (quiet !== null) return quiet;
    return gateway.pendingControl(
      await gateway.authenticate(token),
      body,
      true,
    );
  }

  test("that reports and finds nothing is one statement, where authenticate and the whole poll are three", async () => {
    const running = await runningTurn();
    const statements: string[] = [];
    const recorded = drizzle(client, {
      schema,
      logger: { logQuery: (query) => statements.push(query) },
    });
    const counted = testWorkerGateway(recorded, CATALOG, {
      pending: createPostgresWorkerPendingStore(recorded),
      attachments: createPostgresRepositoryAttachments(recorded),
    });
    const body = bodyOf(running);
    const quiet = await counted.quietPendingControl(running.token, body);
    expect(statements).toHaveLength(1);
    statements.length = 0;
    const whole = await counted.pendingControl(
      await counted.authenticate(running.token),
      body,
    );
    expect(statements).toHaveLength(3);
    expect(quiet).toEqual(whole);
    expect(quiet).toEqual({ attachments: [], ...EMPTY });
  });

  const REFUSED: [
    string,
    (running: Running) => Promise<unknown>,
    { status: number; code: string },
  ][] = [
    [
      "the lease ran out",
      (running) =>
        db
          .update(attempts)
          .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
          .where(eq(attempts.id, running.fence.attemptId)),
      { status: 409, code: "LEASE_EXPIRED" },
    ],
    [
      "the session's epoch moved on",
      (running) =>
        db
          .update(sessions)
          .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
          .where(eq(sessions.id, running.sessionId)),
      { status: 409, code: "STALE_EPOCH" },
    ],
    [
      "the attempt ended",
      (running) =>
        db
          .update(attempts)
          .set({ state: ENDED_ATTEMPT_STATES[0] })
          .where(eq(attempts.id, running.fence.attemptId)),
      { status: 401, code: "UNAUTHORIZED" },
    ],
    [
      "its token was revoked",
      (running) =>
        db
          .update(workerCredentials)
          .set({ revokedAt: new Date() })
          .where(gatewayCredentialOf(running)),
      { status: 401, code: "UNAUTHORIZED" },
    ],
    [
      "its token ran out",
      (running) =>
        db
          .update(workerCredentials)
          .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
          .where(gatewayCredentialOf(running)),
      { status: 401, code: "UNAUTHORIZED" },
    ],
    [
      "its token is the attempt's for another purpose",
      async (running) => {
        await db
          .update(workerCredentials)
          .set({ tokenHash: crypto.getRandomValues(new Uint8Array(32)) })
          .where(gatewayCredentialOf(running));
        const [egress] = await db
          .select({ purpose: workerCredentials.purpose })
          .from(workerCredentials)
          .where(
            and(
              eq(workerCredentials.attemptId, running.fence.attemptId),
              ne(workerCredentials.purpose, "gateway"),
            ),
          )
          .limit(1);
        if (!egress) throw new Error("no egress token");
        await db
          .update(workerCredentials)
          .set({ tokenHash: workerTokenHash(running.token) })
          .where(
            and(
              eq(workerCredentials.attemptId, running.fence.attemptId),
              eq(workerCredentials.purpose, egress.purpose),
            ),
          );
      },
      { status: 401, code: "UNAUTHORIZED" },
    ],
  ];
  for (const [what, change, refusal] of REFUSED) {
    test(`once ${what}, is refused as the whole poll refuses it`, async () => {
      const running = await runningTurn();
      expect(await polled(running.token, bodyOf(running))).toEqual(EMPTY);
      await change(running);
      const quiet = gateway.quietPendingControl(running.token, bodyOf(running));
      // A live token on an attempt the session moved past is refused at
      // once, with the answer the fenced read gives it; the rest go on.
      if (refusal.code === "STALE_EPOCH") {
        await expect(quiet).rejects.toMatchObject(refusal);
      } else {
        expect(await quiet).toBeNull();
      }
      await expect(
        polled(running.token, bodyOf(running)),
      ).rejects.toMatchObject(refusal);
    });
  }

  test("of a token that is not the binding's own is refused as the whole poll refuses it", async () => {
    const running = await runningTurn();
    const other = await runningTurn();
    const named = bodyOf(running, {
      session_id: running.scope.session_id.toUpperCase(),
    });
    const cases: [string, PendingControlRequest, number, string][] = [
      [other.token, bodyOf(running), 403, "FORBIDDEN"],
      [running.token, named, 403, "FORBIDDEN"],
      [`wsc_${crypto.randomUUID()}`, bodyOf(running), 401, "UNAUTHORIZED"],
    ];
    for (const [token, body, status, code] of cases) {
      expect(await gateway.quietPendingControl(token, body)).toBeNull();
      await expect(polled(token, body)).rejects.toMatchObject({
        status,
        code,
      });
    }
  });

  test("that pairs its own session with another session's attempt is never answered empty, and hands nothing of the other's over", async () => {
    const running = await runningTurn();
    const other = await runningTurn();
    const crossed = bodyOf(other, { session_id: running.scope.session_id });
    const refused = async () => {
      for (const token of [running.token, other.token]) {
        expect(await gateway.quietPendingControl(token, crossed)).toBeNull();
        await expect(polled(token, crossed)).rejects.toMatchObject({
          status: 403,
          code: "FORBIDDEN",
        });
      }
    };
    // Nothing is due on either session, so only the pairing refuses it.
    await refused();
    const requestId = await ask(other);
    await answer(other.sessionId, requestId);
    await refused();
    const handed = await polled(other.token, bodyOf(other));
    expect(handed.answers).toHaveLength(1);
  });

  for (const [what, extra] of REPORTS) {
    test(`that carries ${what} is the whole poll's`, async () => {
      const running = await runningTurn();
      expect(
        await gateway.quietPendingControl(
          running.token,
          bodyOf(running, extra),
        ),
      ).toBeNull();
    });
  }

  test("is the whole poll's while a repository attachment waits, which hands the order out", async () => {
    const running = await runningTurn();
    const attachments = createPostgresRepositoryAttachments(db);
    const whole = testWorkerGateway(db, CATALOG, {
      pending: store,
      attachments,
    });
    await db
      .update(sessions)
      .set({ attachedRepositoryIds: [] })
      .where(eq(sessions.id, running.sessionId));
    const requested = await attachments.request({
      ownerId: owner.ownerId,
      sessionId: running.sessionId,
      attemptId: running.fence.attemptId,
      repositoryId: "docs",
      branch: "main",
      actor: {
        principal: { kind: "user", id: "user-1" },
        actor_user_id: "user-1",
        agent_id: null,
      },
      requestId: crypto.randomUUID(),
      result: { repository_id: "docs", attempt_id: running.fence.attemptId },
    });
    expect(requested.outcome).toBe("requested");
    const body = bodyOf(running);
    expect(await whole.quietPendingControl(running.token, body)).toBeNull();
    const polledWhole = await whole.pendingControl(running.principal, body);
    expect(polledWhole.attachments?.map((order) => order.id)).toEqual(["docs"]);
  });

  test("handed something goes the whole way without asking twice", async () => {
    const running = await runningTurn();
    const requestId = await ask(running);
    await answer(running.sessionId, requestId);
    const handed = await polled(running.token, bodyOf(running));
    expect(handed.answers).toHaveLength(1);
    expect(fencedReads).toBe(1);
    expect(dueAsked).toBe(0);
  });

  test("answered empty just before an answer lands leaves it to the next poll, which is handed it", async () => {
    const running = await runningTurn();
    const requestId = await ask(running);
    afterQuestion = async () => {
      afterQuestion = undefined;
      await answer(running.sessionId, requestId);
    };
    expect(await polled(running.token, bodyOf(running))).toEqual(EMPTY);
    expect(fencedReads).toBe(0);
    const next = await polled(running.token, bodyOf(running));
    expect(next.answers).toHaveLength(1);
    expect(fencedReads).toBe(1);
  });
});

function gatewayCredentialOf(running: Running) {
  return and(
    eq(workerCredentials.attemptId, running.fence.attemptId),
    eq(workerCredentials.purpose, "gateway"),
  );
}

describe("a pendingControl poll's quiet verdict", () => {
  const verdictOf = (
    running: Running,
    over: {
      token?: string;
      fence?: Partial<Running["fence"]>;
    } = {},
  ) =>
    store.pendingControlQuiet({
      fence: { ...running.fence, ...over.fence },
      answersAfter: 0,
      settled: [],
      boundaryStop: {},
      tokenHash: workerTokenHash(over.token ?? running.token),
    });

  /** What authenticate and the whole poll answer the same request. */
  async function wholeAnswer(
    running: Running,
    over: { token?: string; fence?: Partial<Running["fence"]> } = {},
  ) {
    const body = {
      ...running.scope,
      ...(over.fence?.sessionId === undefined
        ? {}
        : { session_id: over.fence.sessionId }),
      ...(over.fence?.leaseEpoch === undefined
        ? {}
        : { lease_epoch: over.fence.leaseEpoch }),
      ...(over.fence?.executionGeneration === undefined
        ? {}
        : { execution_generation: over.fence.executionGeneration }),
      ...(over.fence?.authRevision === undefined
        ? {}
        : { auth_revision: over.fence.authRevision }),
      answers_after: 0,
    };
    try {
      const principal = await gateway.authenticate(over.token ?? running.token);
      await gateway.pendingControl(principal, body);
      return "answered";
    } catch (error) {
      const { status, code } = error as { status: number; code: string };
      return { status, code };
    }
  }

  const bump = (running: Running) =>
    db
      .update(sessions)
      .set({ leaseEpoch: sql`${sessions.leaseEpoch} + 1` })
      .where(eq(sessions.id, running.sessionId));

  test("nothing due is empty, and the whole poll answers it", async () => {
    const running = await runningTurn();
    expect(await verdictOf(running)).toBe("empty");
    expect(await wholeAnswer(running)).toBe("answered");
  });

  /** A repository attachment the attempt has not yet been handed. */
  async function attachmentWaits(running: Running) {
    await db
      .update(sessions)
      .set({ attachedRepositoryIds: [] })
      .where(eq(sessions.id, running.sessionId));
    const requested = await createPostgresRepositoryAttachments(db).request({
      ownerId: owner.ownerId,
      sessionId: running.sessionId,
      attemptId: running.fence.attemptId,
      repositoryId: "docs",
      branch: "main",
      actor: {
        principal: { kind: "user", id: "user-1" },
        actor_user_id: "user-1",
        agent_id: null,
      },
      requestId: crypto.randomUUID(),
      result: { repository_id: "docs", attempt_id: running.fence.attemptId },
    });
    expect(requested.outcome).toBe("requested");
  }

  test("a session epoch moved past the attempt's is stale, as the whole poll refuses it", async () => {
    const running = await runningTurn();
    await bump(running);
    expect(await verdictOf(running)).toBe("stale");
    expect(await wholeAnswer(running)).toEqual({
      status: 409,
      code: "STALE_EPOCH",
    });
  });

  test("stale holds with a repository attachment waiting, which the refusal comes before", async () => {
    const running = await runningTurn();
    await bump(running);
    await attachmentWaits(running);
    expect(await verdictOf(running)).toBe("stale");
  });

  const ASK: [
    string,
    (running: Running) => Promise<unknown>,
    (running: Running, other: Running) => Parameters<typeof verdictOf>[1],
    { status: number; code: string },
  ][] = [
    [
      "the attempt ended, its epochs the same",
      (running) =>
        db
          .update(attempts)
          .set({ state: ENDED_ATTEMPT_STATES[0] })
          .where(eq(attempts.id, running.fence.attemptId)),
      () => ({}),
      // Its token no longer authenticates, so the whole poll says so.
      { status: 401, code: "UNAUTHORIZED" },
    ],
    [
      "only the lease ended",
      (running) =>
        db
          .update(attempts)
          .set({ leaseExpiresAt: sql`clock_timestamp() - interval '1 second'` })
          .where(eq(attempts.id, running.fence.attemptId)),
      () => ({}),
      { status: 409, code: "LEASE_EXPIRED" },
    ],
    [
      "the attempt's epoch is not the request's, the session's moved too",
      async (running) => {
        await bump(running);
        await db
          .update(attempts)
          .set({ leaseEpoch: sql`${attempts.leaseEpoch} + 1` })
          .where(eq(attempts.id, running.fence.attemptId));
      },
      () => ({}),
      { status: 409, code: "STALE_EPOCH" },
    ],
    [
      "the request is ahead of the attempt's epoch",
      (running) => bump(running),
      (running) => ({
        fence: { leaseEpoch: running.fence.leaseEpoch + 1 },
      }),
      { status: 403, code: "FORBIDDEN" },
    ],
    [
      "the request's execution generation is behind the attempt's",
      async () => {},
      (running) => ({
        fence: { executionGeneration: running.fence.executionGeneration - 1 },
      }),
      { status: 409, code: "STALE_EPOCH" },
    ],
    [
      "the request's execution generation is ahead of the attempt's",
      async () => {},
      (running) => ({
        fence: { executionGeneration: running.fence.executionGeneration + 1 },
      }),
      { status: 403, code: "FORBIDDEN" },
    ],
    [
      "the request's auth revision is behind the attempt's",
      async () => {},
      (running) => ({
        fence: { authRevision: running.fence.authRevision - 1 },
      }),
      { status: 409, code: "STALE_EPOCH" },
    ],
    [
      "the request's auth revision is ahead of the attempt's",
      async () => {},
      (running) => ({
        fence: { authRevision: running.fence.authRevision + 1 },
      }),
      { status: 403, code: "FORBIDDEN" },
    ],
    [
      "the token is another attempt's",
      (running) => bump(running),
      (_running, other) => ({ token: other.token }),
      { status: 403, code: "FORBIDDEN" },
    ],
    [
      "the token was revoked",
      async (running) => {
        await bump(running);
        await db
          .update(workerCredentials)
          .set({ revokedAt: new Date() })
          .where(gatewayCredentialOf(running));
      },
      () => ({}),
      { status: 401, code: "UNAUTHORIZED" },
    ],
    [
      "the token ran out",
      async (running) => {
        await bump(running);
        await db
          .update(workerCredentials)
          .set({ expiresAt: sql`clock_timestamp() - interval '1 second'` })
          .where(gatewayCredentialOf(running));
      },
      () => ({}),
      { status: 401, code: "UNAUTHORIZED" },
    ],
    [
      "the session id is not the attempt's, as sent",
      (running) => bump(running),
      (running) => ({
        fence: { sessionId: running.fence.sessionId.toUpperCase() },
      }),
      { status: 403, code: "FORBIDDEN" },
    ],
  ];
  for (const [what, change, over, whole] of ASK) {
    test(`${what} is ask, never stale`, async () => {
      const running = await runningTurn();
      const other = await runningTurn();
      await change(running);
      const named = await over(running, other);
      expect(await verdictOf(running, named)).toBe("ask");
      expect(await wholeAnswer(running, named)).toEqual(whole);
    });
  }

  test("a session that is not the attempt's has no row, so it is ask", async () => {
    const running = await runningTurn();
    const other = await runningTurn();
    await bump(running);
    expect(
      await verdictOf(running, { fence: { sessionId: other.sessionId } }),
    ).toBe("ask");
  });

  const DUE_ASK: [string, (running: Running) => Promise<unknown>][] = [
    [
      "an answer waits",
      async (running) => answer(running.sessionId, await ask(running)),
    ],
    [
      "an interrupt waits",
      (running) => interrupt(running.sessionId, running.turnId),
    ],
    ["the turn is asked to stop", stopAsked],
    [
      "the session is draining",
      (running) =>
        db
          .update(sessions)
          .set({ admissionState: "pausing" })
          .where(eq(sessions.id, running.sessionId)),
    ],
    ["a repository attachment waits", attachmentWaits],
  ];
  for (const [what, change] of DUE_ASK) {
    test(`${what} is ask`, async () => {
      const running = await runningTurn();
      await change(running);
      expect(await verdictOf(running)).toBe("ask");
    });
  }
});
