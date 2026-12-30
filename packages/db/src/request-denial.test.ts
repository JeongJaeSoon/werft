import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type HandoffId,
  type PostSessionAnswerRequest,
  type RegisterPendingRequest,
  type SessionId,
  THREAD_POST_REQUEST_TOOL,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  createPendingRequestService,
  type WorkerGateway,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { createPostgresWorkStore } from "./conversations/find-work.ts";
import {
  createPostgresPendingRequests,
  createPostgresWorkerPendingStore,
  createPostgresWorkerUnitOfWork,
} from "./index.ts";
import * as schema from "./schema.ts";
import {
  agentHandoffs,
  agentReleases,
  checkpoints,
  pendingRequests,
  queueMessages,
  receipts,
  sessionStops,
  sessions,
  turnContinuations,
  turns,
} from "./schema.ts";
import { enqueueWithin } from "./sessions/enqueue.ts";
import { openSystemPark } from "./sessions/pause-control.ts";
import { deniedLine } from "./sessions/request-denial.ts";
import { expression } from "./sessions/session-fragments.ts";
import { personEndMark } from "./sessions/work-standing.ts";
import { rowsOf } from "./statement-rows.ts";
import { testWorkerGateway } from "./testing/gateway.ts";
import { confirmExecutionGone } from "./testing/launches.ts";
import { newWorkspaceAdmin } from "./testing/people.ts";
import { databasePolicy } from "./testing/policy.ts";
import { claimedSession, claimLaunch, sendInput } from "./testing/sessions.ts";
import { sampleAppSessionCatalog } from "./testing/spec-pins.ts";

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let owner: Caller;
let gateway: WorkerGateway;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
}, 60_000);

afterAll(() => client.close());

beforeEach(async () => {
  const { actor, ...admin } = await newWorkspaceAdmin(db);
  if (!actor) throw new Error("no owner");
  // Signed in, so what they send counts as a person's.
  const webSessionId = webSessionIdSchema.parse(randomUUID());
  owner = { ...admin, actor: { ...actor, webSessionId } };
  gateway = testWorkerGateway(db, sampleAppSessionCatalog(), {
    pending: createPostgresWorkerPendingStore(db),
  });
});

type Worker = Awaited<ReturnType<typeof claimedSession>> & { turnId: string };

async function takesTurn(
  worker: Omit<Worker, "turnId">,
): Promise<Worker & { message: string }> {
  const { input } = await gateway.nextInput(worker.principal, worker.scope);
  if (!input) throw new Error("no input delivered");
  return { ...worker, turnId: input.turn_id, message: input.message };
}

const running = async () => takesTurn(await claimedSession(db, gateway, owner));

async function asks(
  worker: Worker,
  command = "rm -rf build",
  classifier?: Extract<
    RegisterPendingRequest["request"],
    { kind: "permission" }
  >["classifier"],
) {
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(worker.principal, {
    ...worker.scope,
    turn_id: worker.turnId,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request: {
      kind: "permission",
      tool: "Bash",
      input: { command },
      ...(classifier === undefined ? {} : { classifier }),
    },
  });
  return requestId;
}

const service = () =>
  createPendingRequestService({
    authorization: databasePolicy(db),
    store: createPostgresPendingRequests(db),
  });

const answers = (
  worker: Worker,
  requestId: string,
  decision: "allow" | "deny",
  rest: Partial<PostSessionAnswerRequest> = {},
) =>
  service().answer(owner, worker.sessionId, {
    idempotencyKey: randomUUID(),
    body: {
      request_id: requestId,
      kind: "permission",
      decision,
      ...rest,
    } as PostSessionAnswerRequest,
  });

const poll = (worker: Worker) =>
  gateway.pendingControl(worker.principal, {
    ...worker.scope,
    turn_id: worker.turnId,
    answers_after: 0,
    settled: [],
  });

