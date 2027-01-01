import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONFIRMED_ANSWER_REQUEST_TOOL,
  CONFIRMED_HAND_OFF_REQUEST_TOOL,
  type RegisterPendingRequest,
  type WebSessionId,
} from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createPendingRequestService,
  type SessionCatalog,
} from "@werft-ai/platform";
import { approvalInputHash } from "@werft-ai/runtime-core";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import {
  createPostgresPendingRequests,
  createPostgresSessionControl,
  createPostgresSessionReader,
  createPostgresSessionStops,
  createPostgresSessionUnitOfWork,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
  expireParkedGroups,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  attempts,
  checkpoints,
  events,
  memberships,
  pendingRequests,
  permissionGrants,
  queueMessages,
  sessionShares,
  sessions,
  turnContinuations,
  turns,
  users,
  workerLaunches,
  workspaces,
} from "./schema.ts";
import { lineEntries } from "./sessions/line-facts.ts";
import { actionable, heldAfterExpiry } from "./sessions/pending-status.ts";
import { parkDueRequests } from "./sessions/timed-park.ts";
import { SLACK_WAKE_CHANNEL } from "./slack-wake.ts";
import { rowsOf } from "./statement-rows.ts";
import { redrawParkedCards } from "./surface/parked-card-redraws.ts";
import { createPostgresSlackSourceMarkStore } from "./surface/slack-source-marks.ts";
import { standingReadsOf } from "./surface/standing-rows.ts";
import { failResumeOf, retryRestoreOf } from "./testing/failed-resume.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "./testing/gateway.ts";
import { launchSession } from "./testing/launches.ts";
import { type KeyOwner, newKeyOwner } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession } from "./testing/sessions.ts";
import { testSessionCatalog } from "./testing/spec-pins.ts";

/**
 * Input sent to a session the platform parked to wait for a person's
 * answer: taken and kept queued, and run after the turn that carries the
 * answer on.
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
  },
});
const PASS = { limit: 100, dryRun: false, enabled: true };

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let owner: KeyOwner;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  owner = await newKeyOwner(db);
});

afterEach(async () => {
  await client.close();
});

function gateway(remoteBaseCommit?: string) {
  return testWorkerGateway(db, CATALOG, {
    pending: createPostgresWorkerPendingStore(db),
    ...(remoteBaseCommit && {
      checkpoints: {
        verify: async () => ({
          status: "verified",
          remoteBaseCommit,
          remoteBaseAttached: ["docs"],
        }),
      },
    }),
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
      sleep: async () => {},
      pendingTtlMs: 1_800_000,
      timedPark: async () => ({
        parkAfterMs: 300_000,
        parkedTtlMs: 604_800_000,
      }),
    },
  });
}

/** A running turn that asked a person, its request due to park. */
async function asking(call?: AskedCall) {
  return ask(await claimedSession(db, gateway(), owner), 0, call);
}

/** What the request is about; an ordinary card's without `classifier`. */
type AskedCall = {
  classifier?: { verdict: "blocked"; reason: string };
  command?: string;
  /** What the verifier reads from a light checkpoint's manifest. */
  remoteBaseCommit?: string;
  /** What the turn asks instead of a permission. */
  question?: Extract<RegisterPendingRequest["request"], { kind: "question" }>;
  tool?: string;
};

/** The worker's next turn asks a person, its request due to park. */
async function ask(
  worker: TestWorker & { sessionId: string },
  revision = 0,
  call: AskedCall = {},
) {
  const next = await gateway().nextInput(worker.principal, worker.scope);
  if (!next.input) throw new Error("no input delivered");
  const scope = { ...worker.scope, turn_id: next.input.turn_id };
  const requestId = await register({ ...worker, scope }, revision, call);
  return { ...worker, scope, requestId };
}

/** One request of the turn the worker runs. */
async function register(
  worker: Pick<TestWorker, "principal"> & {
    sessionId: string;
    scope: TestWorker["scope"] & { turn_id: string };
  },
  revision: number,
  {
    command = "ls",
    remoteBaseCommit,
    question,
    tool = "Bash",
    ...refused
  }: AskedCall = {},
) {
  const { scope } = worker;
  const requestId = `req_${crypto.randomUUID()}`;
  const body: RegisterPendingRequest = {
    ...scope,
    request_id: requestId,
    input_hash: approvalInputHash(tool, { command }),
    request: question ?? {
      kind: "permission",
      tool,
      input: { command },
      ...refused,
    },
    announce: { tool_use_id: `toolu_${requestId}`, tool },
    checkpoint: {
      revision,
      manifest_ref: `sessions/${worker.sessionId}/checkpoints/${String(revision).padStart(10, "0")}/${scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
      manifest_sha256: "c".repeat(64),
      answers_through: 0,
    },
    timed_park: true,
  };
  await gateway(remoteBaseCommit).registerPending(worker.principal, body);
  await db
    .update(pendingRequests)
    .set({ parkAt: new Date(Date.now() - 1_000) })
    .where(eq(pendingRequests.requestId, requestId));
  return requestId;
}

/** The park opened and still draining: the worker has not cut its turn. */
async function parking(call?: AskedCall) {
  const turn = await asking(call);
  await parkDueRequests(db, PASS);
  return turn;
}

/** What the worker reports of a turn it cut for its park. */
const parkedTerminal = (turn: Awaited<ReturnType<typeof asking>>) => ({
  ...turn.scope,
  finalize_key: `${turn.scope.attempt_id}:${turn.scope.turn_id}`,
  final_source_sequence: 0,
  terminal: {
    status: "interrupted" as const,
    reason: "input_wait_parked",
    result: null,
    usage: null,
  },
  checkpoint: {
    revision: 0,
    manifest_ref: `sessions/${turn.sessionId}/checkpoints/0000000000/${turn.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
    manifest_sha256: "d".repeat(64),
  },
});

/** The park settled: the worker gone, the session paused for the answer. */
async function parked(call?: AskedCall) {
  const turn = await parking(call);
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: turn.executionId,
    now: new Date(),
  });
  return turn;
}

function send(sessionId: string, message: string) {
  return createPostgresSessionUnitOfWork(db).appendInputAtomic({
    limits: { storageLimitBytes: 1e15 },
    principal: owner,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    sessionId,
    message,
  });
}

function allow(sessionId: string, requestId: string) {
  return createPendingRequestService({
    authorization: databasePolicy(db),
    store: createPostgresPendingRequests(db),
  }).answer(owner.admin, sessionId, {
    idempotencyKey: crypto.randomUUID(),
    body: { request_id: requestId, kind: "permission", decision: "allow" },
  });
}

const EXPIRY_PASS = { limit: 100, dryRun: false };

