import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_TURN_TEXT_MAX,
  clientMessageIdSchema,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  MODEL_OF_FAMILY,
  parseUserId,
  TURN_MAX_REQUEST_BYTES,
  TURN_MAX_TOKENS,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { agentBudgetStands } from "@werft-ai/db/testing/agent-budget";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import {
  type ConversationCalls,
  conversationCallGates,
  createConversationCalls,
  createMemoryConversationTurnQueue,
  createWorkerGateway,
  type EnqueueConversationTurn,
  meteredCallReserve,
  personTurnToolDefinitions,
  priceProviderUsage,
  type QueuedConversationTurn,
  type WebInputTurnRequest,
  type WebInputTurnRetryRequests,
  type WebInputTurnStart,
  type WorkerUnitOfWork,
} from "@werft-ai/platform";
import { testConnection } from "@werft-ai/platform/testing/catalog";
import { acceptAllCheckpoints } from "@werft-ai/platform/testing/checkpoints";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createWebInputConversationTurns } from "./conversation-runtime.ts";

const MODEL = "claude-haiku-5";
const PERMIT = `wct_${crypto.randomUUID()}`;
const release = {
  id: "release-1",
  connection_id: "anthropic",
  runtime_config_snapshot: { model: MODEL },
};
const catalog = {
  connections: {
    anthropic: {
      provider: { kind: "anthropic", endpoint: "https://api.anthropic.com" },
      models: [MODEL],
    },
  },
} as never;

const request = (
  overrides: Partial<WebInputTurnRequest> = {},
): WebInputTurnRequest => ({
  workspaceId: randomUUID(),
  agentId: randomUUID(),
  conversationId: conversationIdSchema.parse(randomUUID()),
  conversationKind: "dm",
  topicId: conversationTopicIdSchema.parse(randomUUID()),
  inputId: conversationInputIdSchema.parse(randomUUID()),
  requesterUserId: parseUserId(randomUUID()),
  text: "what is the deploy setting?",
  ...overrides,
});