const ends = (worker: Worker) =>
  gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: worker.turnId,
    finalize_key: `${worker.scope.attempt_id}:${worker.turnId}`,
    final_source_sequence: 0,
    terminal: {
      status: "interrupted",
      reason: "interrupted",
      result: null,
      usage: null,
    },
    checkpoint: {
      revision: 0,
      manifest_ref: "manifests/0.json",
      manifest_sha256: "c".repeat(64),
    },
  });

async function row(requestId: string) {
  const [found] = await db
    .select()
    .from(pendingRequests)
    .where(eq(pendingRequests.requestId, requestId));
  if (!found) throw new Error("no such request");
  return found;
}

const turnsOf = (sessionId: string) =>
  db
    .select()
    .from(turns)
    .where(eq(turns.sessionId, sessionId))
    .orderBy(turns.sequence);

async function sessionOf(sessionId: string) {
  const [found] = await db
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  if (!found) throw new Error("no such session");
  return found;
}

const shown = (worker: Worker, requestId: string) =>
  createPostgresPendingRequests(db).displayOf(
    owner.ownerId,
    worker.sessionId,
    requestId,
  );

/** As a wait, a bot or a notice sends one: signed in as no one. */
const noOneSends = (worker: Worker, message: string) => {
  const { webSessionId: _, ...actor } = owner.actor ?? { userId: "" };
  return sendInput(
    db,
    { ...owner, actor } as Caller,
    worker.sessionId,
    message,
  );
};

/** The turn's worker went, its open requests parked over a save. */
async function park(worker: Worker, requestIds: string[]) {
  const [turn] = await db
    .update(turns)
    .set({
      status: "interrupted",
      endedAt: sql`now()`,
      terminalReason: "input_wait_parked",
    })
    .where(
      and(
        eq(turns.sessionId, worker.sessionId),
        eq(turns.sequence, Number(worker.turnId)),
      ),
    )
    .returning({ id: turns.id });
  if (!turn) throw new Error("no such turn");
  await db
    .update(pendingRequests)
    .set({ parkedAt: sql`now()` })
    .where(inArray(pendingRequests.requestId, requestIds));
  await db.delete(queueMessages).where(eq(queueMessages.turnId, turn.id));
  await db.insert(checkpoints).values({
    sessionId: worker.sessionId,
    revision: 0,
    manifestRef: `manifests/${worker.sessionId}/0`,
    manifestSha256: "c".repeat(64),
    parentRevision: null,
    turnId: turn.id,
  });
  await db
    .update(sessions)
    .set({ checkpointRevision: 0 })
    .where(eq(sessions.id, worker.sessionId));
  await createPostgresWorkerUnitOfWork(db).confirmExecutionGoneAtomic({
    executionId: worker.executionId,
    now: new Date(),
  });
  await db
    .update(sessions)
    .set({
      admissionState: "paused",
      status: "idle",
      pauseReason: "awaiting_input",
    })
    .where(eq(sessions.id, worker.sessionId));
}

test("a denial stops the running turn: its worker is handed the stop and no answer to go on from", async () => {
  const worker = await running();
  const requestId = await asks(worker);
  const accepted = await answers(worker, requestId, "deny");
  expect(accepted.receipt_status).toBe("succeeded");

  const polled = await poll(worker);
  expect(polled.answers).toEqual([]);
  expect(polled.control).toMatchObject({
    kind: "interrupt",
    target_turn_id: worker.turnId,
  });

  await ends(worker);
  expect(await turnsOf(worker.sessionId)).toEqual([
    expect.objectContaining({
      status: "interrupted",
      terminalReason: "request_denied",
    }),
  ]);
  expect((await sessionOf(worker.sessionId)).admissionState).toBe("active");
  expect(await shown(worker, requestId)).toMatchObject({
    state: "answered",
    decision: "deny",
  });
});