async function lapse(requestId: string) {
  await db
    .update(pendingRequests)
    .set({ expiresAt: new Date(Date.now() - 1_000) })
    .where(eq(pendingRequests.requestId, requestId));
}

/** A person on the web, in the owner's sessions: their input is a person's. */
async function person(): Promise<Caller> {
  const userId = crypto.randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "person",
  });
  const ws = crypto.randomUUID();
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
      crypto.randomUUID(),
      undefined,
      crypto.randomUUID() as WebSessionId,
    ),
    ownerId: owner.ownerId,
  };
}

function sendAs(principal: Caller, sessionId: string, message: string) {
  return createPostgresSessionUnitOfWork(db).appendInputAtomic({
    limits: { storageLimitBytes: 1e15 },
    principal,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    sessionId,
    message,
  });
}

/** A permission answer's outcome: accepted, or the error code it got. */
function answerCode(
  sessionId: string,
  requestId: string,
  decision: "allow" | "deny",
) {
  return createPendingRequestService({
    authorization: databasePolicy(db),
    store: createPostgresPendingRequests(db),
  })
    .answer(owner.admin, sessionId, {
      idempotencyKey: crypto.randomUUID(),
      body:
        decision === "allow"
          ? { request_id: requestId, kind: "permission", decision }
          : {
              request_id: requestId,
              kind: "permission",
              decision,
              reason: "not this one",
            },
    })
    .then(
      () => "accepted",
      (error: { code?: string }) => error.code ?? "thrown",
    );
}

/** The continuation turns that carried the parked turn on, by message. */
async function carriedOn(turnRowId: number) {
  const rows = await db
    .select({ message: turns.message })
    .from(turnContinuations)
    .innerJoin(turns, eq(turns.id, turnContinuations.turnId))
    .where(eq(turnContinuations.parkedTurnId, turnRowId));
  return rows.map((row) => row.message);
}

async function parkedTurnOf(requestId: string) {
  const [found] = await db
    .select({ turnId: pendingRequests.turnId })
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, requestId));
  if (!found) throw new Error("no request");
  return found.turnId;
}

/** Execution slots the session's launches hold. */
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

