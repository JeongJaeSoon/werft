import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { WebSessionId } from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createAuthorizationPolicy,
  createUsageService,
  type SessionBudget,
  type WorkerGateway,
} from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresSessionControl,
  createPostgresSessionUnitOfWork,
  createPostgresSlackOutboxStore,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  sayWorkContinued,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { createPostgresRoutineStore } from "../routines/routine-store.ts";
import * as schema from "../schema.ts";
import {
  memberships,
  receipts,
  sessions,
  turns,
  unassignedSessions,
  users,
  workerLaunches,
  workspaces,
} from "../schema.ts";
import { failResumeOf, retryRestoreOf } from "../testing/failed-resume.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import { CATALOG } from "../testing/litellm-catalog.ts";
import { routineInput, routineWorld } from "../testing/routines.ts";
import { fixtureSessionThread } from "../testing/session-thread.ts";
import { claimedSession } from "../testing/sessions.ts";
import { createPostgresUsageReader } from "../usage/usage-reader.ts";

/**
 * A session that counts no cost pauses between turns each time it has used
 * another ten million provider tokens: the turn ends as it would, the
 * session drains to paused, and only a person's input or a resume carries
 * it on. The session's token limit, when set, comes first and fails as ever.
 */

const OWNER = testCaller("00000000-0000-4000-8000-00000000003a");
const NO_LIMIT: SessionBudget = { costUsd: 1_000, tokens: null };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
});

afterEach(async () => {
  await client.close();
});

function gatewayWith(budget: SessionBudget = NO_LIMIT): WorkerGateway {
  return testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
    options: {
      sessionBudget: budget,
      leaseTtlMs: 60_000,
      sleep: async () => {},
    },
  });
}

type Worker = TestWorker & { sessionId: string };

/** A claimed session, counting no cost unless `metered`, its first turn handed out. */
async function running(
  options: { metered?: boolean; budget?: SessionBudget } = {},
) {
  const gateway = gatewayWith(options.budget);
  const worker = await claimedSession(db, gateway, OWNER);
  await db
    .update(sessions)
    .set({ unmetered: options.metered !== true })
    .where(eq(sessions.id, worker.sessionId));
  const turnId = await handOut(gateway, worker);
  return { gateway, worker, turnId };
}

async function handOut(gateway: WorkerGateway, worker: Worker) {
  const next = await gateway.nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  return next.input.turn_id;
}

/** The turn ends with a checkpoint, the session having used `tokens` by then. */
async function endTurn(
  gateway: WorkerGateway,
  worker: Worker,
  turnId: string,
  tokens: number,
  revision: number,
) {
  await db
    .update(sessions)
    .set({ providerTokens: tokens })
    .where(eq(sessions.id, worker.sessionId));
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: {
      revision,
      manifest_ref: `manifests/${worker.sessionId}/${revision}`,
      manifest_sha256: createHash("sha256")
        .update(randomBytes(16))
        .digest("hex"),
    },
  });
}

/** The turn runs past its time and is interrupted with a checkpoint: its continuation is queued. */
async function endRanLong(
  gateway: WorkerGateway,
  worker: Worker,
  turnId: string,
  tokens: number,
) {
  await db
    .update(sessions)
    .set({ providerTokens: tokens })
    .where(eq(sessions.id, worker.sessionId));
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: {
      status: "interrupted",
      reason: "ran_long",
      result: null,
      usage: null,
    },
    checkpoint: {
      revision: 0,
      manifest_ref: `manifests/${worker.sessionId}/0`,
      manifest_sha256: createHash("sha256")
        .update(randomBytes(16))
        .digest("hex"),
    },
  });
}