/** The start over doubles: what it asked to write, end and queue. */
function doubles(
  options: {
    activeRelease?: unknown;
    managingTeam?: null;
    queued?: "queued" | "duplicate" | "ended" | Error;
    webRequest?: Awaited<ReturnType<WebInputTurnRetryRequests["webRequestOf"]>>;
    webRequeue?: Awaited<ReturnType<WebInputTurnRetryRequests["webRequeueOf"]>>;
    place?: "dm" | "team";
  } = {},
) {
  const issued: unknown[] = [];
  const ended: string[] = [];
  const queued: [QueuedConversationTurn, EnqueueConversationTurn][] = [];
  const turns = createWebInputConversationTurns({
    ...("webRequest" in options || "webRequeue" in options
      ? {
          retries: {
            webRequestOf: async () => options.webRequest ?? null,
            webRequeueOf: async () => options.webRequeue ?? null,
            requesterRefusal: async () => null,
          },
        }
      : {}),
    calls: {
      async issueWebInputTurn(input) {
        issued.push(input);
        return {
          outcome: "issued",
          token: PERMIT,
          expiresAt: new Date(Date.now() + 180_000),
          place: options.place ?? "dm",
        };
      },
      async endTurn(turnId) {
        ended.push(turnId);
        return {
          ended: "recorded",
          state: "no_decision",
          refusal: null,
          limit: null,
        };
      },
    } as Pick<ConversationCalls, "issueWebInputTurn" | "endTurn">,
    queue: {
      async enqueue(turn, entry) {
        queued.push([turn, entry]);
        const answer = options.queued ?? "queued";
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
    agents: {
      get: async () => ({
        agent: {
          status: "active",
          dm_enabled: true,
          managing_team_id: options.managingTeam,
        },
        active_settings:
          "activeRelease" in options ? options.activeRelease : release,
      }),
    } as never,
    rollouts: { rolloutOf: async () => "on" },
    catalog,
    runtimeKinds: ["claude_agent_sdk"],
    now: () => new Date("2026-12-07T00:00:00.000Z"),
  });
  return { turns, issued, ended, queued };
}

describe("a web input's turn start", () => {
  test("a web input's turn is queued as called under its input id, attempt 1, for the person, with the decisions of a person's DM, and may name the task's files", async () => {
    const d = doubles();
    const asked = request();
    const started = await d.turns.start(asked);
    expect(started).toMatchObject({ outcome: "queued" });
    expect(d.issued).toMatchObject([
      {
        requesterUserId: asked.requesterUserId,
        inputId: asked.inputId,
        releaseId: release.id,
        connectionId: "anthropic",
        model: MODEL,
      },
    ]);
    const [turn, entry] = d.queued[0] ?? [];
    expect(turn).toMatchObject({
      turn_id: started.outcome === "queued" ? started.turnId : "",
      scope: {
        workspace_id: asked.workspaceId,
        agent_id: asked.agentId,
        conversation_id: asked.conversationId,
        topic_id: asked.topicId,
      },
      provider: { auth: { kind: "egress_token", token: PERMIT } },
      input: { id: asked.inputId, text: asked.text },
      decision_tools: ["reply", "route_to_task", "spawn_task", "no_reply"],
      tasks_read_files: true,
    });
    // Work starts from the message as it is; nothing is shown first.
    expect(turn).not.toHaveProperty("draft_unclear_tasks");
    expect(entry).toEqual({
      inputId: asked.inputId,
      attempt: 1,
      priorityClass: "called",
      requester: { kind: "user", id: asked.requesterUserId },
      // A person's post: 2 min for a runtime, as a mention's.
      takeBy: new Date("2026-12-07T00:02:00.000Z"),
      now: new Date("2026-12-07T00:00:00.000Z"),
    });
    expect(d.ended).toEqual([]);
  });

  test("a one-to-one turn says that its tasks keep a time, and any agent's but the assistant's is told how a person makes a task of their own", async () => {
    for (const [d, newWork] of [
      [doubles(), true],
      [doubles({ managingTeam: null }), false],
    ] as const) {
      await d.turns.start(request());
      const [turn] = d.queued[0] ?? [];
      expect(turn?.tasks_keep_times).toBe(true);
      for (const tool of personTurnToolDefinitions(newWork)) {
        expect(turn?.handoff_tools).toContainEqual(tool);
      }
    }
  });

  test("[보안] a turn of a team's talk carries none of what one person may read or change", async () => {
    const given = async (place: "dm" | "team") => {
      const d = doubles({ place });
      await d.turns.start(request());
      const turn = d.queued[0]?.[0];
      return [
        turn?.channel_read_tools,
        turn?.handoff_tools?.map(({ name }) => name),
      ];
    };
    expect(await given("dm")).toEqual([
      ["read_channel"],
      ["read_earlier_talk", "scheduled_work", "stop_work"],
    ]);
    expect(await given("team")).toEqual([undefined, undefined]);
  });

  test("a person waits for an answer one to one; a team's talk is also people's own, so none is promised there", async () => {
    for (const [place, expected] of [
      ["dm", true],
      ["team", undefined],
    ] as const) {
      const d = doubles({ place });
      await d.turns.start(request());
      expect(d.queued[0]?.[0].answer_expected).toBe(expected);
    }
  });

  test("too long, no active release, a connection gone or a runtime this build does not run: nothing is written", async () => {
    const cases: [ReturnType<typeof doubles>, WebInputTurnRequest, string][] = [
      [
        doubles(),
        request({ text: "x".repeat(CONVERSATION_TURN_TEXT_MAX + 1) }),
        "too_long",
      ],
      [doubles({ activeRelease: null }), request(), "no_active_release"],
      [
        doubles({ activeRelease: { ...release, connection_id: "gone" } }),
        request(),
        "connection_unavailable",
      ],
      [
        doubles({
          activeRelease: {
            ...release,
            runtime_config_snapshot: {
              model: MODEL,
              runtime: { kind: "codex_app_server", version: "0.9.0" },
            },
          },
        }),
        request(),
        "connection_unavailable",
      ],
    ];
    for (const [d, asked, outcome] of cases) {
      expect(await d.turns.start(asked)).toEqual({ outcome } as never);
      expect(d.issued).toEqual([]);
      expect(d.queued).toEqual([]);
    }
  });

  test("a queue that holds the input's attempt already: the permit is ended and the start is a duplicate", async () => {
    const d = doubles({ queued: "duplicate" });
    expect(await d.turns.start(request())).toEqual({ outcome: "duplicate" });
    expect(d.ended).toHaveLength(1);
    // Ended before it was queued, by the rollout going down meanwhile.
    const lowered = doubles({ queued: "ended" });
    expect(await lowered.turns.start(request())).toEqual({
      outcome: "rollout_off",
    });
  });

  test("a queue that throws leaves the turn running, unqueued, for the turn-ending pass to queue again", async () => {
    const failing = doubles({ queued: new Error("queue down") });
    await expect(failing.turns.start(request())).rejects.toThrow("queue down");
    expect(failing.ended).toEqual([]);
  });

  test("a web try its writer never queued is queued again as the same turn under its own attempt, its permit under a new token", async () => {
    const asked = request();
    const d = doubles({ webRequeue: { ...asked, attempt: 2 } });
    const turnId = conversationTurnIdSchema.parse(randomUUID());

    expect(await d.turns.requeue(turnId)).toEqual({
      outcome: "queued",
      turnId,
    });
    expect(d.issued).toEqual([
      expect.objectContaining({
        turnId,
        inputId: asked.inputId,
        requeue: true,
      }),
    ]);
    expect(d.queued).toEqual([
      [
        expect.objectContaining({ turn_id: turnId }),
        expect.objectContaining({ inputId: asked.inputId, attempt: 2 }),
      ],
    ]);
  });

  test("a web try with no text kept, or its rollout not on, is not queued again", async () => {
    for (const [webRequeue, outcome] of [
      [null, "input_gone"],
      ["off", "rollout_off"],
    ] as const) {
      const d = doubles({ webRequeue });
      const turnId = conversationTurnIdSchema.parse(randomUUID());

      expect(await d.turns.requeue(turnId)).toEqual({ outcome });
      expect([outcome, d.issued, d.queued]).toEqual([outcome, [], []]);
    }
  });

  test("a web turn's next try is queued as called under its input id, the next attempt, a runtime input id of its own", async () => {
    const asked = request();
    const d = doubles({ webRequest: { ...asked, attempt: 1 } });
    const followed = conversationTurnIdSchema.parse(randomUUID());
    const steps: string[] = [];
    const started = await d.turns.retry(followed, async () => {
      // Written, not queued yet.
      steps.push(
        `queuing after ${d.issued.length} issued, ${d.queued.length} queued`,
      );
    });
    expect(started).toMatchObject({ outcome: "queued" });
    expect(steps).toEqual(["queuing after 1 issued, 0 queued"]);
    expect(d.issued).toMatchObject([
      { inputId: asked.inputId, retryOf: followed },
    ]);
    const [turn, entry] = d.queued[0] ?? [];
    expect(entry).toMatchObject({
      inputId: asked.inputId,
      attempt: 2,
      priorityClass: "called",
      requester: { kind: "user", id: asked.requesterUserId },
    });
    // The engine skips a message id it has seen: the next try's is new.
    expect(turn?.input.text).toBe(asked.text);
    expect(turn?.input.id).not.toBe(asked.inputId);
    expect(turn?.decision_tools).toEqual([
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
    ]);
    expect(turn?.channel_read_tools).toEqual(["read_channel"]);
    expect(turn).not.toHaveProperty("repository_read_tools");
  });

  test("a web turn not the newest try, its rollout not on, its input gone or no store to read it: no next try is written", async () => {
    for (const [webRequest, outcome] of [
      ["moved", "duplicate"],
      ["off", "rollout_off"],
      [null, "input_gone"],
    ] as const) {
      const d = doubles({ webRequest });
      expect(
        await d.turns.retry(
          conversationTurnIdSchema.parse(randomUUID()),
          async () => {},
        ),
      ).toEqual({ outcome });
      expect(d.issued).toEqual([]);
      expect(d.queued).toEqual([]);
    }
    const unread = doubles();
    expect(
      await unread.turns.retry(
        conversationTurnIdSchema.parse(randomUUID()),
        async () => {},
      ),
    ).toEqual({ outcome: "input_gone" });
  });
});

describe("a web input's turn start over the store", () => {
  let client: PGlite;
  let db: schema.Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    // Only the rows the start reads; foreign keys are not what is under test.
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema: tables }) as unknown as schema.Database;
  });

  afterAll(async () => {
    await client.close();
  });

  async function world(rollout: string, status: string, dmEnabled = true) {
    const workspaceId = randomUUID();
    const agentId = randomUUID();
    const teamId = randomUUID();
    await client.query(
      "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, $3)",
      [teamId, workspaceId, `team-${teamId}`],
    );
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: teamId,
      slug: `agent-${agentId}`,
      name: "agent",
      conversationRollout: rollout as "on",
      status,
      dmEnabled,
    });
    const userId = parseUserId(randomUUID());
    await client.query(
      `INSERT INTO users (id, email, password_hash, display_name)
       VALUES ($1, $2, 'argon2id$placeholder', 'member')`,
      [userId, `${userId}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, 'member')",
      [workspaceId, userId],
    );
    const conversationId = conversationIdSchema.parse(randomUUID());
    await client.query(
      `INSERT INTO conversations (id, workspace_id, agent_id, kind, person_user_id)
       VALUES ($1, $2, $3, 'dm', $4)`,
      [conversationId, workspaceId, agentId, userId],
    );
    const taken = await schema
      .createPostgresConversationInputStore(db)
      .takeWebInput({
        workspaceId,
        agentId,
        requesterUserId: userId,
        conversationId,
        topicId: null,
        clientMessageId: clientMessageIdSchema.parse(`msg-${randomUUID()}`),
        body: "what is the deploy setting?",
      });
    if (taken.outcome !== "taken") throw new Error(taken.outcome);
    return {
      workspaceId,
      agentId,
      conversationId,
      conversationKind: "dm" as const,
      topicId: taken.receipt.topicId,
      inputId: taken.receipt.inputId,
      requesterUserId: userId,
      text: "what is the deploy setting?",
    };
  }

  async function m2Turns(agentId: string) {
    return (
      await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM conversation_turns WHERE agent_id = $1 AND origin = 'm2'",
        [agentId],
      )
    ).rows[0]?.n;
  }

  /** The input's turn by an agent on `named`, and what its first model call is told. */
  async function firstCall(asked: WebInputTurnRequest, named: string) {
    const connections = {
      anthropic: testConnection({ models: [named], network: "public" }),
    };
    const queued: QueuedConversationTurn[] = [];
    const store = schema.createPostgresConversationCalls(db);
    const turns = createWebInputConversationTurns({
      calls: createConversationCalls({ store, catalog: { connections } }),
      queue: {
        async enqueue(turn) {
          queued.push(turn);
          return "queued";
        },
      },
      agents: {
        get: async () => ({
          agent: { status: "active", dm_enabled: true },
          active_settings: {
            ...release,
            runtime_config_snapshot: { model: named },
          },
        }),
      } as never,
      rollouts: { rolloutOf: (place) => schema.rolloutOf(db, place) },
      catalog: { connections },
      runtimeKinds: ["claude_agent_sdk"],
    });
    expect(await turns.start(asked)).toMatchObject({ outcome: "queued" });
    const [turn] = queued;

    const gateway = createWorkerGateway({
      work: {} as WorkerUnitOfWork,
      catalog: { connections, repositories: {} },
      checkpoints: acceptAllCheckpoints,
      meteredCalls: conversationCallGates(store),
      settingsCaughtUp: async () => {},
      options: {
        sessionBudget: { costUsd: 1_000, tokens: null },
        leaseTtlMs: 30_000,
      },
    });
    const { auth } = turn?.provider ?? {};
    if (auth?.kind !== "egress_token") throw new Error("no permit");
    const exchangeId = randomUUID();
    const answer = await gateway.authorizeMeteredCallEgress({
      token: auth.token,
      exchange_id: exchangeId,
    });
    return { turn, gateway, exchangeId, answer };
  }

  test("a budget of what one call may cost lets none through, and a little more lets it through", async () => {
    const model = MODEL_OF_FAMILY.haiku as string;
    const { costUsd: call } = meteredCallReserve({
      model,
      maxTokens: TURN_MAX_TOKENS,
      maxRequestBytes: TURN_MAX_REQUEST_BYTES,
    });
    expect(call).toBeGreaterThan(0);
    for (const [limitUsd, lets] of [
      [call, false],
      [call + 0.01, true],
    ] as const) {
      const asked = await world("on", "active");
      await client.query(
        "UPDATE budget_limits SET cost_usd = $1 WHERE subject_id = $2",
        [limitUsd, asked.agentId],
      );
      const { answer } = await firstCall(asked, model);
      expect(answer !== null && "call_id" in answer, `${limitUsd}`).toBe(lets);
    }
  });

  test.each(Object.entries(MODEL_OF_FAMILY))(
    "a turn of an agent on %s is granted, reserved and settled as %s, out of its budget",
    async (family, model) => {
      const asked = await world("on", "active");
      await agentBudgetStands(db, asked, "nearly", 1_000);
      const {
        turn,
        gateway,
        exchangeId,
        answer: granted,
      } = await firstCall(asked, family);
      expect(turn?.model).toBe(model);
      if (granted === null || !("call_id" in granted)) {
        throw new Error(`not granted: ${JSON.stringify(granted)}`);
      }
      expect(granted.request_limits.model).toBe(model);

      const usage = {
        model,
        inputTokens: 1_000,
        outputTokens: 1_000,
        cacheCreationInputTokens: 0,
        cacheCreation1hInputTokens: 0,
        cacheReadInputTokens: 0,
        speed: "standard",
        inferenceGeo: "global",
        webSearchRequests: 0,
        webFetchRequests: 0,
        codeExecutionRequests: 0,
        estimated: false,
      };
      const { costUsd } = priceProviderUsage(usage);
      expect(costUsd).toBeGreaterThan(0);
      const spent = async () =>
        (await schema.readAgentBudget(db, asked.workspaceId, asked.agentId))
          ?.usage.costUsd;
      const before = await spent();
      expect(before?.reserved).toBeGreaterThan(0);
      expect(
        await gateway.recordMeteredCallUsage({
          callId: granted.call_id,
          exchangeId,
          usage,
        }),
      ).toEqual({ costUsd, pricedBy: "table" });
      const after = await spent();
      expect(after?.reserved).toBe(0);
      expect((after?.spent ?? 0) - (before?.spent ?? 0)).toBeCloseTo(
        costUsd,
        6,
      );
    },
  );

  test("every cell of rollout, agent status, one-to-one setting, release, connection and an earlier turn starts a turn only when all allow it", async () => {
    const ROLLOUTS = ["off", "shadow", "on"] as const;
    const STATUSES = ["active", "paused", "archived"] as const;
    let cells = 0;
    for (const rollout of ROLLOUTS) {
      for (const status of STATUSES) {
        for (const dmEnabled of [true, false]) {
          for (const hasRelease of [true, false]) {
            for (const connected of [true, false]) {
              for (const earlier of [false, true]) {
                cells += 1;
                const name = `${rollout} × ${status} × dm ${dmEnabled} × release ${hasRelease} × connection ${connected} × earlier ${earlier}`;
                const asked = await world(rollout, status, dmEnabled);
                if (earlier) {
                  await client.query(
                    `INSERT INTO conversation_turns (id, workspace_id, agent_id,
                     conversation_id, topic_id, origin, state, requester_kind,
                     requester_id, sources)
                   VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'user', $6, $7)`,
                    [
                      randomUUID(),
                      asked.workspaceId,
                      asked.agentId,
                      asked.conversationId,
                      asked.topicId,
                      asked.requesterUserId,
                      JSON.stringify({
                        direct: [{ input_id: asked.inputId }],
                        inherited: [],
                      }),
                    ],
                  );
                }
                const queue = createMemoryConversationTurnQueue();
                const entries: EnqueueConversationTurn[] = [];
                const turns = createWebInputConversationTurns({
                  calls: createConversationCalls({
                    store: schema.createPostgresConversationCalls(db),
                    catalog,
                  }),
                  queue: {
                    async enqueue(turn, entry) {
                      entries.push(entry);
                      return queue.enqueue(turn, entry);
                    },
                  },
                  agents: {
                    get: async () => ({
                      agent: { status, dm_enabled: dmEnabled },
                      active_settings: hasRelease
                        ? {
                            ...release,
                            connection_id: connected ? "anthropic" : "gone",
                          }
                        : null,
                    }),
                  } as never,
                  rollouts: {
                    rolloutOf: (place) => schema.rolloutOf(db, place),
                  },
                  catalog,
                  runtimeKinds: ["claude_agent_sdk"],
                });
                // The refusal order first, before anything is written.
                const expected: WebInputTurnStart["outcome"] =
                  status !== "active"
                    ? "agent_inactive"
                    : !dmEnabled
                      ? "dm_off"
                      : rollout !== "on"
                        ? "rollout_off"
                        : !hasRelease
                          ? "no_active_release"
                          : !connected
                            ? "connection_unavailable"
                            : earlier
                              ? "duplicate"
                              : "queued";
                const started = await turns.start(asked);
                const written = await m2Turns(asked.agentId);
                expect(
                  {
                    outcome: started.outcome,
                    turns: written,
                    queued: entries.length,
                  },
                  name,
                ).toEqual({
                  outcome: expected,
                  turns: (earlier ? 1 : 0) + (expected === "queued" ? 1 : 0),
                  queued: expected === "queued" ? 1 : 0,
                });
                // Asked again, the one input stays one turn.
                if (expected === "queued") {
                  expect(await turns.start(asked), name).toEqual({
                    outcome: "duplicate",
                  });
                  expect(await m2Turns(asked.agentId), name).toBe(1);
                }
              }
            }
          }
        }
      }
    }
    expect(cells).toBe(144);
  }, 120_000);
});