async function admission(sessionId: string) {
  const [found] = await db
    .select({
      admission: sessions.admissionState,
      pauseReason: sessions.pauseReason,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return found;
}

/** The session's turns in the order they run, the carrying turn marked. */
async function line(sessionId: string) {
  const rows = await db
    .select({
      sequence: turns.sequence,
      status: turns.status,
      message: turns.message,
      carries: turnContinuations.parkedTurnId,
    })
    .from(turns)
    .leftJoin(turnContinuations, eq(turnContinuations.turnId, turns.id))
    .where(eq(turns.sessionId, sessionId))
    .orderBy(asc(turns.sequence));
  return rows.map((row) => [
    row.sequence,
    row.status,
    row.carries === null ? row.message : "carries the answer",
  ]);
}

/** The turn of each queue row of the session, oldest first: a worker's order. */
async function queueRows(sessionId: string) {
  const rows = await db
    .select({ sequence: turns.sequence })
    .from(queueMessages)
    .innerJoin(turns, eq(turns.id, queueMessages.turnId))
    .where(eq(queueMessages.sessionId, sessionId))
    .orderBy(asc(queueMessages.id));
  return rows.map((row) => row.sequence);
}

async function resume(sessionId: string) {
  const [paused] = await db
    .select({ revision: sessions.revision })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!paused) throw new Error("no session");
  return createPostgresSessionControl(db).resumeAtomic({
    principal: owner,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    now: new Date(),
    sessionId,
    expectedRevision: paused.revision,
  });
}

/** The worker a resume launches, restored. */
async function resumedWorker(sessionId: string) {
  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway().bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  const worker = workerOf(claimed, launch.executionId);
  if (claimed.restore !== null) {
    await gateway().ready(worker.principal, {
      ...worker.scope,
      restored_revision: claimed.restore.revision,
    });
  }
  return { ...worker, sessionId };
}

/** The worker a resume launches, restored, and what it is handed in turn. */
async function resumed(sessionId: string) {
  const worker = await resumedWorker(sessionId);
  const runNext = async () => {
    const next = await gateway().nextInput(worker.principal, worker.scope);
    if (!next.input) return null;
    await gateway().finalize(worker.principal, {
      ...worker.scope,
      turn_id: next.input.turn_id,
      finalize_key: `${worker.scope.attempt_id}:${next.input.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    return next.input.turn_id;
  };
  return { attemptId: worker.scope.attempt_id, runNext };
}

describe("input sent to a session a park holds for a person's answer", () => {
  test("its promoted checkpoint keeps the remote base the restore needs", async () => {
    const remoteBaseCommit = "b".repeat(40);
    const turn = await parked({ remoteBaseCommit });

    const [row] = await db
      .select({
        remoteBaseCommit: checkpoints.remoteBaseCommit,
        remoteBaseAttached: checkpoints.remoteBaseAttached,
      })
      .from(checkpoints)
      .where(eq(checkpoints.sessionId, turn.sessionId));
    expect(row).toEqual({ remoteBaseCommit, remoteBaseAttached: ["docs"] });
  });

  test("is taken, not refused SESSION_PAUSED: its turn waits queued, past the place left for the turn that carries the answer, and the session stays paused", async () => {
    const turn = await parked();

    const first = await send(turn.sessionId, "and one more thing");
    const second = await send(turn.sessionId, "and another");

    expect(first).toMatchObject({
      outcome: "accepted",
      response: { turn_id: "3", receipt_status: "accepted" },
    });
    expect(second).toMatchObject({
      outcome: "accepted",
      response: { turn_id: "4" },
    });
    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [3, "queued", "and one more thing"],
      [4, "queued", "and another"],
    ]);
    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
  });

  test("the answer's turn runs first and the held input after it, each once, on the worker the answer resumes", async () => {
    const turn = await parked();
    await send(turn.sessionId, "and one more thing");
    await send(turn.sessionId, "and another");

    await allow(turn.sessionId, turn.requestId);

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "carries the answer"],
      [3, "queued", "and one more thing"],
      [4, "queued", "and another"],
    ]);
    // One queue row a turn, in sequence order: none written twice or left out.
    expect(await queueRows(turn.sessionId)).toEqual([2, 3, 4]);
    expect((await admission(turn.sessionId))?.admission).toBe("resuming");
    const worker = await resumed(turn.sessionId);
    expect([
      await worker.runNext(),
      await worker.runNext(),
      await worker.runNext(),
      await worker.runNext(),
    ]).toEqual(["2", "3", "4", null]);
  });

  test("the resumed session stands in line from when the held input came, not from when the answer did", async () => {
    const turn = await parked();
    await send(turn.sessionId, "and one more thing");
    await send(turn.sessionId, "and another");
    const came = new Date(Date.now() - 600_000);
    await db
      .update(turns)
      .set({ queueSince: came })
      .where(and(eq(turns.sessionId, turn.sessionId), eq(turns.sequence, 3)));

    await allow(turn.sessionId, turn.requestId);

    const entries = rowsOf<{ line_since: Date | string }>(
      await db.execute(lineEntries(sql`${sessions.id} = ${turn.sessionId}`)),
    );
    expect(entries.map((entry) => new Date(entry.line_since))).toEqual([came]);
  });

  test("a park nobody answered keeps the held input waiting; a person's input wakes it, the denial first, then each input in order", async () => {
    const turn = await parked();
    await send(turn.sessionId, "and one more thing");
    await lapse(turn.requestId);

    await expireParkedGroups(db, EXPIRY_PASS);

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [3, "queued", "and one more thing"],
    ]);
    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });

    await sendAs(await person(), turn.sessionId, "still there?");

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "carries the answer"],
      [3, "queued", "and one more thing"],
      [4, "queued", "still there?"],
    ]);
    expect(await queueRows(turn.sessionId)).toEqual([2, 3, 4]);
    const worker = await resumed(turn.sessionId);
    expect([
      await worker.runNext(),
      await worker.runNext(),
      await worker.runNext(),
    ]).toEqual(["2", "3", "4"]);
  });

  test("input queued before the park still runs before the turn that carries the answer, and input the park held after it", async () => {
    const turn = await asking();
    await send(turn.sessionId, "said while the turn ran");
    await parkDueRequests(db, PASS);
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: turn.executionId,
      now: new Date(),
    });
    await send(turn.sessionId, "said while it was parked");

    await allow(turn.sessionId, turn.requestId);

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "said while the turn ran"],
      [3, "queued", "carries the answer"],
      [4, "queued", "said while it was parked"],
    ]);
    expect(await queueRows(turn.sessionId)).toEqual([2, 3, 4]);
  });

  test("a park still draining takes it too, and leaves one place for the turn it will park", async () => {
    const turn = await parking();
    expect(await admission(turn.sessionId)).toEqual({
      admission: "pausing",
      pauseReason: "awaiting_input",
    });

    expect(await send(turn.sessionId, "and one more thing")).toMatchObject({
      outcome: "accepted",
      response: { turn_id: "3" },
    });
  });

  test("a pause a person asked for, one they took over from the park, and an emergency stop still refuse it", async () => {
    for (const pauseReason of [null, "emergency_stopped"] as const) {
      const turn = await parked();
      await db
        .update(sessions)
        .set({ pauseReason })
        .where(eq(sessions.id, turn.sessionId));

      expect(await send(turn.sessionId, "and one more thing")).toEqual({
        outcome: "rejected",
        admissionState: "paused",
      });
      expect(await line(turn.sessionId)).toEqual([
        [1, "interrupted", "first input"],
      ]);
    }
  });
});

describe("requests a person's pause holds", () => {
  const WHICH = {
    kind: "question",
    questions: [
      {
        question_id: "q0",
        prompt: "Which environment?",
        options: [
          { option_id: "q0o0", label: "staging" },
          { option_id: "q0o1", label: "production" },
        ],
        multi_select: false,
        allow_free_text: false,
      },
    ],
  } satisfies AskedCall["question"];
  const service = () =>
    createPendingRequestService({
      authorization: databasePolicy(db),
      store: createPostgresPendingRequests(db),
    });
  const KINDS = [
    {
      name: "an approval",
      call: {},
      body: { kind: "permission", decision: "allow" },
      carried: "Bash call: allowed.",
    },
    {
      name: "a question",
      call: { question: WHICH },
      body: {
        kind: "question",
        answers: [{ question_id: "q0", selected_option_ids: ["q0o1"] }],
      },
      carried: "production",
    },
  ] as const;
  const answer = (
    of: { sessionId: string; requestId: string },
    { body }: (typeof KINDS)[number],
  ) =>
    service()
      .answer(owner.admin, of.sessionId, {
        idempotencyKey: crypto.randomUUID(),
        body: { request_id: of.requestId, ...structuredClone(body) } as never,
      })
      .then(
        () => "accepted",
        (error: { code?: string }) => error.code ?? "thrown",
      );
  async function pause(sessionId: string) {
    const [at] = await db
      .select({ revision: sessions.revision })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    const taken = await createPostgresSessionControl(db).pauseAtomic({
      principal: owner,
      sessionId,
      idempotencyKey: crypto.randomUUID(),
      payloadHash: crypto.randomUUID(),
      expectedRevision: at?.revision ?? -1,
      reason: "stop here",
      now: new Date(),
    });
    if (taken.outcome !== "accepted") throw new Error(taken.outcome);
    return taken.response.receipt_id;
  }
  const granted = (sessionId: string) =>
    db
      .select({ requestId: permissionGrants.requestId })
      .from(permissionGrants)
      .where(eq(permissionGrants.sessionId, sessionId));
  const listed = async (of: { sessionId: string }) =>
    (
      await createPostgresPendingRequests(db).listOpen(
        owner.ownerId,
        of.sessionId,
      )
    )?.map(({ request_id, answerable }) => [request_id, answerable !== false]);

  const offered = async (sessionId: string) =>
    (await createPostgresSessionReader(db).getSession(owner.ownerId, sessionId))
      ?.available_actions;

  test.each(KINDS)(
    "$name answered after the pause is refused and runs nothing; the resume asks it again and the answer then goes on",
    async (kind) => {
      const turn = await parked(kind.call);
      const parkedTurn = await parkedTurnOf(turn.requestId);
      expect(await listed(turn)).toEqual([[turn.requestId, true]]);
      await pause(turn.sessionId);

      expect(await listed(turn)).toEqual([[turn.requestId, false]]);
      expect(await offered(turn.sessionId)).toContain("resume");
      expect(await answer(turn, kind)).toBe("SESSION_PAUSED");
      expect(await carriedOn(parkedTurn)).toEqual([]);
      expect(await granted(turn.sessionId)).toEqual([]);

      expect((await resume(turn.sessionId)).outcome).toBe("accepted");
      expect(await admission(turn.sessionId)).toEqual({
        admission: "paused",
        pauseReason: "awaiting_input",
      });
      expect(await offered(turn.sessionId)).not.toContain("resume");
      expect((await resume(turn.sessionId)).outcome).toBe(
        "pending_requests_open",
      );
      expect(await listed(turn)).toEqual([[turn.requestId, true]]);
      expect(await carriedOn(parkedTurn)).toEqual([]);

      expect(await answer(turn, kind)).toBe("accepted");
      expect((await admission(turn.sessionId))?.admission).toBe("resuming");
      expect(await carriedOn(parkedTurn)).toEqual([
        expect.stringContaining(kind.carried),
      ]);
    },
  );

  test("its card, the thread's and a person's own, is held while the pause stands and up again after the resume", async () => {
    const turn = await parked();
    const marks = async () => {
      const cards = await db
        .select({ id: schema.slackOutbox.id })
        .from(schema.slackOutbox)
        .where(eq(schema.slackOutbox.sessionId, turn.sessionId));
      const read = standingReadsOf(db);
      return Promise.all(
        cards.map(async ({ id }) => {
          const { standing, forNow } = await read.standing({ id } as never);
          return [standing, forNow === true];
        }),
      );
    };
    for (const prefix of ["prompt", "owner_prompt", "dm:owner_prompt"]) {
      await postedCard(turn.sessionId, turn.requestId, null, {
        dedupeKey: `${prefix}:${crypto.randomUUID()}:${turn.requestId}`,
        ...(prefix === "prompt" ? {} : { kind: "notice", slackUserId: "U0ME" }),
      });
    }
    const up = Array(3).fill(["up", false]);
    expect(await marks()).toEqual(up);
    await pause(turn.sessionId);
    expect(await marks()).toEqual(Array(3).fill(["held", true]));
    await resume(turn.sessionId);
    expect(await marks()).toEqual(up);
  });

  test.each(KINDS)(
    "$name answered before the pause is kept, and the resume goes on with it",
    async (kind) => {
      const turn = await parking(kind.call);
      const parkedTurn = await parkedTurnOf(turn.requestId);
      expect(await answer(turn, kind)).toBe("accepted");
      const control = await pause(turn.sessionId);
      await gateway().finalize(turn.principal, parkedTerminal(turn));
      await gateway().release(turn.principal, {
        ...turn.scope,
        turn_id: null,
        reason: "pause",
        pause_control_id: control,
      });
      await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
        executionId: turn.executionId,
        now: new Date(),
      });
      expect((await admission(turn.sessionId))?.admission).toBe("paused");
      expect(await carriedOn(parkedTurn)).toEqual([]);

      expect((await resume(turn.sessionId)).outcome).toBe("accepted");

      expect((await admission(turn.sessionId))?.admission).toBe("resuming");
      expect(await carriedOn(parkedTurn)).toEqual([
        expect.stringContaining(kind.carried),
      ]);
    },
  );

  // The worker cut the turn for the pause; its release has not come yet.
  test.each([
    ["answer", "save", "resume"],
    ["save", "answer", "resume"],
    ["answer", "resume", "save"],
    ["resume", "answer", "save"],
    ["save", "resume", "answer"],
  ] as const)(
    "a resume that takes the pause back once its turn is cut goes on with the answer, in the order %s, %s, %s",
    async (first, second, third) => {
      const turn = await asking();
      const cutTurn = await parkedTurnOf(turn.requestId);
      await pause(turn.sessionId);
      const steps = {
        answer: async () =>
          expect(await answer(turn, KINDS[0])).toBe("accepted"),
        save: () => gateway().finalize(turn.principal, parkedTerminal(turn)),
        resume: async () =>
          expect((await resume(turn.sessionId)).outcome).toBe("accepted"),
      };
      for (const step of [first, second, third] as const) await steps[step]();

      expect((await admission(turn.sessionId))?.admission).toBe("active");
      expect(await carriedOn(cutTurn)).toEqual([
        expect.stringContaining(KINDS[0].carried),
      ]);
      expect(await granted(turn.sessionId)).toEqual([
        { requestId: turn.requestId },
      ]);
      // This worker was claimed before the allow: the next one takes it.
      expect(
        await gateway().nextInput(turn.principal, turn.scope),
      ).toMatchObject({ input: null, draining: true });
    },
  );
});

describe("a drain park, whose session stays active", () => {
  test("keeps its order: input sent meanwhile takes the next place and runs before the turn that carries the answer", async () => {
    const turn = await asking();
    await gateway().finalize(turn.principal, {
      ...turn.scope,
      finalize_key: `${turn.scope.attempt_id}:${turn.scope.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "interrupted",
        reason: "input_wait_parked",
        result: null,
        usage: null,
      },
      checkpoint: {
        revision: 0,
        manifest_ref: `sessions/${turn.sessionId}/checkpoints/0000000000/${turn.scope.attempt_id}/${crypto.randomUUID().replaceAll("-", "")}/manifest.json`,
        manifest_sha256: "d".repeat(64),
      },
    });
    expect((await admission(turn.sessionId))?.admission).toBe("active");

    await send(turn.sessionId, "said after the drain park");
    await allow(turn.sessionId, turn.requestId);

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "said after the drain park"],
      [3, "queued", "carries the answer"],
    ]);
  });
});