/** The worker takes the pause pendingControl hands it, and its execution goes. */
async function drained(gateway: WorkerGateway, worker: Worker) {
  const { control } = await gateway.pendingControl(worker.principal, {
    ...worker.scope,
    answers_after: 0,
  });
  if (control?.kind !== "pause") throw new Error("no pause handed over");
  await gateway.release(worker.principal, {
    ...worker.scope,
    reason: "pause",
    pause_control_id: control.control_id,
  });
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
  });
  return control.control_id;
}

/** The worker a resume launches, restored from `revision`. */
async function restored(
  gateway: WorkerGateway,
  sessionId: string,
  revision: number,
): Promise<Worker> {
  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  const worker = workerOf(claimed, launch.executionId);
  await gateway.ready(worker.principal, {
    ...worker.scope,
    restored_revision: revision,
  });
  return { ...worker, sessionId };
}

async function row(sessionId: string) {
  const [found] = await db
    .select({
      admission: sessions.admissionState,
      pauseReason: sessions.pauseReason,
      base: sessions.tokenPauseBase,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!found) throw new Error("no session");
  return found;
}

async function turnStatuses(sessionId: string) {
  const rows = await db
    .select({ sequence: turns.sequence, status: turns.status })
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));
  return rows.map((turn) => [turn.sequence, turn.status]);
}

async function turnReceipt(sessionId: string, turnId: string) {
  const [found] = await db
    .select({ status: receipts.status })
    .from(receipts)
    .where(
      and(
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
        sql`${receipts.targetRef}->>'turn_id' = ${turnId}`,
      ),
    );
  return found?.status;
}

async function resumeReceipts(sessionId: string) {
  const rows = await db
    .select({ id: receipts.id })
    .from(receipts)
    .where(
      and(
        eq(receipts.operation, "resume"),
        sql`${receipts.targetRef}->>'session_id' = ${sessionId}`,
      ),
    );
  return rows.length;
}

async function unassigned(sessionId: string) {
  const rows = await db
    .select({ id: unassignedSessions.sessionId })
    .from(unassignedSessions)
    .where(eq(unassignedSessions.sessionId, sessionId));
  return rows.length;
}

/** Launches holding a slot for the session. */
async function slotsOf(sessionId: string) {
  const held = await db
    .select({ one: sql`1` })
    .from(workerLaunches)
    .where(
      and(
        eq(workerLaunches.sessionId, sessionId),
        isNull(workerLaunches.slotReleasedAt),
      ),
    );
  return held.length;
}

/** A person on the web, in the owner's sessions: their input is a person's. */
async function person(): Promise<Caller> {
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "person",
  });
  const ws = randomUUID();
  await db
    .insert(workspaces)
    .values({ id: ws, slug: `ws-${ws.slice(0, 8)}`, name: "ws" });
  await db
    .insert(memberships)
    .values({ workspaceId: ws, userId, role: "member" });
  return {
    ...callerFor(
      {
        kind: "user",
        id: userId,
        workspace_id: ws,
        role: "member",
        scopes: ["sessions:read", "sessions:write"],
      },
      { kind: "web" },
      randomUUID(),
      undefined,
      randomUUID() as WebSessionId,
    ),
    ownerId: OWNER.ownerId,
  };
}

/** Input from `principal`; the owner's key unless a person is given. */
function send(
  sessionId: string,
  message: string,
  options: { principal?: Caller; budget?: SessionBudget } = {},
) {
  return createPostgresSessionUnitOfWork(db).appendInputAtomic({
    limits: {
      storageLimitBytes: 1e15,
      budget: options.budget ?? NO_LIMIT,
    },
    principal: options.principal ?? OWNER,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    sessionId,
    message,
  });
}

async function resume(sessionId: string, budget: SessionBudget = NO_LIMIT) {
  const { revision } = await db
    .select({ revision: sessions.revision })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .then(([found]) => {
      if (!found) throw new Error("no session");
      return found;
    });
  return createPostgresSessionControl(db).resumeAtomic({
    principal: OWNER,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    now: new Date(),
    sessionId,
    expectedRevision: revision,
    limits: () => ({ storageLimitBytes: 1e15, budget }),
  });
}