/** Asks to post its answer, `text`, which a person may keep to themselves. */
async function asksToPost(worker: Worker, text: string) {
  const requestId = `req_${randomUUID()}`;
  await gateway.registerPending(worker.principal, {
    ...worker.scope,
    turn_id: worker.turnId,
    request_id: requestId,
    input_hash: "a".repeat(64),
    request: {
      kind: "permission",
      tool: THREAD_POST_REQUEST_TOOL,
      input: { text },
    },
  });
  return requestId;
}

/** The session's work, as the agent finds it asked by its person alone. */
const workOf = async ({ sessionId }: Worker) => {
  const [{ agentId } = { agentId: "" }] = await db
    .select({ agentId: agentReleases.agentId })
    .from(sessions)
    .innerJoin(agentReleases, eq(agentReleases.id, sessions.agentReleaseId))
    .where(eq(sessions.id, sessionId));
  const userId = owner.actor?.userId ?? "";
  return await createPostgresWorkStore(db as never).read(
    {
      workspaceId: owner.ownerId,
      agentId,
      audiences: [{ kind: "person", userId, teamId: null }],
      viewers: [
        { userId, apiKeyId: null, agentIds: [agentId], privateChannels: [] },
      ],
      except: null,
      handsOnFrom: null,
      addressReader: null,
    },
    sessionId,
    1,
  );
};

/** How it stands and its answer. */
const found = async (worker: Worker) => {
  const work = await workOf(worker);
  return (
    work && {
      state: work.state,
      reason: work.reason,
      answer: work.answer,
      answerNotPosted: work.answerNotPosted,
    }
  );
};

test("work is stopped by a call its person denied, and finished by a post of its answer they kept to themselves", async () => {
  const text = "The time limit is 5 minutes.";
  const [stopped, answered] = [await running(), await running()];
  await answers(stopped, await asks(stopped), "deny");
  await answers(answered, await asksToPost(answered, text), "deny");
  for (const worker of [stopped, answered]) await ends(worker);
  expect(await found(stopped)).toEqual({
    state: "stopped",
    reason: "a_person_denied_a_tool_call",
    answer: null,
    answerNotPosted: false,
  });
  expect(await found(answered)).toEqual({
    state: "finished",
    reason: null,
    answer: text,
    answerNotPosted: true,
  });
  // Its answer goes with any message it rests on, one before its turn too.
  const key = { team_id: "T0DENIED", channel_id: "C0DENIED", ts: "100.1" };
  await db
    .update(turns)
    .set({ sources: { direct: [], inherited: [key] } })
    .where(eq(turns.sessionId, answered.sessionId));
  expect(await found(answered)).toMatchObject({ answer: text });
  await db.insert(schema.deletedSources).values({
    workspaceId: owner.ownerId,
    teamId: key.team_id,
    channelId: key.channel_id,
    ts: key.ts,
    deletedAt: new Date(),
  });
  expect(await found(answered)).toMatchObject({ answer: null });
});

test("work waits for a person only while one can answer it, and once its request was denied stands the same with its worker gone", async () => {
  const [call, post, cut] = [await running(), await running(), await running()];
  const asked = new Map([
    [call, await asks(call)],
    [post, await asksToPost(post, "It is 5 minutes.")],
    [cut, await asks(cut)],
  ]);
  for (const [worker, requestId] of asked) {
    const waiting = {
      state: "waits_for_a_person",
      reason: null,
      waitsFor: [
        {
          what: worker === post ? THREAD_POST_REQUEST_TOOL : "Bash",
          kind: "permission",
        },
      ],
    };
    // While its worker is there, and once that one left.
    expect(await workOf(worker)).toMatchObject(waiting);
    await park(worker, [requestId]);
    expect(await workOf(worker)).toMatchObject(waiting);
    if (worker !== cut) await answers(worker, requestId, "deny");
  }
  expect(await found(call)).toEqual({
    state: "stopped",
    reason: "a_person_denied_a_tool_call",
    answer: null,
    answerNotPosted: false,
  });
  expect(await found(post)).toEqual({
    state: "finished",
    reason: null,
    answer: "It is 5 minutes.",
    answerNotPosted: true,
  });
  // No one can answer once the message the work began with was deleted.
  await db
    .update(sessions)
    .set({ sourceDeletedAt: new Date() })
    .where(eq(sessions.id, cut.sessionId));
  expect(await found(cut)).toMatchObject({ state: "stopped", reason: null });
});