describe("an answered park whose session rests on a message that was deleted", () => {
  const deleteSource = async (sessionId: string) => {
    const place = { team_id: "T0GONE", channel_id: "C0GONE", ts: "1.1" };
    await db
      .update(turns)
      .set({ sources: { direct: [place], inherited: [] } })
      .where(eq(turns.sessionId, sessionId));
    // A delete mark is matched in the session's workspace.
    const workspaceId = crypto.randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: workspaceId, name: "ws" });
    await db
      .update(sessions)
      .set({ workspaceId })
      .where(eq(sessions.id, sessionId));
    await createPostgresSlackSourceMarkStore(db).markDeleted({
      workspaceId,
      teamId: place.team_id,
      channelId: place.channel_id,
      ts: place.ts,
      at: new Date(),
    });
  };

  test("answered while it drained: once the worker is gone no turn carries it on", async () => {
    const turn = await parking();
    await allow(turn.sessionId, turn.requestId);
    await deleteSource(turn.sessionId);
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: turn.executionId,
      now: new Date(),
    });
    await expireParkedGroups(db, EXPIRY_PASS);
    expect(await line(turn.sessionId)).toHaveLength(1);
  });

  test("answered once parked: the turn that was to carry it on is cancelled, and no other is queued", async () => {
    const turn = await parked();
    await allow(turn.sessionId, turn.requestId);
    expect((await line(turn.sessionId)).at(-1)?.[1]).toBe("queued");
    await deleteSource(turn.sessionId);
    await expireParkedGroups(db, EXPIRY_PASS);
    expect((await line(turn.sessionId)).map(([, status]) => status)).toEqual([
      "interrupted",
      "cancelled",
    ]);
  });
});