/** A session that counts no cost, paused for heavy token use at ten million. */
async function tokenPaused() {
  const { gateway, worker, turnId } = await running();
  await endTurn(gateway, worker, turnId, 10_000_000, 0);
  await drained(gateway, worker);
  return { gateway, worker };
}

describe("a session that counts no cost, at a turn's end", () => {
  test("T9: one token short of ten million it stays active; at ten million the turn succeeds and the session drains to paused for heavy token use, its queued input kept", async () => {
    const short = await running();
    await endTurn(short.gateway, short.worker, short.turnId, 9_999_999, 0);
    expect(await row(short.worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 0,
    });

    const { gateway, worker, turnId } = await running();
    await send(worker.sessionId, "queued behind the turn");
    await endTurn(gateway, worker, turnId, 10_000_000, 0);
    expect(await row(worker.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "heavy_token_use",
      base: 10_000_000,
    });
    expect(await turnReceipt(worker.sessionId, turnId)).toBe("succeeded");
    // Pausing admits nothing new: the queued turn is not handed over.
    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next.input).toBeNull();

    await drained(gateway, worker);
    expect(await row(worker.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "heavy_token_use",
      base: 10_000_000,
    });
    expect(await turnStatuses(worker.sessionId)).toEqual([
      [1, "completed"],
      [2, "queued"],
    ]);
    expect(await unassigned(worker.sessionId)).toBe(0);
  });

  test("T10: a person's input wakes it: resumed, resuming, then active, and the input runs as a turn", async () => {
    const { gateway, worker } = await tokenPaused();

    const sent = await send(worker.sessionId, "go on", {
      principal: await person(),
    });
    expect(sent).toMatchObject({
      outcome: "accepted",
      response: { turn_id: "2", resumed: true },
    });
    expect(await row(worker.sessionId)).toEqual({
      admission: "resuming",
      pauseReason: null,
      base: 10_000_000,
    });

    const next = await restored(gateway, worker.sessionId, 0);
    expect((await row(worker.sessionId)).admission).toBe("active");
    expect(await handOut(gateway, next)).toBe("2");
  });

  test("a person's input whose resume fails to restore still runs, once, after retry_restore", async () => {
    const { gateway, worker } = await tokenPaused();
    await send(worker.sessionId, "go on", { principal: await person() });
    await failResumeOf(db, gateway, worker.sessionId);

    expect(await retryRestoreOf(db, OWNER, worker.sessionId)).toEqual({
      stopped: "recovery_required",
      offered: true,
      outcome: "accepted",
    });

    const next = await restored(gateway, worker.sessionId, 0);
    const turnId = await handOut(gateway, next);
    expect(turnId).toBe("2");
    await endTurn(gateway, next, turnId, 10_000_001, 1);
    expect(await turnStatuses(worker.sessionId)).toEqual([
      [1, "completed"],
      [2, "completed"],
    ]);
    expect(
      (await gateway.nextInput(next.principal, next.scope)).input,
    ).toBeNull();
  });

  test("T11: a bot's or a key's input does not wake it: taken as accepted, no resumed, still paused, its turn queued", async () => {
    const { worker } = await tokenPaused();

    const sent = await send(worker.sessionId, "from a key");
    expect(sent).toMatchObject({
      outcome: "accepted",
      response: { turn_id: "2", receipt_status: "accepted" },
    });
    expect(sent.outcome === "accepted" && sent.response.resumed).toBeFalsy();
    expect(await row(worker.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "heavy_token_use",
      base: 10_000_000,
    });
    expect(await turnStatuses(worker.sessionId)).toEqual([
      [1, "completed"],
      [2, "queued"],
    ]);
    expect(await slotsOf(worker.sessionId)).toBe(0);
  });

  test("T11b: a person's resume carries it on: resuming", async () => {
    const { worker } = await tokenPaused();

    expect((await resume(worker.sessionId)).outcome).toBe("accepted");
    expect((await row(worker.sessionId)).admission).toBe("resuming");
  });

  describe("[Continue] on its line", () => {
    const press = (
      sessionId: string,
      principal: Caller,
      budget: SessionBudget = NO_LIMIT,
    ) =>
      createPostgresSessionControl(db).resumeAtomic({
        principal,
        idempotencyKey: randomUUID(),
        payloadHash: "press",
        now: new Date(),
        sessionId,
        expectedRevision: "heavy_token_use",
        limits: () => ({ storageLimitBytes: 1e15, budget }),
      });
    const LINE = { channelId: "C1", messageTs: "200.1", slackUserId: "U0ADA" };
    /** The thread's lines, and how each stands. */
    const lines = async () => {
      const rows = await db
        .select()
        .from(schema.slackOutbox)
        .where(eq(schema.slackOutbox.kind, "failure_notice"));
      const { cards } = createPostgresSlackOutboxStore(db);
      return Promise.all(
        rows.map(async ({ id, body }) => ({
          tells: body.tells,
          over: body.over,
          standing: (await cards?.standing({ id } as never))?.standing,
        })),
      );
    };

    test("the thread is told as it pauses, once a pause, and a press has it go on once and names who pressed", async () => {
      const { gateway, worker, turnId } = await running();
      const { sessionId } = worker;
      await fixtureSessionThread(db, sessionId);
      await endTurn(gateway, worker, turnId, 10_000_000, 0);
      const told = {
        tells: "workPausedHeavyTokenUse",
        over: undefined,
      } as const;
      expect(await lines()).toEqual([{ ...told, standing: "up" }]);
      await drained(gateway, worker);
      expect(await lines()).toEqual([{ ...told, standing: "up" }]);

      const [sent] = await db
        .update(schema.slackOutbox)
        .set({ status: "sent", slackTs: LINE.messageTs })
        .returning({ channelId: schema.slackOutbox.channelId });
      const pressed = {
        ...LINE,
        sessionId,
        channelId: sent?.channelId ?? "",
      };
      expect(await sayWorkContinued(db, pressed)).toBe(true);
      expect(
        await sayWorkContinued(db, { ...pressed, slackUserId: "U0BOB" }),
      ).toBe(false);
      const ada = await person();
      expect(await press(sessionId, ada)).toMatchObject({
        outcome: "accepted",
      });
      expect((await row(sessionId)).admission).toBe("resuming");
      expect(await press(sessionId, await person())).toEqual({
        outcome: "went_on",
      });
      expect(await resumeReceipts(sessionId)).toBe(1);
      expect(await lines()).toEqual([
        {
          ...told,
          over: "<@U0ADA> pressed Continue.",
          standing: "went_on",
        },
      ]);

      const next = await restored(gateway, sessionId, 0);
      await send(sessionId, "more", { principal: ada });
      const second = await handOut(gateway, next);
      await endTurn(gateway, next, second, 20_000_000, 1);
      expect(await lines()).toHaveLength(2);
    });

    test("while its worker still saves, it goes on without having stopped", async () => {
      const { gateway, worker, turnId } = await running();
      await endTurn(gateway, worker, turnId, 10_000_000, 0);
      expect(await press(worker.sessionId, await person())).toMatchObject({
        outcome: "accepted",
      });
      expect((await row(worker.sessionId)).admission).toBe("active");
    });

    test("past the session's limit it stays paused, and the press says so", async () => {
      const { worker } = await tokenPaused();
      expect(
        await press(worker.sessionId, await person(), {
          costUsd: 1_000,
          tokens: 10_000_000,
        }),
      ).toEqual({ outcome: "budget_exceeded" });
      expect((await row(worker.sessionId)).admission).toBe("paused");
    });

    test("a pause a person asked for is not its to lift", async () => {
      const { worker } = await running();
      await db
        .update(sessions)
        .set({ admissionState: "paused" })
        .where(eq(sessions.id, worker.sessionId));
      expect(await press(worker.sessionId, await person())).toEqual({
        outcome: "went_on",
      });
      expect((await row(worker.sessionId)).admission).toBe("paused");
    });
  });

  test("T12: carried on, it pauses again ten million past where it paused: active at 19999999, paused at 20000000", async () => {
    const { gateway, worker } = await tokenPaused();
    await send(worker.sessionId, "second", { principal: await person() });
    const next = await restored(gateway, worker.sessionId, 0);

    await endTurn(gateway, next, await handOut(gateway, next), 19_999_999, 1);
    expect(await row(worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 10_000_000,
    });

    await send(worker.sessionId, "third");
    await endTurn(gateway, next, await handOut(gateway, next), 20_000_000, 2);
    await drained(gateway, next);
    expect(await row(worker.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "heavy_token_use",
      base: 20_000_000,
    });
  });

  test("T12: a session token limit reached first stops it as ever, BUDGET_EXCEEDED, with no pause", async () => {
    const budget = { costUsd: 1_000, tokens: 5_000_000 };
    const { gateway, worker, turnId } = await running({ budget });
    await send(worker.sessionId, "after the limit");
    await endTurn(gateway, worker, turnId, 5_000_000, 0);

    expect(await row(worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 0,
    });
    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next).toMatchObject({
      input: null,
      draining: true,
      reason: "BUDGET_EXCEEDED",
    });
  });

  test("T12: paused with its spend past the session token limit, a person's input does not wake it", async () => {
    const { worker } = await tokenPaused();

    const sent = await send(worker.sessionId, "go on", {
      principal: await person(),
      budget: { costUsd: 1_000, tokens: 5_000_000 },
    });
    expect(sent).toMatchObject({ outcome: "accepted" });
    expect(sent.outcome === "accepted" && sent.response.resumed).toBeFalsy();
    expect(await row(worker.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "heavy_token_use",
      base: 10_000_000,
    });
  });

  test("T14: a person's input it does not wake for the session token limit says why in its response: held_by session_limit, no resumed", async () => {
    const { worker } = await tokenPaused();

    const sent = await send(worker.sessionId, "go on", {
      principal: await person(),
      budget: { costUsd: 1_000, tokens: 5_000_000 },
    });
    expect(sent.outcome === "accepted" ? sent.response : sent).toEqual({
      turn_id: "2",
      receipt_id: expect.any(String),
      receipt_status: "accepted",
      held_by: "session_limit",
    });
    expect((await row(worker.sessionId)).admission).toBe("paused");
  });

  test("T14: past the session cost limit instead, the same: held_by session_limit", async () => {
    const { worker } = await tokenPaused();
    await db
      .update(sessions)
      .set({ costUsd: 30 })
      .where(eq(sessions.id, worker.sessionId));

    const sent = await send(worker.sessionId, "go on", {
      principal: await person(),
      budget: { costUsd: 25, tokens: null },
    });
    expect(sent.outcome === "accepted" ? sent.response : sent).toEqual({
      turn_id: "2",
      receipt_id: expect.any(String),
      receipt_status: "accepted",
      held_by: "session_limit",
    });
    expect((await row(worker.sessionId)).admission).toBe("paused");
  });

  test("T14: within its limits a person's input wakes it and says only resumed", async () => {
    const { worker } = await tokenPaused();

    const sent = await send(worker.sessionId, "go on", {
      principal: await person(),
    });
    expect(sent.outcome === "accepted" ? sent.response : sent).toEqual({
      turn_id: "2",
      receipt_id: expect.any(String),
      receipt_status: "accepted",
      resumed: true,
    });
  });

  test("T14: a key's input past the limits says nothing of them: no held_by, no resumed", async () => {
    const { worker } = await tokenPaused();

    const sent = await send(worker.sessionId, "from a key", {
      budget: { costUsd: 1_000, tokens: 5_000_000 },
    });
    expect(sent.outcome === "accepted" ? sent.response : sent).toEqual({
      turn_id: "2",
      receipt_id: expect.any(String),
      receipt_status: "accepted",
    });
    expect((await row(worker.sessionId)).admission).toBe("paused");
  });

  test("T14: while the pause still drains, a person's input past the limits only waits: no held_by, no resumed", async () => {
    const { gateway, worker, turnId } = await running();
    await endTurn(gateway, worker, turnId, 10_000_000, 0);
    expect((await row(worker.sessionId)).admission).toBe("pausing");

    const sent = await send(worker.sessionId, "go on", {
      principal: await person(),
      budget: { costUsd: 1_000, tokens: 5_000_000 },
    });
    expect(sent.outcome === "accepted" ? sent.response : sent).toEqual({
      turn_id: "2",
      receipt_id: expect.any(String),
      receipt_status: "accepted",
    });
    expect((await row(worker.sessionId)).admission).toBe("pausing");
  });

  test("T12: paused with its spend past the session token limit, a resume is refused BUDGET_EXCEEDED and it stays paused; within the limit the same resume goes on", async () => {
    const { worker } = await tokenPaused();

    expect(
      await resume(worker.sessionId, { costUsd: 1_000, tokens: 5_000_000 }),
    ).toEqual({ outcome: "budget_exceeded" });
    expect((await row(worker.sessionId)).admission).toBe("paused");
    expect(await resumeReceipts(worker.sessionId)).toBe(0);
    expect(await unassigned(worker.sessionId)).toBe(0);

    expect(
      (await resume(worker.sessionId, { costUsd: 1_000, tokens: 20_000_000 }))
        .outcome,
    ).toBe("accepted");
    expect((await row(worker.sessionId)).admission).toBe("resuming");
  });

  test("a turn that ends with no checkpoint over it is passed over, and the next turn's end pauses it", async () => {
    const { gateway, worker, turnId } = await running();
    await db
      .update(sessions)
      .set({ providerTokens: 10_000_000 })
      .where(eq(sessions.id, worker.sessionId));
    await gateway.finalize(worker.principal, {
      ...worker.scope,
      turn_id: turnId,
      finalize_key: `${worker.scope.attempt_id}:${turnId}`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    expect((await row(worker.sessionId)).admission).toBe("active");

    await send(worker.sessionId, "next");
    await endTurn(
      gateway,
      worker,
      await handOut(gateway, worker),
      10_000_001,
      0,
    );
    expect(await row(worker.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "heavy_token_use",
      base: 10_000_001,
    });
  });

  test("the limit comes first where it meets ten million: a token limit of ten million, the turn ends at ten million: no pause, BUDGET_EXCEEDED", async () => {
    const budget = { costUsd: 1_000, tokens: 10_000_000 };
    const { gateway, worker, turnId } = await running({ budget });
    await send(worker.sessionId, "after the limit");
    await endTurn(gateway, worker, turnId, 10_000_000, 0);

    expect(await row(worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 0,
    });
    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next).toMatchObject({ input: null, reason: "BUDGET_EXCEEDED" });
  });

  test("the limit comes first when the turn overshoots both: a token limit of five million, the turn ends at twelve million: no pause", async () => {
    const budget = { costUsd: 1_000, tokens: 5_000_000 };
    const { gateway, worker, turnId } = await running({ budget });
    await endTurn(gateway, worker, turnId, 12_000_000, 0);

    expect(await row(worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 0,
    });
  });

  test("usage that lands after the turn's end pauses it at the next poll, which hands nothing over", async () => {
    const { gateway, worker, turnId } = await running();
    await send(worker.sessionId, "queued");
    await endTurn(gateway, worker, turnId, 9_999_999, 0);
    expect((await row(worker.sessionId)).admission).toBe("active");

    await db
      .update(sessions)
      .set({ providerTokens: 10_000_000 })
      .where(eq(sessions.id, worker.sessionId));
    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next.input).toBeNull();
    expect(await row(worker.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "heavy_token_use",
      base: 10_000_000,
    });
  });

  test("a person's pause that is draining is not taken over by a token pause at the turn's end", async () => {
    const { gateway, worker, turnId } = await running();
    await db
      .update(sessions)
      .set({ admissionState: "pausing", pauseReason: null })
      .where(eq(sessions.id, worker.sessionId));
    await endTurn(gateway, worker, turnId, 10_000_000, 0);

    expect(await row(worker.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: null,
      base: 0,
    });
  });

  test("a ran_long turn that ends at ten million stops before its continuation runs: pausing for heavy token use, the continuation queued, the turn succeeded", async () => {
    const { gateway, worker, turnId } = await running();
    await endRanLong(gateway, worker, turnId, 10_000_000);

    expect(await row(worker.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "heavy_token_use",
      base: 10_000_000,
    });
    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next.input).toBeNull();

    await drained(gateway, worker);
    expect((await row(worker.sessionId)).admission).toBe("paused");
    expect(await turnStatuses(worker.sessionId)).toEqual([
      [1, "interrupted"],
      [2, "queued"],
    ]);
    expect(await turnReceipt(worker.sessionId, turnId)).toBe("succeeded");
  });

  test("a ran_long turn that ends one token short of ten million carries on: its continuation is handed over", async () => {
    const { gateway, worker, turnId } = await running();
    await endRanLong(gateway, worker, turnId, 9_999_999);

    expect((await row(worker.sessionId)).admission).toBe("active");
    expect(await handOut(gateway, worker)).toBe("2");
  });
});