test("[보안] an answer kept to its person has its own turn's sources, and is the first one once another came", async () => {
  const worker = await running();
  await answers(worker, await asksToPost(worker, "It is 5 minutes."), "deny");
  await ends(worker);
  const key = (ts: string) => ({ team_id: "T0KEPT", channel_id: "C0KEPT", ts });
  const rests = (sequence: number, ts: string) =>
    db
      .update(turns)
      .set({ sources: { direct: [key(ts)], inherited: [] } })
      .where(
        and(
          eq(turns.sessionId, worker.sessionId),
          eq(turns.sequence, sequence),
        ),
      );
  await rests(1, "1.1");
  /** Each answer, whether it was kept back, and every post told as read. */
  const told = async () => {
    const work = await workOf(worker);
    return [
      [work?.firstAnswer, work?.firstAnswerNotPosted],
      [work?.answer, work?.answerNotPosted],
      (work?.sources as { direct: { ts: string }[] }[]).flatMap(({ direct }) =>
        direct.map(({ ts }) => ts),
      ),
    ];
  };
  const none = [null, false];
  const first = ["It is 5 minutes.", true];
  expect(await told()).toEqual([none, first, ["1.1", "1.1"]]);

  await sendInput(db, owner, worker.sessionId, "and the other?");
  const next = await takesTurn(worker);
  await rests(2, "2.1");
  expect(await told()).toEqual([first, none, ["1.1", "1.1"]]);

  await answers(next, await asksToPost(next, "The other is 9."), "deny");
  const ended = (sequence: number, status: "interrupted" | "completed") =>
    db
      .update(turns)
      .set({ status })
      .where(
        and(
          eq(turns.sessionId, worker.sessionId),
          eq(turns.sequence, sequence),
        ),
      );
  await ended(2, "interrupted");
  const last = ["The other is 9.", true];
  expect(await told()).toEqual([first, last, ["1.1", "1.1", "2.1"]]);
  // Not with those of the last one that was posted, either.
  await ended(1, "completed");
  expect((await told()).slice(1)).toEqual([last, ["1.1", "2.1"]]);
});

test("a call auto mode refused stops the turn the same when a person refuses it too", async () => {
  const worker = await running();
  const requestId = await asks(worker, "curl example.com", {
    verdict: "blocked",
    reason: "it reaches outside",
  });
  await answers(worker, requestId, "deny");
  const polled = await poll(worker);
  expect(polled.answers).toEqual([]);
  expect(polled.control).toMatchObject({ kind: "interrupt" });
});

test("an allow stops nothing", async () => {
  const worker = await running();
  await answers(worker, await asks(worker), "allow");
  const polled = await poll(worker);
  expect(polled.answers).toHaveLength(1);
  expect(polled.control).toBeNull();
});