/** A request's posted card, seeded without the Slack rows it hangs off. */
async function postedCard(
  sessionId: string,
  requestId: string,
  settleState: "abandoned" | null = null,
  row: {
    dedupeKey?: string;
    settleClaimToken?: string;
    kind?: "notice";
    slackUserId?: string;
  } = {},
) {
  const id = crypto.randomUUID();
  await client.exec("SET session_replication_role = replica");
  await db.insert(schema.slackOutbox).values({
    id,
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    slackAppId: crypto.randomUUID(),
    installationId: crypto.randomUUID(),
    kind: "input_notice",
    channelId: "C0ROOM",
    threadTs: "1.1",
    sessionId,
    body: { text: "card" },
    dedupeKey: `prompt:${crypto.randomUUID()}:${requestId}`,
    status: "sent",
    slackTs: "2.2",
    settleState,
    settleRendered: "open",
    ...(row.settleClaimToken === undefined
      ? {}
      : { settleLeaseExpiresAt: new Date(Date.now() + 60_000) }),
    ...row,
  });
  await client.exec("SET session_replication_role = origin");
  return async () => {
    const [row] = await db
      .select({
        state: schema.slackOutbox.settleState,
        rendered: schema.slackOutbox.settleRendered,
      })
      .from(schema.slackOutbox)
      .where(eq(schema.slackOutbox.id, id));
    return row;
  };
}

describe("a posted card, when a park moves its request's expiry", () => {
  const owed = { state: "due", rendered: null };

  test("is owed a redraw when the worker goes, and another request's is not", async () => {
    const turn = await parking();
    const card = await postedCard(turn.sessionId, turn.requestId);
    const other = await postedCard(turn.sessionId, "req_other");
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: turn.executionId,
      now: new Date(),
    });
    expect(await card()).toEqual(owed);
    expect(await other()).toEqual({ state: null, rendered: "open" });
  });

  test("is owed a redraw when the worker finalizes the parked turn", async () => {
    const turn = await asking();
    const card = await postedCard(turn.sessionId, turn.requestId);
    const gone = await postedCard(turn.sessionId, turn.requestId, "abandoned");
    await gateway().finalize(turn.principal, parkedTerminal(turn));
    expect(await card()).toEqual(owed);
    expect(await gone()).toEqual({ state: "abandoned", rendered: "open" });
  });

  test("leaves another session's card and a push card, and wakes the sender only for a card it owes", async () => {
    const turn = await asking();
    const elsewhere = await asking();
    const theirs = await postedCard(elsewhere.sessionId, turn.requestId);
    const push = await postedCard(turn.sessionId, turn.requestId, null, {
      dedupeKey: `push:${crypto.randomUUID()}:${turn.requestId}`,
    });
    let wakes = 0;
    await client.listen(SLACK_WAKE_CHANNEL, () => {
      wakes += 1;
    });
    const redraw = (requestId: string) =>
      db.transaction((tx) =>
        redrawParkedCards(tx, {
          sessionId: turn.sessionId,
          requestIds: [requestId],
        }),
      );
    await redraw(turn.requestId);
    expect(wakes).toBe(0);
    expect(await theirs()).toEqual({ state: null, rendered: "open" });
    expect(await push()).toEqual({ state: null, rendered: "open" });
    await postedCard(turn.sessionId, turn.requestId);
    await redraw(turn.requestId);
    expect(wakes).toBe(1);
  });

  test("leaves a card being drawn owed past that draw", async () => {
    const turn = await asking();
    const drawn = async (claim?: string) => {
      const requestId = `req_${crypto.randomUUID()}`;
      await postedCard(turn.sessionId, requestId, null, {
        ...(claim === undefined ? {} : { settleClaimToken: claim }),
      });
      await redrawParkedCards(db, {
        sessionId: turn.sessionId,
        requestIds: [requestId],
      });
      const [row] = await db
        .select({
          rev: schema.slackOutbox.settleUncertainRev,
          at: schema.slackOutbox.settleUncertainLatestAt,
        })
        .from(schema.slackOutbox)
        .where(sql`${schema.slackOutbox.dedupeKey} LIKE ${`%:${requestId}`}`);
      return [row?.rev, row?.at !== null];
    };
    expect(await drawn(crypto.randomUUID())).toEqual([1, true]);
    expect(await drawn()).toEqual([0, false]);
  });
});

describe("what the turn that carries a park on is told stays refused", () => {
  const classifier = { verdict: "blocked" as const, reason: "Looks risky" };
  const HASH_A = approvalInputHash("Bash", { command: "ls" });
  const HASH_B = approvalInputHash("Bash", { command: "pwd" });

  async function nextOf(worker: Awaited<ReturnType<typeof resumedWorker>>) {
    const { input } = await gateway().nextInput(worker.principal, worker.scope);
    if (!input) throw new Error("no input");
    return input;
  }

  async function finish(
    worker: Awaited<ReturnType<typeof resumedWorker>>,
    turnId: string,
  ) {
    await gateway().finalize(worker.principal, {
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
  }

  test("a call auto mode refused that a person then denied, in a routine's run that waited with it, until a person's own message starts a turn", async () => {
    const turn = await parked({ classifier });
    await send(turn.sessionId, "a routine's");
    await db
      .update(turns)
      .set({ requesterKind: "routine", requesterId: crypto.randomUUID() })
      .where(eq(turns.message, "a routine's"));
    await sendAs(await person(), turn.sessionId, "and one more thing");
    await answerCode(turn.sessionId, turn.requestId, "deny");
    const worker = await resumedWorker(turn.sessionId);

    const waited = await nextOf(worker);
    expect(waited.message).toEndWith("a routine's");
    expect(waited.refused_calls).toEqual([
      { input_hash: HASH_A, outcome: "denied" },
    ]);
    await finish(worker, waited.turn_id);
    const own = await nextOf(worker);
    expect(own.message).toEndWith("and one more thing");
    expect(own.refused_calls).toBeUndefined();
  });

  test("one that expired unanswered", async () => {
    const turn = await parked({ classifier });
    await lapse(turn.requestId);
    await expireParkedGroups(db, EXPIRY_PASS);
    await sendAs(await person(), turn.sessionId, "go on");
    const worker = await resumedWorker(turn.sessionId);
    expect((await nextOf(worker)).refused_calls).toEqual([
      { input_hash: HASH_A, outcome: "expired" },
    ]);
  });

  test("not one that expired and a person then allowed", async () => {
    const turn = await parked({ classifier });
    await lapse(turn.requestId);
    await expireParkedGroups(db, EXPIRY_PASS);
    await allow(turn.sessionId, turn.requestId);
    const worker = await resumedWorker(turn.sessionId);
    expect((await nextOf(worker)).refused_calls).toBeUndefined();
  });

  test.each([
    ["one a person allowed", { classifier }, "allow"],
    ["an ordinary card's denial", {}, "deny"],
  ] as const)("not %s", async (_, call, decision) => {
    const turn = await parked(call);
    await send(turn.sessionId, "a script's");
    await sendAs(await person(), turn.sessionId, "and one more thing");
    await answerCode(turn.sessionId, turn.requestId, decision);
    const worker = await resumedWorker(turn.sessionId);
    expect((await nextOf(worker)).refused_calls).toBeUndefined();
  });

  test("the carrying turn parked again: the refusals of both, whichever park they came from", async () => {
    const turn = await parked({ classifier });
    await lapse(turn.requestId);
    await expireParkedGroups(db, EXPIRY_PASS);
    await resume(turn.sessionId);
    const worker = await resumedWorker(turn.sessionId);
    const again = await ask(worker, 1, { classifier, command: "pwd" });
    await parkDueRequests(db, PASS);
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: worker.executionId,
      now: new Date(),
    });
    await lapse(again.requestId);
    await expireParkedGroups(db, EXPIRY_PASS);
    await resume(turn.sessionId);

    expect(
      (await nextOf(await resumedWorker(turn.sessionId))).refused_calls,
    ).toEqual(
      [HASH_A, HASH_B]
        .sort()
        .map((input_hash) => ({ input_hash, outcome: "expired" })),
    );
  });
});