describe("a session that counts its cost", () => {
  test("T13: at ten million tokens it stays active, held to the 25 USD cost limit", async () => {
    const { gateway, worker, turnId } = await running({ metered: true });
    await endTurn(gateway, worker, turnId, 10_000_000, 0);

    expect(await row(worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 0,
    });
    const usage = await createUsageService({
      authorization: createAuthorizationPolicy(),
      reader: createPostgresUsageReader(db),
      limits: async () => ({
        executionSeats: { seats: 0, basis: "configured" },
        storageLimitBytes: Number.MAX_SAFE_INTEGER,
        maxTurnSeconds: 60,
        sessionCostLimitUsd: 25,
        sessionTokenLimit: null,
        providerMaxRetries: 0,
      }),
    }).getSessionUsage(OWNER, worker.sessionId);
    expect(usage.cost_limit_usd).toBe("25");
  });
});

/** A routine allowing `maxTokens` a run, with a run in `sessionId` from `startTokens`. */
async function routineRunIn(
  sessionId: string,
  maxTokens: number | null,
  startTokens: number,
  state: "open" | "ended" = "open",
) {
  const database = db as unknown as Database;
  const routine = await createPostgresRoutineStore(database).create(
    routineInput(await routineWorld(database), { runTokenMax: maxTokens }),
  );
  await client.query(
    `INSERT INTO routine_runs
       (id, routine_id, scheduled_at, state, session_id, session_tokens_at_start, ended_at)
     VALUES ($1, $2, now(), $3, $4, $5, $6)`,
    [
      randomUUID(),
      routine.id,
      state,
      sessionId,
      startTokens,
      state === "open" ? null : new Date().toISOString(),
    ],
  );
}