test("the other requests of the turn close with it, one allowed but not handed over included, and take no answer", async () => {
  const worker = await running();
  const [denied, open, allowed] = [
    await asks(worker),
    await asks(worker, "ls"),
    await asks(worker, "pwd"),
  ];
  const given = await answers(worker, allowed, "allow");
  await answers(worker, denied, "deny");

  for (const requestId of [open, allowed]) {
    expect(await shown(worker, requestId)).toMatchObject({
      state: "closed",
      decision: null,
      closedReason: "beside_denied",
    });
    await expect(answers(worker, requestId, "allow")).rejects.toMatchObject({
      code: "REQUEST_EXPIRED",
      details: { reason_code: "beside_denied" },
    });
  }
  const listed = await service().listPendingRequests(owner, worker.sessionId);
  expect(
    listed.settled?.map((item) => [
      item.request.request_id,
      item.outcome,
      item.decided_by?.user_id,
    ]),
  ).toEqual(
    expect.arrayContaining([
      [denied, "denied", owner.actor?.userId],
      [open, "cancelled_beside_denied", undefined],
      [allowed, "cancelled_beside_denied", undefined],
    ]),
  );
  expect(listed.cancelled).toBeUndefined();
  const [receipt] = await db
    .select()
    .from(receipts)
    .where(eq(receipts.id, given.receipt_id));
  expect(receipt?.status).toBe("failed");
  expect((await poll(worker)).answers).toEqual([]);
});

test("an answer its worker already took is left for the worker to say what became of", async () => {
  const worker = await running();
  const [denied, taken] = [await asks(worker), await asks(worker, "ls")];
  await answers(worker, taken, "allow");
  await poll(worker);
  await answers(worker, denied, "deny");
  expect(await row(taken)).toMatchObject({
    settledAt: null,
    settledReason: null,
  });
});

test("what a person sent before the denial runs next, told once of what was refused", async () => {
  const worker = await running();
  const requestId = await asks(worker, "rm -rf build");
  await sendInput(db, owner, worker.sessionId, "and then the docs");
  await answers(worker, requestId, "deny");
  await ends(worker);

  const next = await takesTurn(worker);
  expect(next.message).toContain("A person refused these calls of yours");
  expect(next.message).toContain('- Bash {"command":"rm -rf build"}');
  expect(next.message).toEndWith("and then the docs");

  const [, second] = await turnsOf(worker.sessionId);
  if (second === undefined) throw new Error("no second turn");
  await sendInput(db, owner, worker.sessionId, "a third");
  const third = (await turnsOf(worker.sessionId))[2];
  if (third === undefined) throw new Error("no third turn");
  expect(await deniedLine(db, second)).not.toBeNull();
  expect(await deniedLine(db, third)).toBeNull();
});

test("a denial after the worker left gives the wait up: the session rests, and a person's message goes on with it", async () => {
  const worker = await running();
  const [denied, beside] = [await asks(worker), await asks(worker, "ls")];
  await park(worker, [denied, beside]);
  const accepted = await answers(worker, denied, "deny");
  expect(accepted.resumed).toBe(false);

  expect(await db.select().from(turnContinuations)).toEqual([]);
  expect(await turnsOf(worker.sessionId)).toHaveLength(1);
  expect(await shown(worker, denied)).toMatchObject({
    state: "answered",
    decision: "deny",
  });
  expect(await shown(worker, beside)).toMatchObject({
    state: "closed",
    closedReason: "beside_denied",
  });
  expect((await sessionOf(worker.sessionId)).admissionState).toBe("paused");

  await sendInput(db, owner, worker.sessionId, "leave the build alone");
  expect((await sessionOf(worker.sessionId)).admissionState).toBe("resuming");
  const { worker: another, claimed } = await claimLaunch(
    db,
    gateway,
    worker.sessionId,
  );
  await gateway.ready(another.principal, {
    ...another.scope,
    restored_revision: claimed.restore?.revision ?? 0,
  });
  const next = await takesTurn({ ...another, sessionId: worker.sessionId });
  expect(next.message).toContain("A person refused these calls of yours");
  expect(next.message).toEndWith("leave the build alone");
});

test("what a person sent while the worker was away runs once the wait is given up", async () => {
  const worker = await running();
  const requestId = await asks(worker);
  await park(worker, [requestId]);
  await sendInput(db, owner, worker.sessionId, "do the docs instead");
  expect((await sessionOf(worker.sessionId)).admissionState).toBe("paused");
  const accepted = await answers(worker, requestId, "deny");
  expect(accepted.resumed).toBe(true);
  expect((await sessionOf(worker.sessionId)).admissionState).toBe("resuming");
});