describe("a park every request of which expired unanswered", () => {
  const DENIED =
    "Bash call: nobody answered before it expired, so it is denied.";

  async function expiredPark() {
    const turn = await parked();
    await lapse(turn.requestId);
    expect(await expireParkedGroups(db, EXPIRY_PASS)).toEqual([turn.sessionId]);
    return { ...turn, turnRowId: await parkedTurnOf(turn.requestId) };
  }

  test("stays paused: nothing is carried on, no slot is held or asked for, and its request is listed as expired yet answerable", async () => {
    const turn = await expiredPark();

    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    expect(await carriedOn(turn.turnRowId)).toEqual([]);
    expect(await slotsOf(turn.sessionId)).toBe(0);
    const listed = await createPostgresPendingRequests(db).listOpen(
      owner.ownerId,
      turn.sessionId,
    );
    expect(listed?.map((item) => [item.request_id, item.expired])).toEqual([
      [turn.requestId, true],
    ]);
    expect(listed?.[0]?.on_expiry).toBe("hold");
  });

  describe("that asked to write to another agent", () => {
    const writes = async (...beside: string[]) => {
      const turn = await asking({ tool: CONFIRMED_HAND_OFF_REQUEST_TOOL });
      const requests = [turn.requestId];
      for (const [index, tool] of beside.entries()) {
        const command = `echo ${index}`;
        requests.push(await register(turn, 0, { tool, command }));
      }
      await parkDueRequests(db, PASS);
      await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
        executionId: turn.executionId,
        now: new Date(),
      });
      const turnRowId = await parkedTurnOf(turn.requestId);
      return { ...turn, requests, turnRowId };
    };
    const onExpiry = async (sessionId: string) =>
      (
        await createPostgresPendingRequests(db).listOpen(
          owner.ownerId,
          sessionId,
        )
      )?.map((item) => item.on_expiry);

    test("goes on by itself, the writing denied", async () => {
      const turn = await writes(CONFIRMED_ANSWER_REQUEST_TOOL);
      expect(await onExpiry(turn.sessionId)).toEqual(["carry_on", "carry_on"]);
      for (const requestId of turn.requests) await lapse(requestId);
      await expireParkedGroups(db, EXPIRY_PASS);

      expect(await admission(turn.sessionId)).toEqual({
        admission: "resuming",
        pauseReason: null,
      });
      const [told] = await carriedOn(turn.turnRowId);
      expect(told).toContain(
        `${CONFIRMED_HAND_OFF_REQUEST_TOOL} call: nobody answered before it expired, so it is denied.`,
      );
      expect(await onExpiry(turn.sessionId)).toEqual([]);
    });

    test("stays paused when it asked about another call beside", async () => {
      const turn = await writes("Bash");
      expect(await onExpiry(turn.sessionId)).toEqual(["hold", "hold"]);
      for (const requestId of turn.requests) await lapse(requestId);
      await expireParkedGroups(db, EXPIRY_PASS);

      expect(await admission(turn.sessionId)).toEqual({
        admission: "paused",
        pauseReason: "awaiting_input",
      });
      expect(await carriedOn(turn.turnRowId)).toEqual([]);
    });

    test("a person's words meanwhile wait for the answer, as with any request", async () => {
      const turn = await writes();
      await sendAs(await person(), turn.sessionId, "go on");
      expect(await admission(turn.sessionId)).toEqual({
        admission: "paused",
        pauseReason: "awaiting_input",
      });
      expect(await carriedOn(turn.turnRowId)).toEqual([]);
    });
  });

  test("a private session no person started is no exception: the request expires, its turn is over, and the session stays paused", async () => {
    const turn = await parked();
    await db
      .update(sessions)
      .set({ workspaceId: owner.ownerId, createdByUserId: null })
      .where(eq(sessions.id, turn.sessionId));
    await db.insert(sessionShares).values({
      sessionId: turn.sessionId,
      ownerId: owner.ownerId,
      workspaceId: owner.ownerId,
      scope: "private",
    });
    await lapse(turn.requestId);

    expect(await expireParkedGroups(db, EXPIRY_PASS)).toEqual([turn.sessionId]);

    const [request] = await db
      .select({ settledOutcome: pendingRequests.settledOutcome })
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, turn.requestId));
    expect(request?.settledOutcome).toBe("expired");
    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
    ]);
    expect(await slotsOf(turn.sessionId)).toBe(0);
    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    expect(await expireParkedGroups(db, EXPIRY_PASS)).toEqual([]);
  });

  test("its session reads the wait expired once the request lapses, before a pass settles it, as its list already does", async () => {
    const turn = await parked();
    await lapse(turn.requestId);
    const wait = async () =>
      (
        await createPostgresSessionReader(db).getSession(
          owner.ownerId,
          turn.sessionId,
        )
      )?.input_wait;

    expect(await wait()).toMatchObject({
      state: "expired",
      request_ids: [turn.requestId],
    });
    const listed = await createPostgresPendingRequests(db).listOpen(
      owner.ownerId,
      turn.sessionId,
    );
    expect(listed?.map((item) => item.expired)).toEqual([true]);
    expect(await expireParkedGroups(db, EXPIRY_PASS)).toEqual([turn.sessionId]);
    expect((await wait())?.state).toBe("expired");
  });

  test("its request is held, not open, from the very instant it expires", async () => {
    const turn = await parked();
    const expiresAt = new Date(Date.now() + 60_000);
    await db
      .update(pendingRequests)
      .set({ expiresAt })
      .where(eq(pendingRequests.requestId, turn.requestId));
    // A WHERE reads SQL's null as false, so only true counts.
    const judged = async (at: Date) => {
      const [row] = await db
        .select({
          held: sql<boolean | null>`${heldAfterExpiry(at)}`,
          open: sql<boolean | null>`${actionable(at)}`,
        })
        .from(pendingRequests)
        .innerJoin(sessions, eq(sessions.id, pendingRequests.sessionId))
        .innerJoin(attempts, eq(attempts.id, pendingRequests.attemptId))
        .innerJoin(turns, eq(turns.id, pendingRequests.turnId))
        .where(eq(pendingRequests.requestId, turn.requestId));
      return { held: row?.held === true, open: row?.open === true };
    };

    expect(await judged(new Date(expiresAt.getTime() - 1))).toEqual({
      held: false,
      open: true,
    });
    expect(await judged(expiresAt)).toEqual({ held: true, open: false });
  });

  test("its record says the request is held for an answer, while one a person's input carries on lapsed says declined", async () => {
    const stages = async (sessionId: string) =>
      (
        await db
          .select({ payload: events.payload })
          .from(events)
          .where(
            and(eq(events.sessionId, sessionId), eq(events.type, "system")),
          )
          .orderBy(asc(events.id))
      )
        .map((row) => row.payload as { subtype?: string; stage?: string })
        .filter((data) => data.subtype === "input_wait")
        .map((data) => data.stage);

    const held = await expiredPark();
    expect(await stages(held.sessionId)).toEqual(["parked", "held"]);

    const woken = await parked();
    await lapse(woken.requestId);
    await sendAs(await person(), woken.sessionId, "go on");
    expect(await stages(woken.sessionId)).toEqual(["parked", "expired"]);
  });

  test("a person's input wakes it: the turn goes on with the denial, then the input, and the session resumes", async () => {
    const turn = await expiredPark();

    expect(await sendAs(await person(), turn.sessionId, "go on")).toMatchObject(
      { outcome: "accepted", response: { turn_id: "3", resumed: true } },
    );

    expect(await admission(turn.sessionId)).toEqual({
      admission: "resuming",
      pauseReason: null,
    });
    expect(await carriedOn(turn.turnRowId)).toEqual([
      expect.stringContaining(DENIED),
    ]);
    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "carries the answer"],
      [3, "queued", "go on"],
    ]);
    expect(
      await createPostgresPendingRequests(db).listOpen(
        owner.ownerId,
        turn.sessionId,
      ),
    ).toEqual([]);
  });

  test("input that is no person's (a key's) does not wake it: it waits queued and the session stays paused", async () => {
    const turn = await expiredPark();

    const sent = await send(turn.sessionId, "from a key");
    expect(sent).toMatchObject({ outcome: "accepted" });
    expect(sent.outcome === "accepted" && sent.response.resumed).toBeFalsy();

    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    expect(await carriedOn(turn.turnRowId)).toEqual([]);
    expect(await slotsOf(turn.sessionId)).toBe(0);
  });

  test("once a stop took back what a park waited on, a person's input wakes it as the next turn, and nothing is carried on", async () => {
    const turn = await parked();
    const [session] = await db
      .select({ ownerId: sessions.ownerId })
      .from(sessions)
      .where(eq(sessions.id, turn.sessionId));
    expect(
      await createPostgresSessionStops(db).cancelQueued({
        principal: { ownerId: session?.ownerId ?? "" },
        sessionId: turn.sessionId,
        idempotencyKey: "slack-stop:parked",
      }),
    ).toMatchObject({ outcome: "cancelled", waits: 1, closed: false });
    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });

    expect(await sendAs(await person(), turn.sessionId, "go on")).toMatchObject(
      { outcome: "accepted", response: { resumed: true } },
    );

    expect(await admission(turn.sessionId)).toEqual({
      admission: "resuming",
      pauseReason: null,
    });
    expect(await carriedOn(await parkedTurnOf(turn.requestId))).toEqual([]);
    // 2 was kept for the turn the answer would have carried on.
    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [3, "queued", "go on"],
    ]);
  });

  test("a resume wakes it: the turn goes on with the denial", async () => {
    const turn = await expiredPark();

    expect((await resume(turn.sessionId)).outcome).toBe("accepted");

    expect((await admission(turn.sessionId))?.admission).toBe("resuming");
    expect(await carriedOn(turn.turnRowId)).toEqual([
      expect.stringContaining(DENIED),
    ]);
  });

  test("an allow after its expiry runs the call: the turn goes on with the grant and the session resumes", async () => {
    const turn = await expiredPark();

    expect(await answerCode(turn.sessionId, turn.requestId, "allow")).toBe(
      "accepted",
    );

    expect(await admission(turn.sessionId)).toEqual({
      admission: "resuming",
      pauseReason: null,
    });
    expect(await carriedOn(turn.turnRowId)).toEqual([
      expect.stringContaining("Bash call: allowed."),
    ]);
    const grants = await db
      .select({ requestId: permissionGrants.requestId })
      .from(permissionGrants)
      .where(eq(permissionGrants.sessionId, turn.sessionId));
    expect(grants).toEqual([{ requestId: turn.requestId }]);
    const [stored] = await db
      .select({
        settledOutcome: pendingRequests.settledOutcome,
        settledAt: pendingRequests.settledAt,
      })
      .from(pendingRequests)
      .where(eq(pendingRequests.requestId, turn.requestId));
    // The answer now settles when the carrying turn reports, not the expiry.
    expect(stored).toEqual({ settledOutcome: null, settledAt: null });
  });

  test("a denial after its expiry leaves the session at rest, and a person's input goes on without the parked turn", async () => {
    const turn = await expiredPark();

    expect(await answerCode(turn.sessionId, turn.requestId, "deny")).toBe(
      "accepted",
    );

    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    expect(await slotsOf(turn.sessionId)).toBe(0);

    await sendAs(await person(), turn.sessionId, "go on");
    expect((await admission(turn.sessionId))?.admission).toBe("resuming");
    expect(await carriedOn(turn.turnRowId)).toEqual([]);
  });

  test("an expired request is REQUEST_EXPIRED once the park no longer holds the session: after a person's input carried it on, or after a person took the pause over", async () => {
    const woken = await expiredPark();
    await sendAs(await person(), woken.sessionId, "go on");
    expect(await answerCode(woken.sessionId, woken.requestId, "allow")).toBe(
      "REQUEST_EXPIRED",
    );

    const taken = await expiredPark();
    await db
      .update(sessions)
      .set({ pauseReason: null })
      .where(eq(sessions.id, taken.sessionId));
    expect(await answerCode(taken.sessionId, taken.requestId, "allow")).toBe(
      "REQUEST_EXPIRED",
    );
    expect(await carriedOn(taken.turnRowId)).toEqual([]);
  });

  test("a request that is not expired yet still holds a person's input back: it waits queued and the session stays paused", async () => {
    const turn = await parked();

    expect(
      await sendAs(await person(), turn.sessionId, "meanwhile"),
    ).toMatchObject({ outcome: "accepted" });

    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    expect(await carriedOn(await parkedTurnOf(turn.requestId))).toEqual([]);
  });

  test("carried on, its next park that expires unanswered stays paused again, while the request already carried on takes no late answer", async () => {
    const turn = await expiredPark();
    await sendAs(await person(), turn.sessionId, "go on");
    const worker = await resumedWorker(turn.sessionId);
    // The turn that carries the denial ends; the person's input asks again.
    const carrying = await gateway().nextInput(worker.principal, worker.scope);
    if (!carrying.input) throw new Error("no carrying turn");
    await gateway().finalize(worker.principal, {
      ...worker.scope,
      turn_id: carrying.input.turn_id,
      finalize_key: `${worker.scope.attempt_id}:${carrying.input.turn_id}`,
      final_source_sequence: 0,
      terminal: {
        status: "completed",
        reason: null,
        result: null,
        usage: null,
      },
      checkpoint: null,
    });
    const again = await ask(worker, 1);
    expect((await parkDueRequests(db, PASS)).map(String)).toEqual([
      turn.sessionId,
    ]);
    await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
      executionId: worker.executionId,
      now: new Date(),
    });
    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    await lapse(again.requestId);

    expect(await expireParkedGroups(db, EXPIRY_PASS)).toEqual([turn.sessionId]);

    expect(await admission(turn.sessionId)).toEqual({
      admission: "paused",
      pauseReason: "awaiting_input",
    });
    expect(await carriedOn(await parkedTurnOf(again.requestId))).toEqual([]);
    expect(await slotsOf(turn.sessionId)).toBe(0);
    // Paused again, yet the first park's request is not: its turn went on.
    expect(await answerCode(turn.sessionId, turn.requestId, "allow")).toBe(
      "REQUEST_EXPIRED",
    );
    expect(
      (
        await createPostgresPendingRequests(db).listOpen(
          owner.ownerId,
          turn.sessionId,
        )
      )?.map((request) => request.request_id),
    ).toEqual([again.requestId]);
  });

  test("mixed with an older server: a group it carried on at its expiry, as a resume does, takes no late answer and lists nothing", async () => {
    const turn = await expiredPark();
    // A server that carried an all-expired system park on at its expiry
    // wrote what a resume writes: the continuation, the session resuming.
    await resume(turn.sessionId);

    expect(await answerCode(turn.sessionId, turn.requestId, "allow")).toBe(
      "REQUEST_EXPIRED",
    );
    expect(
      await createPostgresPendingRequests(db).listOpen(
        owner.ownerId,
        turn.sessionId,
      ),
    ).toEqual([]);
  });
});