describe("a session holding a routine run, which counts its cost", () => {
  test("a run one token short of its routine's maximum goes on; at the maximum the turn succeeds and the session drains to paused for heavy token use, the run's next turn queued", async () => {
    const { gateway, worker, turnId } = await running({ metered: true });
    await routineRunIn(worker.sessionId, 1_000, 500);
    await send(worker.sessionId, "the run's second turn");

    await endTurn(gateway, worker, turnId, 1_499, 0);
    expect(await row(worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 0,
    });

    const second = await handOut(gateway, worker);
    expect(second).toBe("2");
    await send(worker.sessionId, "the run's third turn");
    await endTurn(gateway, worker, second, 1_500, 1);
    expect(await row(worker.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "heavy_token_use",
      base: 1_500,
    });
    expect(await turnReceipt(worker.sessionId, second)).toBe("succeeded");
    expect(
      (await gateway.nextInput(worker.principal, worker.scope)).input,
    ).toBeNull();

    await drained(gateway, worker);
    expect(await row(worker.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "heavy_token_use",
      base: 1_500,
    });
    expect(await turnStatuses(worker.sessionId)).toEqual([
      [1, "completed"],
      [2, "completed"],
      [3, "queued"],
    ]);
  });

  test("a person's line carries the run on with another maximum from the pause: active at 999 past it, paused again at 1000", async () => {
    const { gateway, worker, turnId } = await running({ metered: true });
    await routineRunIn(worker.sessionId, 1_000, 500);
    await endTurn(gateway, worker, turnId, 1_500, 0);
    await drained(gateway, worker);

    const sent = await send(worker.sessionId, "go on", {
      principal: await person(),
    });
    expect(sent).toMatchObject({
      outcome: "accepted",
      response: { turn_id: "2", resumed: true },
    });
    const next = await restored(gateway, worker.sessionId, 0);
    await send(worker.sessionId, "and on");
    await endTurn(gateway, next, await handOut(gateway, next), 2_499, 1);
    expect(await row(worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 1_500,
    });
    await endTurn(gateway, next, await handOut(gateway, next), 2_500, 2);
    expect(await row(worker.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "heavy_token_use",
      base: 2_500,
    });
  });

  test("a routine with no maximum never pauses its run's session: active at fifty million tokens", async () => {
    const { gateway, worker, turnId } = await running({ metered: true });
    await routineRunIn(worker.sessionId, null, 0);
    await endTurn(gateway, worker, turnId, 50_000_000, 0);
    expect(await row(worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 0,
    });
  });

  test("a run that already ended does not pause the session past its routine's maximum", async () => {
    const { gateway, worker, turnId } = await running({ metered: true });
    await routineRunIn(worker.sessionId, 1_000, 0, "ended");
    await endTurn(gateway, worker, turnId, 5_000, 0);
    expect(await row(worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 0,
    });
  });

  test("the session token limit comes first where the run passes its maximum: a limit of 5000, the turn ends at 5000: no pause, BUDGET_EXCEEDED", async () => {
    const budget = { costUsd: 1_000, tokens: 5_000 };
    const { gateway, worker, turnId } = await running({
      metered: true,
      budget,
    });
    await routineRunIn(worker.sessionId, 1_000, 0);
    await send(worker.sessionId, "after the limit");
    await endTurn(gateway, worker, turnId, 5_000, 0);

    expect(await row(worker.sessionId)).toEqual({
      admission: "active",
      pauseReason: null,
      base: 0,
    });
    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next).toMatchObject({ input: null, reason: "BUDGET_EXCEEDED" });
  });

  test("a person's pause that is draining is not taken over at the next poll by a run past its maximum", async () => {
    const { gateway, worker, turnId } = await running({ metered: true });
    await routineRunIn(worker.sessionId, 1_000, 0);
    await send(worker.sessionId, "queued");
    await endTurn(gateway, worker, turnId, 999, 0);
    await db
      .update(sessions)
      .set({
        admissionState: "pausing",
        pauseReason: null,
        providerTokens: 1_000,
      })
      .where(eq(sessions.id, worker.sessionId));

    const next = await gateway.nextInput(worker.principal, worker.scope);
    expect(next.input).toBeNull();
    expect(await row(worker.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: null,
      base: 0,
    });
  });
});