describe("a denial after the worker left, by what waits with the session", () => {
  const onSlack = { method: "slack_link" } as const;
  const BY_ROUTINE = {
    requesterKind: "routine",
    requesterAuth: { method: "routine" },
    sentByPerson: false,
  } as const;
  /** An input queued behind the wait, stored as `values` say who sent it. */
  const waits = (worker: Worker, values: Partial<typeof turns.$inferInsert>) =>
    db.transaction(async (tx) => {
      const message = "what waits";
      const [turn] = await tx
        .insert(turns)
        .values({
          sessionId: worker.sessionId,
          sequence: 2,
          message,
          status: "queued",
          ...values,
        })
        .returning({ id: turns.id });
      if (!turn) throw new Error("no turn");
      await enqueueWithin(tx, {
        sessionId: worker.sessionId as SessionId,
        turnId: turn.id,
        payload: { message },
      });
    });
  const HANDED_ON = {
    requesterKind: "user",
    requesterAuth: onSlack,
    fromPersonMessage: true,
  } as const;

  test.each([
    ["a person's words in the thread, handed on to it", HANDED_ON, "resuming"],
    [
      "what another agent passed on for the person",
      {
        ...HANDED_ON,
        requesterAuth: { ...onSlack, via: [{ agent_id: randomUUID() }] },
      },
      "paused",
    ],
    ["what a wait brought", { requesterKind: "agent" }, "paused"],
    [
      "a message sent with a service key",
      {
        requesterKind: "api_key",
        requesterId: randomUUID(),
        requesterAuth: { method: "agent_key" },
      },
      "paused",
    ],
    ["a routine's run", BY_ROUTINE, "resuming"],
  ] as const)("%s", async (_, sender, admission) => {
    const values = sender as Partial<typeof turns.$inferInsert>;
    const before = await running();
    const asked = await asks(before);
    await park(before, [asked]);
    await waits(before, values);
    await answers(before, asked, "deny");
    expect((await sessionOf(before.sessionId)).admissionState).toBe(admission);

    // The same when it comes after the denial.
    const after = await running();
    const refused = await asks(after);
    await park(after, [refused]);
    await answers(after, refused, "deny");
    expect((await sessionOf(after.sessionId)).admissionState).toBe("paused");
    await waits(after, values);
    await noOneSends(after, "checks finished");
    expect((await sessionOf(after.sessionId)).admissionState).toBe(admission);
  });

  test("a routine's own run rests on none: what waits goes on", async () => {
    const worker = await running();
    const requestId = await asks(worker);
    await park(worker, [requestId]);
    await db
      .update(turns)
      .set(BY_ROUTINE)
      .where(eq(turns.sessionId, worker.sessionId));
    await answers(worker, requestId, "deny");
    expect((await sessionOf(worker.sessionId)).admissionState).toBe("paused");
    await noOneSends(worker, "checks finished");
    expect((await sessionOf(worker.sessionId)).admissionState).toBe("resuming");
  });
});

describe("a denial while the worker saves to leave", () => {
  /** Denied after the park was ordered; the worker then saves and goes. */
  async function deniedOnTheWay(sent: string | null) {
    const worker = await running();
    const requestId = await asks(worker);
    const session = await sessionOf(worker.sessionId);
    const park = await db.transaction((tx) =>
      openSystemPark(tx, session, new Date()),
    );
    if (sent !== null) await sendInput(db, owner, worker.sessionId, sent);
    await answers(worker, requestId, "deny");
    await ends(worker);
    await gateway.release(worker.principal, {
      ...worker.scope,
      reason: "paused",
      pause_control_id: park,
    });
    await confirmExecutionGone(db, worker.executionId);
    return worker;
  }

  test("leaves the session at rest, and a message wakes it", async () => {
    const worker = await deniedOnTheWay(null);
    expect((await sessionOf(worker.sessionId)).admissionState).toBe("paused");
    await sendInput(db, owner, worker.sessionId, "go on without it");
    expect((await sessionOf(worker.sessionId)).admissionState).toBe("resuming");
  });

  test("runs what a person had sent before it", async () => {
    const worker = await deniedOnTheWay("do the docs instead");
    expect((await sessionOf(worker.sessionId)).admissionState).toBe("resuming");
    expect((await turnsOf(worker.sessionId)).map((t) => t.status)).toEqual([
      "interrupted",
      "queued",
    ]);
  });
});