describe("a park whose answer resumed a session that then failed to restore", () => {
  /** The resume fails; the session is brought back and runs its line. */
  async function broughtBack(sessionId: string) {
    await failResumeOf(db, gateway(), sessionId);
    expect(await retryRestoreOf(db, owner, sessionId)).toEqual({
      stopped: "recovery_required",
      offered: true,
      outcome: "accepted",
    });
    return resumed(sessionId);
  }

  test("allowed: the retry runs the turn that carries the answer, then the input held behind it, each once, and hands the new worker the grant", async () => {
    const turn = await parked();
    await send(turn.sessionId, "and one more thing");
    await allow(turn.sessionId, turn.requestId);

    const worker = await broughtBack(turn.sessionId);

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "carries the answer"],
      [3, "queued", "and one more thing"],
    ]);
    expect(
      await db
        .select({
          requestId: permissionGrants.requestId,
          attemptId: permissionGrants.attemptId,
          consumedAt: permissionGrants.consumedAt,
        })
        .from(permissionGrants)
        .where(eq(permissionGrants.sessionId, turn.sessionId)),
    ).toEqual([
      {
        requestId: turn.requestId,
        attemptId: worker.attemptId,
        consumedAt: null,
      },
    ]);
    expect(await worker.runNext()).toBe("2");
    expect(await worker.runNext()).toBe("3");
    expect(await worker.runNext()).toBeNull();
  });

  test("a question answered: the retry runs the turn that carries the answer, once", async () => {
    const turn = await parked({
      question: {
        kind: "question",
        questions: [
          {
            question_id: "q0",
            prompt: "Which environment?",
            options: [
              { option_id: "q0o0", label: "staging" },
              { option_id: "q0o1", label: "production" },
            ],
            multi_select: false,
            allow_free_text: false,
          },
        ],
      },
    });
    await createPendingRequestService({
      authorization: databasePolicy(db),
      store: createPostgresPendingRequests(db),
    }).answer(owner.admin, turn.sessionId, {
      idempotencyKey: crypto.randomUUID(),
      body: {
        request_id: turn.requestId,
        kind: "question",
        answers: [{ question_id: "q0", selected_option_ids: ["q0o1"] }],
      },
    });

    const worker = await broughtBack(turn.sessionId);

    expect(await carriedOn(await parkedTurnOf(turn.requestId))).toEqual([
      expect.stringContaining("production"),
    ]);
    expect(await worker.runNext()).toBe("2");
    expect(await worker.runNext()).toBeNull();
  });

  test("denied, then woken by a person's input: the retry runs that input once, and no turn carries the denied call on", async () => {
    const turn = await parked();
    expect(await answerCode(turn.sessionId, turn.requestId, "deny")).toBe(
      "accepted",
    );
    await sendAs(await person(), turn.sessionId, "go on");

    const worker = await broughtBack(turn.sessionId);

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [3, "queued", "go on"],
    ]);
    expect(await worker.runNext()).toBe("3");
    expect(await worker.runNext()).toBeNull();
  });

  test("expired and woken by a person's input: the retry runs the denial, then the input, each once", async () => {
    const turn = await parked();
    await lapse(turn.requestId);
    await expireParkedGroups(db, EXPIRY_PASS);
    await sendAs(await person(), turn.sessionId, "go on");

    const worker = await broughtBack(turn.sessionId);

    expect(await line(turn.sessionId)).toEqual([
      [1, "interrupted", "first input"],
      [2, "queued", "carries the answer"],
      [3, "queued", "go on"],
    ]);
    expect(await worker.runNext()).toBe("2");
    expect(await worker.runNext()).toBe("3");
    expect(await worker.runNext()).toBeNull();
  });
});
