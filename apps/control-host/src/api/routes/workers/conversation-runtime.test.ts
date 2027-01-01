import { describe, expect, test } from "bun:test";
import {
  apiErrorResponseSchema,
  type ClaimEngineTelemetry,
  type ClaimTelemetry,
  CONVERSATION_RUNTIME_ROUTES,
  CONVERSATION_TURN_BEAT_LEASE_MS,
  CONVERSATION_TURN_FIRST_BEAT_LEASE_MS,
  CONVERSATION_TURN_LEASE_MS,
  type ConversationRuntimeTurn,
  type ConversationTurnId,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationNextTurnResponseSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  WORKER_PROTOCOL_ROUTES,
} from "@werft-ai/contracts";
import { READS_ERROR_TYPE_HEADER } from "@werft-ai/contracts/agent-error";
import {
  type ConversationHandoffTools,
  type ConversationReadTools,
  type ConversationRuntimeTurns,
  type ConversationWaitTool,
  createConversationRuntimeTurns,
  createMemoryConversationTurnQueue,
  type FollowUpTool,
  type ScheduledWorkTool,
  type WorkerGateway,
  WorkerGatewayError,
} from "@werft-ai/platform";
import { serveThroughCuttingProxy } from "@werft-ai/testkit/fakes/cutting-proxy";
import { enrolledRuntimeTokenOf } from "../../../testing/runtime-tokens.ts";
import { createApiApp } from "../../app.ts";
import { registerConversationRuntimeRoutes } from "./conversation-runtime.ts";
import { registerWorkerRoutes } from "./worker.ts";

const CURRENT = `current-${crypto.randomUUID()}`;
const OTHER = `other-${crypto.randomUUID()}`;
const WORKER = crypto.randomUUID();
const runtimeId = crypto.randomUUID();
// The token a call under CURRENT is, as the route hands it on.
const CURRENT_TOKEN = {
  id: expect.any(String),
  seat: "runtime-0",
  origin: "enrolled",
};