test("a person's stop is told apart from their denial", async () => {
  const worker = await running();
  const requestId = await asks(worker);
  await answers(worker, requestId, "deny");
  expect((await row(requestId)).settledReason).toBe("request_denied");
  const interrupts = await db
    .select({ result: receipts.result, actor: receipts.actor })
    .from(receipts)
    .where(
      and(
        eq(receipts.operation, "interrupt"),
        sql`${receipts.targetRef}->>'session_id' = ${worker.sessionId}`,
      ),
    );
  expect(interrupts).toEqual([
    {
      result: { reason: "request_denied" },
      actor: expect.objectContaining({
        actor_user_id: owner.actor?.userId,
      }),
    },
  ]);
});

/** What a person did that the session's work stands stopped for, as told. */
const toldEnd = async ({ sessionId }: Worker) => {
  const [read] = rowsOf<{ mark: string | null }>(
    await db.execute(
      sql`SELECT ${personEndMark(expression(sql`${sessionId}::uuid`))} AS mark`,
    ),
  );
  return read?.mark?.split(":")[0] ?? null;
};

test("work a denial stopped is told as denied, its worker there or gone, and as stopped once a person stops it", async () => {
  const [live, parked] = [await running(), await running()];
  const requests = [await asks(live), await asks(parked)] as const;
  await park(parked, [requests[1]]);
  expect(await toldEnd(parked)).toBeNull();
  await answers(live, requests[0], "deny");
  await answers(parked, requests[1], "deny");
  // Its worker is still to end the turn.
  expect(await toldEnd(live)).toBeNull();
  await ends(live);
  expect(await toldEnd(live)).toBe("denied");
  expect(await toldEnd(parked)).toBe("denied");
  const allowed = await running();
  await answers(allowed, await asks(allowed), "allow");
  await ends(allowed);
  expect(await toldEnd(allowed)).toBeNull();

  await db.insert(sessionStops).values({
    sessionId: live.sessionId,
    idempotencyKey: randomUUID(),
    cancelled: 1,
  });
  expect(await toldEnd(live)).toBe("stopped");

  await sendInput(db, owner, parked.sessionId, "go on without it");
  expect(await toldEnd(parked)).toBeNull();
});

test("a denial ends what the session handed to other agents", async () => {
  const worker = await running();
  const requestId = await asks(worker);
  await client.exec("SET session_replication_role = replica");
  await db.insert(agentHandoffs).values({
    id: randomUUID() as HandoffId,
    workspaceId: owner.actor?.workspaceId ?? "",
    giverAgentId: randomUUID(),
    receiverAgentId: randomUUID(),
    giverSessionId: worker.sessionId as SessionId,
    giverTurnSequence: 1,
    sendKey: "k",
    askedByUserId: owner.actor?.userId ?? "",
    personWroteAt: new Date(),
    nextOpenAt: new Date(),
  });
  await client.exec("SET session_replication_role = origin");
  await answers(worker, requestId, "deny");
  expect(
    await db
      .select({ state: agentHandoffs.state, reason: agentHandoffs.endReason })
      .from(agentHandoffs)
      .where(eq(agentHandoffs.giverSessionId, worker.sessionId as SessionId)),
  ).toEqual([{ state: "ended", reason: "giver_stopped" }]);
});