function harness(
  options: {
    settingTools?: false;
    telemetry?: ClaimTelemetry;
    engine?: ClaimEngineTelemetry;
  } = {},
) {
  const { telemetry, engine } = options;
  const waitCalls: unknown[] = [];
  let waitAnswer: Awaited<ReturnType<ConversationWaitTool["call"]>> = {
    outcome: "none_set",
  };
  const waits: Pick<ConversationWaitTool, "call"> = {
    async call(input) {
      waitCalls.push(input);
      return waitAnswer;
    },
  };
  const followUpCalls: unknown[] = [];
  let followUpAnswer: Awaited<ReturnType<FollowUpTool["call"]>> = {
    outcome: "none_set",
  };
  const followUps: Pick<FollowUpTool, "call"> = {
    async call(input) {
      followUpCalls.push(input);
      return followUpAnswer;
    },
  };
  const workCalls: unknown[] = [];
  let workAnswer: Awaited<ReturnType<ScheduledWorkTool["call"]>> = {
    outcome: "listed",
    text: "{}",
  };
  const scheduledWork: Pick<ScheduledWorkTool, "call"> = {
    async call(input) {
      workCalls.push(input);
      return workAnswer;
    },
  };
  const handoffCalls: unknown[] = [];
  let handoffAnswer: Awaited<ReturnType<ConversationHandoffTools["call"]>> = {
    outcome: "answered",
    text: "Handed over.",
    is_error: false,
  };
  const handoffs: Pick<ConversationHandoffTools, "call"> = {
    async call(input) {
      handoffCalls.push(input);
      return handoffAnswer;
    },
  };
  const readCalls: unknown[] = [];
  let readAnswer: Awaited<ReturnType<ConversationReadTools["call"]>> = {
    outcome: "read",
    text: "{}",
  };
  const decideCalls: unknown[] = [];
  let decideAnswer: Awaited<ReturnType<ConversationReadTools["decide"]>> = {
    outcome: "accepted",
  };
  const readTools: Pick<ConversationReadTools, "call" | "decide"> = {
    async call(input) {
      readCalls.push(input);
      return readAnswer;
    },
    async decide(input) {
      decideCalls.push(input);
      return decideAnswer;
    },
  };
  let clock = Date.parse("2026-11-24T00:00:00.000Z");
  let earlierReads: string[] = [];
  const turns = createConversationRuntimeTurns({
    queue: createMemoryConversationTurnQueue(),
    earlierReads: async () => earlierReads,
    now: () => new Date(clock),
    sleep: async (ms) => {
      clock += ms;
    },
  });
  // A gateway that knows no bearer but a session worker's.
  const authenticated: Array<string | null> = [];
  const gateway = {
    async authenticate(token: string | null) {
      authenticated.push(token);
      if (token !== WORKER) {
        throw new WorkerGatewayError(401, "UNAUTHORIZED", "Unknown credential");
      }
      return { kind: "bootstrap" };
    },
    async heartbeat() {
      return { ok: true };
    },
  } as unknown as WorkerGateway;
  const app = createApiApp({
    registerInternalRoutes: (router) => {
      registerConversationRuntimeRoutes(router, {
        turns,
        readTools,
        ...(options.settingTools === false
          ? {}
          : {
              followUpTool: followUps,
              waitTool: waits,
              scheduledWorkTool: scheduledWork,
              handoffTools: handoffs,
            }),
        ...(telemetry === undefined
          ? {}
          : {
              telemetry: { claim: async () => telemetry, engine: () => engine },
            }),
        runtimeTokenOf: enrolledRuntimeTokenOf([CURRENT, OTHER]),
      });
      registerWorkerRoutes(router, gateway);
    },
  });
  const post = (
    path: string,
    token: string | null,
    body: unknown,
    more: Record<string, string> = {},
  ) =>
    app.request(`/internal${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...more,
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });
  const enqueue = async (
    decisionTools?: ConversationRuntimeTurn["decision_tools"],
  ) => {
    const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
    await turns.queue.enqueue(
      {
        turn_id: turnId,
        scope: {
          workspace_id: crypto.randomUUID(),
          agent_id: crypto.randomUUID(),
          conversation_id: conversationIdSchema.parse(crypto.randomUUID()),
          topic_id: conversationTopicIdSchema.parse(crypto.randomUUID()),
        },
        model: "claude-haiku-5",
        provider: {
          kind: "anthropic",
          endpoint: "https://api.anthropic.com",
          auth: { kind: "egress_token", token: `wec_${crypto.randomUUID()}` },
        },
        call: { max_tokens: 1_024 },
        input: { id: crypto.randomUUID(), text: "hello" },
        fresh_input: { id: crypto.randomUUID(), text: "hello" },
        ...(decisionTools === undefined
          ? {}
          : { decision_tools: decisionTools }),
      },
      {
        inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
        attempt: 1,
        priorityClass: "called" as const,
        requester: { kind: "user" as const, id: "U0QUEUE" },
        takeBy: new Date(clock + 30_000),
      },
    );
    return turnId;
  };
  const next = async (token: string = CURRENT, id = runtimeId) => {
    const response = await post("/conversation-runtime/next-turn", token, {
      runtime_id: id,
    });
    expect(response.status).toBe(200);
    return conversationNextTurnResponseSchema.parse(await response.json()).turn;
  };
  const report = (turn: ConversationRuntimeTurn, overrides = {}) =>
    post("/conversation-runtime/turn-result", CURRENT, {
      runtime_id: runtimeId,
      turn_id: turn.turn_id,
      lease_id: turn.lease_id,
      result: { outcome: "completed", text: "answer" },
      ...overrides,
    });
  return {
    app,
    turns,
    authenticated,
    post,
    enqueue,
    next,
    report,
    readCalls,
    followUpCalls,
    answerFollowUps(answer: typeof followUpAnswer) {
      followUpAnswer = answer;
    },
    workCalls,
    answerWork(answer: typeof workAnswer) {
      workAnswer = answer;
    },
    handoffCalls,
    answerHandoffs(answer: typeof handoffAnswer) {
      handoffAnswer = answer;
    },
    waitCalls,
    answerWaits(answer: typeof waitAnswer) {
      waitAnswer = answer;
    },
    answerReads(answer: typeof readAnswer) {
      readAnswer = answer;
    },
    decideCalls,
    answerDecisions(answer: typeof decideAnswer) {
      decideAnswer = answer;
    },
    /** What an earlier try of every turn's input read. */
    earlierTryRead(names: string[]) {
      earlierReads = names;
    },
    advance(ms: number) {
      clock += ms;
    },
    outcome: (turnId: ConversationTurnId) =>
      turns.queue.outcome(turnId, new Date(clock)),
  };
}

async function errorOf(response: Response) {
  const body = apiErrorResponseSchema.parse(await response.json());
  return { status: response.status, code: body.error.code };
}

describe("the conversation runtime's routes", () => {
  test("its bearer takes a turn and reports it; the same report again is recorded once", async () => {
    const h = harness();
    expect(await h.next()).toBeNull();
    const turnId = await h.enqueue();

    const turn = await h.next();
    if (turn === null) throw new Error("no turn");
    expect(turn.turn_id).toBe(turnId);
    expect(Date.parse(turn.lease_expires_at)).toBe(
      Date.parse("2026-11-24T00:00:00.000Z") + CONVERSATION_TURN_LEASE_MS,
    );

    const first = await h.report(turn);
    expect([first.status, await first.json()]).toEqual([
      200,
      { recorded: true },
    ]);
    const again = await h.report(turn);
    expect([again.status, await again.json()]).toEqual([
      200,
      { recorded: false },
    ]);
    expect(
      await errorOf(
        await h.report(turn, {
          result: { outcome: "completed", text: "other" },
        }),
      ),
    ).toEqual({ status: 409, code: "IDEMPOTENCY_CONFLICT" });
    expect(await h.outcome(turnId)).toEqual({
      outcome: "completed",
      text: "answer",
    });
  });

  test("a poll says how many turns the runtime runs at once, a whole number from 1", async () => {
    const h = harness();
    const poll = (turnsAtOnce: unknown) =>
      h.post("/conversation-runtime/next-turn", CURRENT, {
        runtime_id: runtimeId,
        turns_at_once: turnsAtOnce,
      });
    expect((await poll(30)).status).toBe(200);
    expect((await h.turns.runtimeReport())?.turnsAtOnce).toBe(30);
    for (const refused of [0, 2.5, "30"]) {
      expect(await errorOf(await poll(refused))).toEqual({
        status: 400,
        code: "BAD_REQUEST",
      });
    }
    expect((await h.turns.runtimeReport())?.turnsAtOnce).toBe(30);
  });

  test("a new runtime's first poll ends the turn the one before it held, and a poll without it does not; anything but true or false is refused", async () => {
    const h = harness();
    const turnId = await h.enqueue();
    expect((await h.next())?.turn_id).toBe(turnId);
    const newRuntime = crypto.randomUUID();
    const poll = (firstPoll: unknown) =>
      h.post("/conversation-runtime/next-turn", CURRENT, {
        runtime_id: newRuntime,
        first_poll: firstPoll,
      });

    expect(await h.next(CURRENT, newRuntime)).toBeNull();
    expect((await poll(false)).status).toBe(200);
    for (const refused of ["true", 1, null]) {
      expect(await errorOf(await poll(refused))).toEqual({
        status: 400,
        code: "BAD_REQUEST",
      });
    }
    // On the clock the polls ran at, long before the lease's end.
    const outcome = () =>
      h.turns.queue.outcome(turnId, new Date("2026-11-24T00:00:00.000Z"));
    expect(await outcome()).toBe("pending");

    expect((await poll(true)).status).toBe(200);
    expect(await outcome()).toEqual({
      outcome: "failed",
      reason: "lease_expired",
    });
  });

  test("an agent's own turn hands propose_task only to a runtime that said it knows it; one that said nothing gets reply and no_reply", async () => {
    const h = harness();
    const tools = ["reply", "no_reply", "propose_task"] as const;
    const take = async (body: Record<string, unknown>) => {
      await h.enqueue([...tools]);
      const response = await h.post(
        "/conversation-runtime/next-turn",
        CURRENT,
        {
          runtime_id: runtimeId,
          ...body,
        },
      );
      expect(response.status).toBe(200);
      return conversationNextTurnResponseSchema.parse(await response.json())
        .turn?.decision_tools;
    };
    expect(await take({})).toEqual(["reply", "no_reply"]);
    expect(
      await take({ known_decision_tools: ["reply", "later_tool"] }),
    ).toEqual(["reply", "no_reply"]);
    expect(
      await take({
        known_decision_tools: ["reply", "no_reply", "propose_task"],
      }),
    ).toEqual([...tools]);
  });

  test("a turn queued with no decision tools is handed out with none, whatever the runtime knows", async () => {
    const h = harness();
    await h.enqueue();
    const response = await h.post("/conversation-runtime/next-turn", CURRENT, {
      runtime_id: runtimeId,
      known_decision_tools: ["propose_task"],
    });
    const body = (await response.json()) as { turn: Record<string, unknown> };
    expect(response.status).toBe(200);
    expect(Object.hasOwn(body.turn, "decision_tools")).toBe(false);
  });

  test("a retry names what an earlier try read only to a runtime that says it takes reads_first; a field name not known here is passed over, and anything but a list of names is refused", async () => {
    const h = harness();
    h.earlierTryRead(["read_thread", "read_turns"]);
    const take = async (body: Record<string, unknown>) => {
      await h.enqueue();
      const response = await h.post(
        "/conversation-runtime/next-turn",
        CURRENT,
        { runtime_id: runtimeId, ...body },
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { turn: Record<string, unknown> })
        .turn;
    };
    const silent = await take({});
    for (const turn of [silent, await take({ takes: ["later_field"] })]) {
      expect(Object.hasOwn(turn, "reads_first")).toBe(false);
      expect(Object.keys(turn)).toEqual(Object.keys(silent));
    }
    const named = await take({ takes: ["later_field", "reads_first"] });
    expect(named.reads_first).toEqual(["read_thread", "read_turns"]);
    expect(
      conversationNextTurnResponseSchema.safeParse({ turn: named }),
    ).toEqual(expect.objectContaining({ success: true }));

    for (const takes of ["reads_first", [""], [7], null]) {
      expect(
        await errorOf(
          await h.post("/conversation-runtime/next-turn", CURRENT, {
            runtime_id: runtimeId,
            takes,
          }),
        ),
      ).toEqual({ status: 400, code: "BAD_REQUEST" });
    }
  });

  test("a turn says where its spans go only while tracing is on and to a runtime that takes it, and never asks for content", async () => {
    const tracing: ClaimTelemetry = {
      enabled: true,
      ingest_url: "http://api:4319",
      content_mode: "full",
      content_max_bytes: 4_096,
      sampler: "traceidratio",
      sampler_arg: 0.5,
    };
    const take = async (
      telemetry: ClaimTelemetry | undefined,
      takes?: string[],
    ) => {
      const { post, enqueue } = harness(
        telemetry === undefined ? {} : { telemetry },
      );
      await enqueue(["reply"]);
      const response = await post("/conversation-runtime/next-turn", CURRENT, {
        runtime_id: runtimeId,
        ...(takes === undefined ? {} : { takes }),
      });
      expect(response.status).toBe(200);
      const { turn } = conversationNextTurnResponseSchema.parse(
        await response.json(),
      );
      expect(turn?.decision_tools).toEqual(["reply"]);
      return turn;
    };
    expect((await take(tracing, ["telemetry"]))?.telemetry).toEqual({
      ...tracing,
      content_mode: "metadata",
    });
    for (const turn of [
      await take(tracing),
      await take(tracing, ["reads_first"]),
      await take({ enabled: false }, ["telemetry"]),
      await take(undefined, ["telemetry"]),
    ]) {
      expect(turn).not.toHaveProperty("telemetry");
    }
  });

  test("a turn says what its engine is to send of itself only to a runtime that takes it, and only while that is something", async () => {
    const engine: ClaimEngineTelemetry = {
      ingest_url: "http://api:4319",
      signals: ["logs"],
      include_content: false,
      metrics: null,
    };
    const take = async (
      sends: ClaimEngineTelemetry | undefined,
      takes: string[],
    ) => {
      const { post, enqueue } = harness({
        telemetry: { enabled: false },
        ...(sends && { engine: sends }),
      });
      await enqueue(["reply"]);
      const response = await post("/conversation-runtime/next-turn", CURRENT, {
        runtime_id: runtimeId,
        takes,
      });
      return conversationNextTurnResponseSchema.parse(await response.json())
        .turn;
    };
    expect(
      (await take(engine, ["engine_telemetry"]))?.engine_telemetry,
    ).toEqual(engine);
    for (const turn of [
      await take(engine, ["telemetry"]),
      await take(undefined, ["engine_telemetry"]),
    ])
      expect(turn).not.toHaveProperty("engine_telemetry");
  });

  test("a report from another runtime or under another lease is refused; one after the lease ended finds the turn closed", async () => {
    const h = harness();
    const turnId = await h.enqueue();
    const turn = await h.next();
    if (turn === null) throw new Error("no turn");

    expect(
      await errorOf(await h.report(turn, { runtime_id: crypto.randomUUID() })),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(
      await errorOf(await h.report(turn, { lease_id: crypto.randomUUID() })),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    expect(
      await errorOf(await h.report(turn, { turn_id: crypto.randomUUID() })),
    ).toEqual({ status: 404, code: "NOT_FOUND" });

    h.advance(CONVERSATION_TURN_LEASE_MS);
    expect(await errorOf(await h.report(turn))).toEqual({
      status: 409,
      code: "REQUEST_EXPIRED",
    });
    expect(await h.outcome(turnId)).toEqual({
      outcome: "failed",
      reason: "lease_expired",
    });
    // Closed, not requeued.
    expect(await h.next()).toBeNull();
  });

  test("a report or beat under another bearer than the one the turn was taken under is refused, with the runtime's and the lease's own ids", async () => {
    const h = harness();
    const turnId = await h.enqueue();
    const turn = await h.next(CURRENT);
    if (turn === null) throw new Error("no turn");
    const result = { outcome: "completed", text: "answer" };
    const body = {
      runtime_id: runtimeId,
      turn_id: turn.turn_id,
      lease_id: turn.lease_id,
      result,
    };

    expect(
      await errorOf(
        await h.post("/conversation-runtime/turn-result", OTHER, body),
      ),
    ).toEqual({ status: 403, code: "FORBIDDEN" });
    const beat = await h.post("/conversation-runtime/heartbeat", OTHER, {
      runtime_id: runtimeId,
      leases: [{ turn_id: turn.turn_id, lease_id: turn.lease_id }],
    });
    expect([beat.status, await beat.json()]).toEqual([200, { lost: [turnId] }]);
    expect(
      (await h.post("/conversation-runtime/turn-result", CURRENT, body)).status,
    ).toBe(200);
  });

  test("a beat answers the turns its runtime holds no longer, by the API's clock: none while it beats, another runtime's all, and a lease not beaten for 30 s, whose report then finds the turn closed", async () => {
    const h = harness();
    await h.enqueue();
    const turn = await h.next();
    if (turn === null) throw new Error("no turn");
    const beat = async (id: string = runtimeId) => {
      const response = await h.post(
        "/conversation-runtime/heartbeat",
        CURRENT,
        {
          runtime_id: id,
          leases: [{ turn_id: turn.turn_id, lease_id: turn.lease_id }],
        },
      );
      return [response.status, await response.json()];
    };

    expect(await beat()).toEqual([200, { lost: [] }]);
    h.advance(CONVERSATION_TURN_BEAT_LEASE_MS - 1);
    expect(await beat()).toEqual([200, { lost: [] }]);
    expect(await beat(crypto.randomUUID())).toEqual([
      200,
      { lost: [turn.turn_id] },
    ]);
    h.advance(CONVERSATION_TURN_BEAT_LEASE_MS);
    expect(await beat()).toEqual([200, { lost: [turn.turn_id] }]);
    expect(await errorOf(await h.report(turn))).toEqual({
      status: 409,
      code: "REQUEST_EXPIRED",
    });
  });

  test("a beat names its runtime and at least one lease, and nothing else: one with no lease, an unknown field or a time of the runtime's is refused", async () => {
    const h = harness();
    await h.enqueue();
    const turn = await h.next();
    if (turn === null) throw new Error("no turn");
    const lease = { turn_id: turn.turn_id, lease_id: turn.lease_id };
    const at = new Date().toISOString();
    for (const refused of [
      { runtime_id: runtimeId, leases: [] },
      { leases: [lease] },
      { runtime_id: runtimeId, leases: [lease], unknown: true },
      { runtime_id: runtimeId, leases: [lease], at },
      { runtime_id: runtimeId, leases: [{ ...lease, at }] },
      {
        runtime_id: runtimeId,
        leases: [{ ...lease, lease_expires_at: turn.lease_expires_at }],
      },
    ]) {
      expect([
        refused,
        await errorOf(
          await h.post("/conversation-runtime/heartbeat", CURRENT, refused),
        ),
      ]).toEqual([refused, { status: 400, code: "BAD_REQUEST" }]);
    }
  });

  test("no bearer is 401, and a session worker's credential is 403 on every route", async () => {
    const h = harness();
    await h.enqueue();
    for (const path of [
      "/conversation-runtime/next-turn",
      "/conversation-runtime/turn-result",
      "/conversation-runtime/heartbeat",
      "/conversation-runtime/read-tool",
      "/conversation-runtime/decision-tool",
      "/conversation-runtime/follow-up-tool",
      "/conversation-runtime/wait-tool",
      "/conversation-runtime/scheduled-work-tool",
      "/conversation-runtime/handoff-tool",
    ]) {
      expect(await errorOf(await h.post(path, null, {}))).toEqual({
        status: 401,
        code: "UNAUTHORIZED",
      });
      expect(
        await errorOf(await h.post(path, WORKER, { runtime_id: runtimeId })),
      ).toEqual({
        status: 403,
        code: "FORBIDDEN",
      });
    }
    // Nothing was handed out to the refused callers.
    expect((await h.next())?.turn_id).toBeDefined();
    expect(h.readCalls).toEqual([]);
    expect(h.decideCalls).toEqual([]);
    expect(h.followUpCalls).toEqual([]);
    expect(h.waitCalls).toEqual([]);
    expect(h.workCalls).toEqual([]);
    expect(h.handoffCalls).toEqual([]);
  });

  test("a follow-up tool call carries its lease and arguments the follow-ups contract takes; the service's verdict on the turn is its status", async () => {
    const h = harness();
    const call = {
      runtime_id: runtimeId,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
      args: { action: "set", after_minutes: 90, note: "Check the review." },
    };
    const setOne = (body: unknown) =>
      h.post("/conversation-runtime/follow-up-tool", CURRENT, body);

    const dueAt = new Date().toISOString();
    h.answerFollowUps({ outcome: "set", due_at: dueAt, replaced_note: null });
    const set = await setOne(call);
    expect([set.status, await set.json()]).toEqual([
      200,
      { outcome: "set", due_at: dueAt, replaced_note: null },
    ]);
    expect(h.followUpCalls).toEqual([
      {
        runtimeId: call.runtime_id,
        token: CURRENT_TOKEN,
        turnId: call.turn_id,
        leaseId: call.lease_id,
        args: call.args,
      },
    ]);
    for (const answer of [
      { outcome: "cancelled" },
      { outcome: "none_set" },
      { outcome: "refused", reason: "thread_quiet" },
    ] as const) {
      h.answerFollowUps(answer);
      const answered = await setOne({ ...call, args: { action: "cancel" } });
      expect([answered.status, await answered.json()]).toMatchObject([
        200,
        answer,
      ]);
    }

    // Arguments the follow-ups contract does not take are a bad request,
    // and the service never sees them.
    for (const args of [
      { action: "set", after_minutes: 0, note: "x" },
      { action: "set", after_minutes: 10, note: "" },
      { action: "set", after_minutes: 10 },
      { action: "cancel", note: "x" },
      { action: "snooze" },
    ]) {
      expect((await errorOf(await setOne({ ...call, args }))).status).toBe(400);
    }
    expect((await errorOf(await setOne({ ...call, tool: "x" }))).status).toBe(
      400,
    );
    expect(
      (
        await errorOf(
          await setOne({
            runtime_id: call.runtime_id,
            turn_id: call.turn_id,
            args: call.args,
          }),
        )
      ).status,
    ).toBe(400);
    expect(h.followUpCalls).toHaveLength(4);

    for (const [outcome, status, code] of [
      ["unknown_turn", 404, "NOT_FOUND"],
      ["not_holder", 403, "FORBIDDEN"],
      ["lease_expired", 409, "REQUEST_EXPIRED"],
    ] as const) {
      h.answerFollowUps({ outcome });
      expect(await errorOf(await setOne(call))).toEqual({ status, code });
    }
  });

  test("a wait tool call carries its lease and arguments the waits contract takes; the service's verdict on the turn is its status", async () => {
    const h = harness();
    const call = {
      runtime_id: runtimeId,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
      args: {
        action: "wait",
        for: "pr_checks",
        pull_request_number: 12,
        note: "say how the checks went",
      },
    };
    const wait = (body: unknown) =>
      h.post("/conversation-runtime/wait-tool", CURRENT, body);
    for (const answer of [
      { outcome: "waiting", until: new Date().toISOString() },
      { outcome: "already_happened", facts: { failed_count: 0 } },
      { outcome: "refused", reason: "not_readable" },
    ] as const) {
      h.answerWaits(answer);
      const answered = await wait(call);
      expect([answered.status, await answered.json()]).toMatchObject([
        200,
        answer,
      ]);
    }
    expect(h.waitCalls).toHaveLength(3);
    expect(h.waitCalls[0]).toEqual({
      runtimeId: call.runtime_id,
      token: CURRENT_TOKEN,
      turnId: call.turn_id,
      leaseId: call.lease_id,
      args: call.args,
    });
    for (const args of [
      { ...call.args, note: undefined },
      // A reply is of no pull request.
      { ...call.args, for: "slack_reply" },
      { ...call.args, pull_request_number: undefined },
      { ...call.args, repository: "https://github.com/acme/api" },
    ]) {
      expect((await errorOf(await wait({ ...call, args }))).status).toBe(400);
    }
    expect(h.waitCalls).toHaveLength(3);
    for (const [outcome, status, code] of [
      ["unknown_turn", 404, "NOT_FOUND"],
      ["not_holder", 403, "FORBIDDEN"],
      ["lease_expired", 409, "REQUEST_EXPIRED"],
    ] as const) {
      h.answerWaits({ outcome });
      expect(await errorOf(await wait(call))).toEqual({ status, code });
    }
  });

  test("a scheduled work tool call carries its lease and arguments its contract takes; the service's verdict on the turn is its status", async () => {
    const h = harness();
    const call = {
      runtime_id: runtimeId,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
      args: { action: "stop", id: crypto.randomUUID() },
    };
    const ask = (body: unknown) =>
      h.post("/conversation-runtime/scheduled-work-tool", CURRENT, body);
    for (const answer of [
      { outcome: "listed", text: "{}" },
      { outcome: "stopped" },
      { outcome: "asked" },
      { outcome: "refused", reason: "no_right" },
    ] as const) {
      h.answerWork(answer);
      const answered = await ask(call);
      expect([answered.status, await answered.json()]).toMatchObject([
        200,
        answer,
      ]);
    }
    expect(h.workCalls).toHaveLength(4);
    expect(h.workCalls[0]).toEqual({
      runtimeId: call.runtime_id,
      token: CURRENT_TOKEN,
      turnId: call.turn_id,
      leaseId: call.lease_id,
      args: call.args,
    });
    for (const args of [
      { action: "stop" },
      { action: "resume", id: "the weekly one" },
      { action: "list", id: call.args.id },
      { action: "delete", id: call.args.id },
    ]) {
      expect((await errorOf(await ask({ ...call, args }))).status).toBe(400);
    }
    expect(h.workCalls).toHaveLength(4);
    h.answerWork({ outcome: "lease_expired" });
    expect(await errorOf(await ask(call))).toEqual({
      status: 409,
      code: "REQUEST_EXPIRED",
    });
  });

  test("a call of a tool that hands work on carries its lease, the tool and arguments the tool itself judges; the service's verdict on the turn is its status", async () => {
    const h = harness();
    const call = {
      runtime_id: runtimeId,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
      tool: "hand_work",
      args: { anything: ["the tool", "says what is wrong"] },
    };
    const hand = (body: unknown) =>
      h.post("/conversation-runtime/handoff-tool", CURRENT, body);
    for (const answer of [
      { outcome: "answered", text: "Handed over.", is_error: false },
      { outcome: "answered", text: "No such agent.", is_error: true },
      { outcome: "refused", reason: "tool_not_allowed" },
    ] as const) {
      h.answerHandoffs(answer);
      const answered = await hand(call);
      expect([answered.status, await answered.json()]).toMatchObject([
        200,
        answer,
      ]);
    }
    expect(h.handoffCalls).toHaveLength(3);
    expect(h.handoffCalls[0]).toEqual({
      runtimeId: call.runtime_id,
      token: CURRENT_TOKEN,
      turnId: call.turn_id,
      leaseId: call.lease_id,
      tool: call.tool,
      args: call.args,
      requestId: expect.any(String),
    });
    for (const [outcome, status, code] of [
      ["unknown_turn", 404, "NOT_FOUND"],
      ["not_holder", 403, "FORBIDDEN"],
      ["lease_expired", 409, "REQUEST_EXPIRED"],
    ] as const) {
      h.answerHandoffs({ outcome });
      expect(await errorOf(await hand(call))).toEqual({ status, code });
    }
  });

  test("a control host built without the follow-up, the wait, the scheduled work or the handoff tools refuses them and sets nothing", async () => {
    const h = harness({ settingTools: false });
    for (const [path, call] of [
      ["follow-up-tool", { args: { action: "cancel" } }],
      [
        "wait-tool",
        {
          args: { action: "cancel", for: "pr_checks", pull_request_number: 12 },
        },
      ],
      ["scheduled-work-tool", { args: { action: "list" } }],
      ["handoff-tool", { tool: "hand_work", args: {} }],
    ] as const) {
      const answered = await h.post(`/conversation-runtime/${path}`, CURRENT, {
        runtime_id: runtimeId,
        turn_id: crypto.randomUUID(),
        lease_id: crypto.randomUUID(),
        ...call,
      });
      expect([answered.status, await answered.json()]).toMatchObject([
        200,
        {
          outcome: "refused",
          reason: "tool_not_allowed",
          error: { code: "tool_not_in_turn", next: "stop" },
        },
      ]);
    }
  });

  test("a decision tool call carries one decision of a listed tool, in its shape; the service's verdict on the turn is its status", async () => {
    const h = harness();
    const call = {
      runtime_id: runtimeId,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
      decision: { tool: "reply", body: "Here it is.", reason: "asked" },
    };
    const decide = (body: unknown) =>
      h.post("/conversation-runtime/decision-tool", CURRENT, body);

    const answered = await decide(call);
    expect([answered.status, await answered.json()]).toEqual([
      200,
      { outcome: "accepted" },
    ]);
    expect(h.decideCalls).toEqual([
      {
        runtimeId: call.runtime_id,
        token: CURRENT_TOKEN,
        turnId: call.turn_id,
        leaseId: call.lease_id,
        decision: call.decision,
      },
    ]);
    h.answerDecisions({ outcome: "refused", reason: "tool_not_allowed" });
    const refused = await decide({
      ...call,
      decision: {
        tool: "spawn_task",
        goal: "write the report",
        done_when: "the report is posted",
        reason: "needs work",
      },
    });
    expect([refused.status, await refused.json()]).toMatchObject([
      200,
      {
        outcome: "refused",
        reason: "tool_not_allowed",
        error: { code: "tool_not_in_turn" },
      },
    ]);

    // Another tool, a field another tool takes, none of reason, or a bad task id.
    for (const decision of [
      { tool: "post_message", body: "x", reason: "r" },
      { tool: "reply", body: "x", reason: "r", channel: "C0OTHER" },
      { tool: "no_reply", reason: "r", body: "x" },
      { tool: "no_reply" },
      { tool: "reply", body: "", reason: "r" },
      { tool: "route_to_task", task_id: "task-1", reason: "r" },
    ]) {
      expect((await errorOf(await decide({ ...call, decision }))).status).toBe(
        400,
      );
    }
    expect(h.decideCalls).toHaveLength(2);

    for (const [outcome, status, code] of [
      ["unknown_turn", 404, "NOT_FOUND"],
      ["not_holder", 403, "FORBIDDEN"],
      ["lease_expired", 409, "REQUEST_EXPIRED"],
    ] as const) {
      h.answerDecisions({ outcome });
      expect(await errorOf(await decide(call))).toEqual({ status, code });
    }
  });

  test("a read tool call names one listed tool and nothing else; the service's verdict on the turn is its status", async () => {
    const h = harness();
    const call = {
      runtime_id: runtimeId,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
      tool: "read_thread",
    };
    const read = (body: unknown) =>
      h.post("/conversation-runtime/read-tool", CURRENT, body);

    const answered = await read(call);
    expect([answered.status, await answered.json()]).toEqual([
      200,
      { outcome: "read", text: "{}" },
    ]);
    expect(h.readCalls).toEqual([
      {
        runtimeId: call.runtime_id,
        token: CURRENT_TOKEN,
        turnId: call.turn_id,
        leaseId: call.lease_id,
        tool: "read_thread",
      },
    ]);

    h.answerReads({ outcome: "refused", reason: "thread_read_limit" });
    const refused = await read(call);
    expect([refused.status, await refused.json()]).toMatchObject([
      200,
      {
        outcome: "refused",
        reason: "thread_read_limit",
        error: { code: "thread_reads_used" },
      },
    ]);

    // A tool off the list, or anything the call adds, is refused before the service.
    for (const body of [
      { ...call, tool: "read_file" },
      { ...call, tool: "mcp__conversation__read_thread" },
      { ...call, arguments: { channel: "C0OTHER" } },
      { ...call, thread_ts: "1700000000.000100" },
      { ...call, args: { post: "1700000000.000100" } },
      { ...call, tool: "read_turns", args: { post: "1700000000.000100" } },
    ]) {
      expect((await errorOf(await read(body))).status).toBe(400);
    }
    expect(h.readCalls).toHaveLength(2);
    const args = { post: "1700000000.000100", from: 2_000 };
    await read({ ...call, args });
    expect(h.readCalls.at(-1)).toMatchObject({ tool: "read_thread", args });

    for (const [outcome, status, code] of [
      ["unknown_turn", 404, "NOT_FOUND"],
      ["not_holder", 403, "FORBIDDEN"],
      ["lease_expired", 409, "REQUEST_EXPIRED"],
    ] as const) {
      h.answerReads({ outcome });
      expect(await errorOf(await read(call))).toEqual({ status, code });
    }
  });

  test("a refusal has a `type` only for a runtime that says it reads one, on every tool's route", async () => {
    const h = harness({ settingTools: false });
    const lease = {
      runtime_id: runtimeId,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
    };
    h.answerReads({ outcome: "refused", reason: "not_found" });
    h.answerDecisions({ outcome: "refused", reason: "tool_not_allowed" });
    const calls = {
      "decision-tool": { decision: { tool: "no_reply", reason: "quiet" } },
      "read-tool": { tool: "read_channel", args: { channel: "support" } },
      "follow-up-tool": {
        args: { action: "set", after_minutes: 90, note: "Check it." },
      },
      "wait-tool": {
        args: {
          action: "wait",
          for: "pr_checks",
          pull_request_number: 12,
          note: "say how the checks went",
        },
      },
      "scheduled-work-tool": { args: { action: "list" } },
      "handoff-tool": { tool: "hand_off", args: {} },
    };
    for (const [route, call] of Object.entries(calls)) {
      const said = async (more?: Record<string, string>) => {
        const answer = await h.post(
          `/conversation-runtime/${route}`,
          CURRENT,
          { ...lease, ...call },
          more,
        );
        expect({ route, status: answer.status }).toEqual({
          route,
          status: 200,
        });
        return (await answer.json()) as { error: { type?: string } };
      };
      const { error } = await said({ [READS_ERROR_TYPE_HEADER]: "1" });
      expect(error.type).toBeString();
      const { type: _, ...untyped } = error;
      expect((await said()).error).toEqual(untyped);
    }
  });

  test("a channel read call carries its arguments to the service and its refusals back; one not of the contract's shape is refused before it", async () => {
    const h = harness();
    const read = (body: Record<string, unknown>) =>
      h.post("/conversation-runtime/read-tool", CURRENT, {
        runtime_id: runtimeId,
        turn_id: crypto.randomUUID(),
        lease_id: crypto.randomUUID(),
        ...body,
      });
    const call = {
      tool: "read_channel",
      args: { channel: "support", days: 3, before: "1765000000.000100" },
    };
    expect((await read(call)).status).toBe(200);
    expect(h.readCalls).toMatchObject([call]);
    for (const reason of [
      "not_found",
      "private_elsewhere",
      "not_in_channel",
      "outsiders_here",
      "channel_off",
      "sharing_unconfirmed",
    ] as const) {
      h.answerReads({ outcome: "refused", reason });
      expect(await (await read(call)).json()).toMatchObject({
        outcome: "refused",
        reason,
        error: { code: expect.any(String) },
      });
    }
    const served = h.readCalls.length;
    for (const args of [
      {},
      { channel: "" },
      { channel: "support", days: 0 },
      { channel: "support", days: 91 },
      { channel: "support", before: "yesterday" },
      { channel: "support", workspace_id: crypto.randomUUID() },
    ]) {
      expect((await read({ tool: "read_channel", args })).status).toBe(400);
    }
    expect(h.readCalls).toHaveLength(served);
  });

  test("a repository read call carries a served tool and its arguments to the service; a tool off the list, a foreign argument or a hidden character is refused before it", async () => {
    const h = harness();
    const call = {
      runtime_id: runtimeId,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
    };
    const read = (body: Record<string, unknown>) =>
      h.post("/conversation-runtime/read-tool", CURRENT, { ...call, ...body });
    const file = {
      tool: "read_repository_file",
      args: { repository: "web", path: "src/a.ts", from_line: 3 },
    };

    const answered = await read(file);
    expect([answered.status, await answered.json()]).toEqual([
      200,
      { outcome: "read", text: "{}" },
    ]);
    expect(h.readCalls).toEqual([
      {
        runtimeId: call.runtime_id,
        token: CURRENT_TOKEN,
        turnId: call.turn_id,
        leaseId: call.lease_id,
        tool: "read_repository_file",
        args: { repository: "web", path: "src/a.ts", from_line: 3 },
      },
    ]);

    for (const reason of [
      "tool_not_allowed",
      "channel_not_bound",
      "external_shared_channel",
      "audience_unconfirmed",
      "blocked_path",
      "repository_not_allowed",
    ] as const) {
      h.answerReads({ outcome: "refused", reason });
      const refused = await read({ tool: "list_repositories", args: {} });
      expect([refused.status, await refused.json()]).toMatchObject([
        200,
        { outcome: "refused", reason, error: { code: expect.any(String) } },
      ]);
    }

    const served = h.readCalls.length;
    for (const body of [
      {
        tool: "read_pull_request_patch",
        args: { repository: "web", number: 7 },
      },
      { tool: "read_ci_log", args: { repository: "web", run_id: 0 } },
      { tool: "toString", args: {} },
      { tool: "__proto__", args: {} },
      { tool: "read_repository_file" },
      {
        tool: "read_repository_file",
        args: { repository: "web\u0000", path: "a.ts" },
      },
      {
        tool: "read_repository_file",
        args: { repository: "web", path: "../a.ts" },
      },
      {
        tool: "read_repository_file",
        args: { repository: "web", path: "a.ts", ref: "main" },
      },
      {
        tool: "read_pull_request",
        args: { repository: "web", number: 7, path: "a.ts" },
      },
    ]) {
      expect((await errorOf(await read(body))).status).toBe(400);
    }
    expect(h.readCalls).toHaveLength(served);

    // A runtime that holds no lease of the turn reads no repository.
    for (const [outcome, status, code] of [
      ["unknown_turn", 404, "NOT_FOUND"],
      ["not_holder", 403, "FORBIDDEN"],
      ["lease_expired", 409, "REQUEST_EXPIRED"],
    ] as const) {
      h.answerReads({ outcome });
      expect(await errorOf(await read(file))).toEqual({ status, code });
    }
  });

  test("arguments the runtime's protocol lets through and the conversations contract does not take are refused before the service: 400, and nothing is served", async () => {
    const h = harness();
    const call = {
      runtime_id: runtimeId,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
    };
    for (const read of [
      // A pull request's patch is read_pull_request_files', not read_pull_request's.
      {
        tool: "read_pull_request",
        args: { repository: "web", number: 7, path: "src/a.ts" },
      },
      // A field the tool does not have.
      {
        tool: "read_repository_file",
        args: { repository: "web", path: "a.ts", ref: "main" },
      },
      { tool: "list_repositories", args: { repository: "web" } },
      // A control character in the repository id.
      {
        tool: "read_repository_file",
        args: { repository: "web\u0000", path: "a.ts" },
      },
      { tool: "read_repository_tree", args: { repository: "\u0000" } },
      // A path that climbs out, and a missing argument.
      {
        tool: "read_repository_file",
        args: { repository: "web", path: "../a.ts" },
      },
      { tool: "read_repository_file", args: { repository: "web" } },
    ]) {
      // The protocol alone takes each of them.
      expect(
        CONVERSATION_RUNTIME_ROUTES["/read-tool"].request.safeParse({
          ...call,
          ...read,
        }).success,
      ).toBe(true);
      const refused = await h.post("/conversation-runtime/read-tool", CURRENT, {
        ...call,
        ...read,
      });
      expect(await errorOf(refused)).toEqual({
        status: 400,
        code: "BAD_REQUEST",
      });
    }
    expect(h.readCalls).toEqual([]);
  });

  describe("a turn's tool calls only read", () => {
    const callFor = (tool: string, extra: Record<string, unknown> = {}) => ({
      runtime_id: runtimeId,
      turn_id: crypto.randomUUID(),
      lease_id: crypto.randomUUID(),
      tool,
      ...extra,
    });

    test("a tool an older runtime still names reaches the service, and takes no session of the turn's choosing", async () => {
      const h = harness();
      const read = (body: unknown) =>
        h.post("/conversation-runtime/read-tool", CURRENT, body);
      expect((await read(callFor("read_task_progress"))).status).toBe(200);
      expect(h.readCalls).toMatchObject([{ tool: "read_task_progress" }]);
      for (const extra of [
        { session_id: crypto.randomUUID() },
        { arguments: { task_id: crypto.randomUUID() } },
      ]) {
        expect(
          (await errorOf(await read(callFor("read_task_progress", extra))))
            .status,
        ).toBe(400);
      }
      expect(h.readCalls).toHaveLength(1);
    });

    test("a call to write a file is refused before the service", async () => {
      const h = harness();
      for (const tool of ["Write", "Edit", "write_file"]) {
        const refused = await h.post(
          "/conversation-runtime/read-tool",
          CURRENT,
          callFor(tool),
        );
        expect((await errorOf(refused)).status).toBe(400);
      }
      expect(h.readCalls).toEqual([]);
    });

    test("a call to run a command is refused before the service", async () => {
      const h = harness();
      for (const tool of ["Bash", "run_command"]) {
        const refused = await h.post(
          "/conversation-runtime/read-tool",
          CURRENT,
          callFor(tool),
        );
        expect((await errorOf(refused)).status).toBe(400);
      }
      expect(h.readCalls).toEqual([]);
    });
  });

  test("the runtime's bearer is 403 on every session worker route and on any other internal path, before any credential lookup", async () => {
    const h = harness();
    for (const path of Object.keys(WORKER_PROTOCOL_ROUTES)) {
      for (const token of [CURRENT, OTHER]) {
        expect({
          path,
          ...(await errorOf(await h.post(`/worker${path}`, token, {}))),
        }).toEqual({ path, status: 403, code: "FORBIDDEN" });
      }
    }
    for (const path of [
      "/conversation-runtime",
      "/conversation-runtime/turns",
      "/elsewhere",
    ]) {
      expect(await errorOf(await h.post(path, CURRENT, {}))).toEqual({
        status: 403,
        code: "FORBIDDEN",
      });
    }
    const extension = await h.post(
      "/worker/attempts/a/extensions/d",
      CURRENT,
      {},
    );
    expect(extension.status).toBe(403);
    // The worker gateway was never asked to resolve the runtime's bearer.
    expect(h.authenticated).toEqual([]);
    // A session worker's own credential still reaches its routes.
    expect((await h.post("/worker/heartbeat", WORKER, {})).status).not.toBe(
      403,
    );
    expect(h.authenticated).toEqual([WORKER]);
  });

  describe("a turn whose answer never reached the runtime, its connection cut", () => {
    const FIRST = CONVERSATION_TURN_FIRST_BEAT_LEASE_MS;
    const expired = { outcome: "failed", reason: "lease_expired" } as const;

    /** A poll through a proxy that goes while the answer passes it. */
    async function cutPoll(h: ReturnType<typeof harness>, takes?: string[]) {
      const proxy = serveThroughCuttingProxy(h.app.fetch);
      try {
        const url = `${proxy.url}/internal/conversation-runtime/next-turn`;
        const read = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${CURRENT}`,
          },
          body: JSON.stringify({
            runtime_id: runtimeId,
            ...(takes === undefined ? {} : { takes }),
          }),
        })
          .then((response) => response.json())
          .catch(() => "cut");
        expect(read).toBe("cut");
      } finally {
        await proxy.stop();
      }
    }

    test("ends in 10 s for a runtime that beats for a turn as it takes it: and is handed out no more", async () => {
      expect(FIRST).toBe(10_000);
      const h = harness();
      const lost = await h.enqueue();
      await cutPoll(h, ["beats_at_once"]);
      expect(await h.outcome(lost)).toBe("pending");
      expect(await h.next()).toBeNull();

      h.advance(FIRST - 1);
      expect(await h.outcome(lost)).toBe("pending");
      h.advance(1);
      expect(await h.outcome(lost)).toEqual(expired);
      expect(await h.next()).toBeNull();
    });

    test("holds its whole lease for a runtime that does not say it beats at once, as before", async () => {
      const h = harness();
      const lost = await h.enqueue();
      await cutPoll(h);
      h.advance(CONVERSATION_TURN_LEASE_MS - 1);
      expect(await h.outcome(lost)).toBe("pending");
      h.advance(1);
      expect(await h.outcome(lost)).toEqual(expired);
    });
  });

  test("a waiting poll is stopped when its caller leaves, as when the API stops", async () => {
    for (const by of ["caller", "api"] as const) {
      const stops: AbortSignal[] = [];
      const turns = {
        async nextTurn(input: { stop?: AbortSignal }) {
          const stop = input.stop;
          if (stop === undefined) throw new Error("no stop");
          stops.push(stop);
          await new Promise((resolve) =>
            stop.addEventListener("abort", resolve, { once: true }),
          );
          return null;
        },
      } as unknown as ConversationRuntimeTurns;
      const api = new AbortController();
      const app = createApiApp({
        registerInternalRoutes: (router) =>
          registerConversationRuntimeRoutes(router, {
            turns,
            readTools: {
              call: async () => ({ outcome: "read", text: "{}" }),
              decide: async () => ({ outcome: "accepted" }),
            },
            runtimeTokenOf: enrolledRuntimeTokenOf([CURRENT]),
            stop: api.signal,
          }),
      });
      const caller = new AbortController();
      const answered = Promise.resolve(
        app.request("/internal/conversation-runtime/next-turn", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${CURRENT}`,
          },
          body: JSON.stringify({ runtime_id: runtimeId, wait_ms: 20_000 }),
          signal: caller.signal,
        }),
      ).catch(() => null);
      while (stops.length === 0) await Bun.sleep(1);
      expect(stops[0]?.aborted).toBe(false);
      (by === "caller" ? caller : api).abort();
      await Promise.race([answered, Bun.sleep(1_000)]);
      expect({ by, stopped: stops[0]?.aborted }).toEqual({ by, stopped: true });
    }
  });
});
