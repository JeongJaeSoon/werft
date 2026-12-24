import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import {
  CONVERSATION_TURN_LEASE_MS,
  CONVERSATION_TURN_LIMIT_MS,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import { createLogger } from "@werft-ai/observability";
import {
  type ConversationCalls,
  conversationTurnLimitReached,
  createConversationRuntimeTurns,
  createMemoryConversationTurnQueue,
  type QueuedConversationTurn,
} from "@werft-ai/platform";
import { CONVERSATION_TURN_EXIT, main } from "../cli/conversation-turn.ts";
import { ambiguousPathGuard } from "./ambiguous-path.ts";
import {
  conversationRuntimeBearer,
  conversationRuntimeConfigFromEnv,
  createMentionConversationTurns,
  createOperatorConversationTurns,
  DEFAULT_CONVERSATION_TURN_SOCKET,
  OPERATOR_TURN_MAX_REQUEST_BYTES,
  OPERATOR_TURN_MAX_TOKENS,
  OPERATOR_TURN_TAKE_MS,
  runtimeCanEnroll,
  serveOperatorConversationTurns,
} from "./conversation-runtime.ts";

const CURRENT = ["runtime", "bearer", "current", "0123456789abcdef"].join("-");
const PREVIOUS = ["runtime", "bearer", "previous", "0123456789abcdef"].join(
  "-",
);
const CALL_TOKEN = ["wec", "one-call"].join("_");
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const CONVERSATION = crypto.randomUUID();
const TOPIC = crypto.randomUUID();
const RELEASE = "release-1";
const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());

describe("conversationRuntimeConfigFromEnv", () => {
  test("a runtime can enrol by the socket or by Kubernetes, and by neither not", () => {
    const yes = () => true;
    const no = () => false;
    expect(runtimeCanEnroll(yes, () => null)).toBe(true);
    expect(runtimeCanEnroll(no, () => ({}))).toBe(true);
    expect(runtimeCanEnroll(no, () => null)).toBe(false);
  });

  test("off without the bearer and no way for a runtime to enrol", () => {
    const noDoor = () => false;
    expect(conversationRuntimeConfigFromEnv({}, noDoor)).toBeNull();
    expect(
      conversationRuntimeConfigFromEnv(
        { CONVERSATION_RUNTIME_TOKEN: "" },
        noDoor,
      ),
    ).toBeNull();
  });

  test("on without a set bearer where a runtime can enrol, with no bearer of the environment's", () => {
    for (const env of [{}, { CONVERSATION_RUNTIME_TOKEN: "" }]) {
      expect(conversationRuntimeConfigFromEnv(env, () => true)).toEqual({
        tokens: [],
        socketPath: DEFAULT_CONVERSATION_TURN_SOCKET,
      });
    }
  });

  test("takes the current bearer, and the one being rotated out beside it", () => {
    expect(
      conversationRuntimeConfigFromEnv({ CONVERSATION_RUNTIME_TOKEN: CURRENT }),
    ).toEqual({
      tokens: [CURRENT],
      socketPath: DEFAULT_CONVERSATION_TURN_SOCKET,
    });
    expect(
      conversationRuntimeConfigFromEnv({
        CONVERSATION_RUNTIME_TOKEN: CURRENT,
        CONVERSATION_RUNTIME_TOKEN_PREVIOUS: PREVIOUS,
        CONVERSATION_TURN_SOCKET: "/run/turns.sock",
      }),
    ).toEqual({ tokens: [CURRENT, PREVIOUS], socketPath: "/run/turns.sock" });
  });

  test("refuses a short bearer or a previous one alone, without echoing either", () => {
    const short = "too-short-to-be-a-lock";
    for (const env of [
      { CONVERSATION_RUNTIME_TOKEN: short },
      {
        CONVERSATION_RUNTIME_TOKEN: CURRENT,
        CONVERSATION_RUNTIME_TOKEN_PREVIOUS: short,
      },
      { CONVERSATION_RUNTIME_TOKEN_PREVIOUS: PREVIOUS },
    ]) {
      let message = "";
      try {
        conversationRuntimeConfigFromEnv(env);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/CONVERSATION_RUNTIME_TOKEN/);
      expect(message).not.toContain(short);
      expect(message).not.toContain(PREVIOUS);
    }
  });

  test("refuses a bearer, current or previous, that starts as a session credential does, without echoing it", () => {
    const sessionLike = ["wsc", "a".repeat(40)].join("_");
    const fresh = ["runtime", "bearer", "fresh", "a".repeat(24)].join("-");
    for (const env of [
      { CONVERSATION_RUNTIME_TOKEN: sessionLike },
      {
        CONVERSATION_RUNTIME_TOKEN: fresh,
        CONVERSATION_RUNTIME_TOKEN_PREVIOUS: sessionLike,
      },
    ]) {
      let message = "";
      try {
        conversationRuntimeConfigFromEnv(env);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toMatch(/must not start with wsc_/);
      expect(message).not.toContain(sessionLike);
    }
    const inside = ["runtime", "wsc", "a".repeat(32)].join("_");
    expect(
      conversationRuntimeConfigFromEnv({ CONVERSATION_RUNTIME_TOKEN: inside })
        ?.tokens,
    ).toEqual([inside]);
  });
});

describe("conversationRuntimeBearer", () => {
  test("is any of the configured bearers and nothing else", () => {
    const is = conversationRuntimeBearer([CURRENT, PREVIOUS]);
    expect([is(CURRENT), is(PREVIOUS)]).toEqual([true, true]);
    expect([is(null), is(""), is(`${CURRENT}x`), is(CURRENT.slice(1))]).toEqual(
      [false, false, false, false],
    );
    expect(conversationRuntimeBearer([CURRENT])(PREVIOUS)).toBe(false);
  });
});

type Issue = Awaited<ReturnType<ConversationCalls["issueOperatorTurn"]>>;

function operatorHarness(
  options: {
    issue?: () => Issue;
    /** What the turn's permit was last refused for. */
    refusal?: "budget" | "concurrency";
    /** The turn's decision the server wrote as its tool was called. */
    decided?: boolean;
    release?: unknown;
    /** Wait in real time, for a test that acts while the operator waits. */
    realTime?: boolean;
    /** The kind of the conversation the turn is in. */
    place?: "channel" | "dm";
    /** The operator's clock moves this far on every read. */
    stepMs?: number;
  } = {},
) {
  let clock = Date.parse("2026-11-24T00:00:00.000Z");
  const now = () => new Date(options.realTime ? Date.now() : clock);
  let reads = 0;
  const operatorNow = () =>
    new Date(now().getTime() + (options.stepMs ?? 0) * reads++);
  const queue = createMemoryConversationTurnQueue();
  const queued: unknown[] = [];
  const turns = createConversationRuntimeTurns({
    queue: {
      ...queue,
      async enqueue(turn, entry) {
        queued.push(entry);
        return queue.enqueue(turn, entry);
      },
    },
    now,
    ...(options.realTime
      ? { pollMs: 5 }
      : {
          sleep: async (ms: number) => {
            clock += ms;
          },
        }),
  });
  const issued: Parameters<ConversationCalls["issueOperatorTurn"]>[0][] = [];
  const ended: string[] = [];
  const operator = createOperatorConversationTurns({
    turns,
    liveRuntimes: async () => ({
      runtimes: (await queue.runtimeReport()) === null ? 0 : 1,
    }),
    calls: {
      async issueOperatorTurn(input) {
        issued.push(input);
        return options.issue
          ? options.issue()
          : {
              outcome: "issued",
              token: CALL_TOKEN,
              // The take time and a whole lease, as the real permit's.
              expiresAt: new Date(now().getTime() + 180_000),
              place: options.place ?? "channel",
            };
      },
      async endTurn(turnId, outcome) {
        ended.push(turnId);
        const refusal = options.refusal ?? null;
        return options.decided
          ? { ended: "already_ended", state: "decided", refusal, limit: null }
          : {
              ended: "recorded",
              state: "no_decision",
              refusal,
              limit: conversationTurnLimitReached(outcome ?? null, refusal),
            };
      },
    },
    agents: {
      async get(workspaceId: string, agentId: string) {
        if (workspaceId !== WORKSPACE || agentId !== AGENT) return null;
        return {
          active_release:
            "release" in options
              ? options.release
              : {
                  id: RELEASE,
                  connection_id: "anthropic",
                  runtime_config_snapshot: { model: "claude-haiku-5" },
                },
        };
      },
    } as never,
    catalog: {
      connections: {
        anthropic: {
          provider: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.com",
          },
        },
      },
    } as never,
    runtimeKinds: ["claude_agent_sdk"],
    now: operatorNow,
  });
  const request = {
    workspace_id: WORKSPACE,
    agent_id: AGENT,
    conversation_id: CONVERSATION,
    topic_id: TOPIC,
    text: "hello there",
    operator: { user: "ops", host: "api-host" },
  } as never;
  return {
    turns,
    operator,
    issued,
    ended,
    request,
    queued,
  };
}

describe("an operator's conversation turn", () => {
  test("is refused before anything is reserved when no runtime is asking for turns", async () => {
    const h = operatorHarness();
    expect(await h.operator.run(h.request)).toEqual({ outcome: "no_runtime" });
    expect(h.issued).toEqual([]);
  });

  test("gets no permit on an active release a removed runtime made, though a current connection took its id", async () => {
    const on = (kind: string) =>
      operatorHarness({
        realTime: true,
        // Ends the run once the permit is asked for.
        issue: () => ({ outcome: "unknown_agent" }),
        release: {
          id: RELEASE,
          connection_id: "anthropic",
          runtime_config_snapshot: {
            model: "claude-haiku-5",
            runtime: { kind, version: "0.9.0" },
          },
        },
      });
    const codex = on("codex_app_server");
    expect(await codex.turns.nextTurn({ runtimeId, waitMs: 0 })).toBeNull();
    expect(await codex.operator.run(codex.request)).toEqual({
      outcome: "connection_unavailable",
    });
    expect(codex.issued).toEqual([]);
    const claude = on("claude_agent_sdk");
    expect(await claude.turns.nextTurn({ runtimeId, waitMs: 0 })).toBeNull();
    expect(await claude.operator.run(claude.request)).toEqual({
      outcome: "unknown_agent",
    });
    expect(claude.issued).toHaveLength(1);
  });

  test("a mention gets no permit on an active release a removed runtime made, though a current connection took its id", async () => {
    const on = (kind: string) => {
      const issued: unknown[] = [];
      const mentions = createMentionConversationTurns({
        calls: {
          async issueMentionTurn(input) {
            issued.push(input);
            // Ends the start once the permit is asked for.
            return { outcome: "unknown_agent" } as never;
          },
          endTurn: async () => {
            throw new Error("no turn is written");
          },
        },
        queue: { enqueue: async () => "queued" },
        statuses: { releaseReset: async () => {} },
        agents: {
          get: async () => ({
            active_release: {
              id: RELEASE,
              connection_id: "anthropic",
              runtime_config_snapshot: {
                model: "claude-haiku-5",
                runtime: { kind, version: "0.9.0" },
              },
            },
          }),
        } as never,
        catalog: {
          connections: {
            anthropic: {
              provider: {
                kind: "anthropic",
                endpoint: "https://api.anthropic.com",
              },
            },
          },
        } as never,
        runtimeKinds: ["claude_agent_sdk"],
      });
      const start = () =>
        mentions.start(
          {
            workspaceId: WORKSPACE,
            agentId: AGENT,
            conversationId: CONVERSATION,
            topicId: TOPIC,
            installationId: "install-1",
            message: { teamId: "T1", channelId: "C1", ts: "100.000001" },
            requesterUserId: "user-1",
            text: "hello there",
            surfaceSubject: null,
          } as never,
          async () => {},
        );
      return { start, issued };
    };
    const codex = on("codex_app_server");
    expect(await codex.start()).toEqual({ outcome: "connection_unavailable" });
    expect(codex.issued).toEqual([]);
    const claude = on("claude_agent_sdk");
    expect(await claude.start()).toEqual({ outcome: "unknown_agent" });
    expect(claude.issued).toHaveLength(1);
  });

  test("a mention queues its turn as called, for the person who mentioned the agent", async () => {
    const queued: unknown[] = [];
    const mentions = createMentionConversationTurns({
      calls: {
        issueMentionTurn: async () =>
          ({
            outcome: "issued",
            token: CALL_TOKEN,
            expiresAt: new Date(Date.now() + 180_000),
            place: "channel",
          }) as never,
        endTurn: async () => {
          throw new Error("a queued turn is not ended here");
        },
      },
      queue: {
        async enqueue(_turn, entry) {
          queued.push(entry);
          return "queued";
        },
      },
      statuses: { releaseReset: async () => {} },
      agents: {
        get: async () => ({
          active_release: {
            id: RELEASE,
            connection_id: "anthropic",
            runtime_config_snapshot: { model: "claude-haiku-5" },
          },
        }),
      } as never,
      catalog: {
        connections: {
          anthropic: {
            provider: {
              kind: "anthropic",
              endpoint: "https://api.anthropic.com",
            },
          },
        },
      } as never,
      runtimeKinds: ["claude_agent_sdk"],
    });
    const mention = {
      workspaceId: WORKSPACE,
      agentId: AGENT,
      conversationId: CONVERSATION,
      topicId: TOPIC,
      installationId: "install-1",
      message: { teamId: "T1", channelId: "C1", ts: "100.000001" },
      requesterUserId: "user-1",
      text: "hello there",
      surfaceSubject: null,
    };
    const searchPass = crypto.randomUUID();
    for (const asked of [mention, { ...mention, searchPass }]) {
      expect(
        await mentions.start(asked as never, async () => {}),
      ).toMatchObject({ outcome: "queued" });
    }
    const entry = {
      attempt: 1,
      priorityClass: "called",
      requester: { kind: "user", id: "user-1" },
    };
    expect(queued).toMatchObject([entry, { ...entry, searchPass }]);
    // Only a call Slack let it search for has a pass to be queued with.
    expect(queued[0]).not.toHaveProperty("searchPass");
  });

  test.each([
    ["a channel, its poster kept", "C1", { slackUserId: "U1" }, 2 * 60_000],
    ["a DM, no poster kept", "D1", null, 2 * 60_000],
    ["a channel, no poster kept", "C1", null, 30 * 60_000],
  ])(
    "a mention's try, first or again, waits for a runtime by whether its line can be shown (%s)",
    async (_, channelId, surfaceSubject, wait) => {
      const at = new Date("2026-12-07T00:00:00.000Z");
      const queued: { takeBy: Date; now?: Date; attempt: number }[] = [];
      const mention = {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        conversationId: CONVERSATION,
        topicId: TOPIC,
        installationId: "install-1",
        message: { teamId: "T1", channelId, ts: "100.000001" },
        requesterUserId: "user-1",
        text: "hello there",
        surfaceSubject,
      };
      const mentions = createMentionConversationTurns({
        calls: {
          issueMentionTurn: async () =>
            ({
              outcome: "issued",
              token: CALL_TOKEN,
              expiresAt: new Date(at.getTime() + 180_000),
              place: "channel",
            }) as never,
          endTurn: async () => {
            throw new Error("a queued turn is not ended here");
          },
        },
        queue: {
          async enqueue(_turn, entry) {
            queued.push(entry);
            return "queued";
          },
        },
        statuses: { releaseReset: async () => {} },
        agents: {
          get: async () => ({
            active_release: {
              id: RELEASE,
              connection_id: "anthropic",
              runtime_config_snapshot: { model: "claude-haiku-5" },
            },
          }),
        } as never,
        catalog: {
          connections: {
            anthropic: {
              provider: {
                kind: "anthropic",
                endpoint: "https://api.anthropic.com",
              },
            },
          },
        } as never,
        runtimeKinds: ["claude_agent_sdk"],
        retries: {
          requestOf: async () =>
            ({
              ...mention,
              inputId: crypto.randomUUID(),
              attempt: 1,
            }) as never,
        },
        now: () => at,
      });

      expect(
        await mentions.start(mention as never, async () => {}),
      ).toMatchObject({ outcome: "queued" });
      expect(
        await mentions.retry(crypto.randomUUID() as never, async () => {}),
      ).toMatchObject({ outcome: "queued" });

      expect(
        queued.map((entry) => ({
          attempt: entry.attempt,
          waitMs: entry.takeBy.getTime() - (entry.now?.getTime() ?? Number.NaN),
        })),
      ).toEqual([
        { attempt: 1, waitMs: wait },
        { attempt: 2, waitMs: wait },
      ]);
    },
  );

  test("a mention in a channel's thread is queued with the routine draft and follow-up tools, first try or again; one in a DM with neither", async () => {
    const queuedTurns: QueuedConversationTurn[] = [];
    const mention = {
      workspaceId: WORKSPACE,
      agentId: AGENT,
      conversationId: CONVERSATION,
      topicId: TOPIC,
      installationId: "install-1",
      message: { teamId: "T1", channelId: "C1", ts: "100.000001" },
      requesterUserId: "user-1",
      text: "remind me when the PR is reviewed",
      surfaceSubject: null,
    };
    const mentionsIn = (place: "channel" | "dm") =>
      createMentionConversationTurns({
        calls: {
          issueMentionTurn: async () =>
            ({
              outcome: "issued",
              token: crypto.randomUUID(),
              expiresAt: new Date(Date.now() + 180_000),
              place,
            }) as never,
          endTurn: async () => {
            throw new Error("a queued turn is not ended here");
          },
        },
        queue: {
          async enqueue(turn) {
            queuedTurns.push(turn);
            return "queued";
          },
        },
        statuses: { releaseReset: async () => {} },
        agents: {
          get: async () => ({
            active_release: {
              id: RELEASE,
              connection_id: "anthropic",
              runtime_config_snapshot: { model: "claude-haiku-5" },
            },
          }),
        } as never,
        catalog: {
          connections: {
            anthropic: {
              provider: {
                kind: "anthropic",
                endpoint: "https://api.anthropic.com",
              },
            },
          },
        } as never,
        runtimeKinds: ["claude_agent_sdk"],
        retries: {
          requestOf: async () =>
            ({ ...mention, inputId: crypto.randomUUID(), attempt: 1 }) as never,
        },
      });

    const channel = mentionsIn("channel");
    await channel.start(mention as never, async () => {});
    await channel.retry(crypto.randomUUID() as never, async () => {});
    await mentionsIn("dm").start(mention as never, async () => {});
    expect(queuedTurns.map((turn) => turn.follow_up_tools)).toEqual([
      ["set_follow_up"],
      ["set_follow_up"],
      undefined,
    ]);
    // One who called may ask of another channel, from a channel or their DM.
    const both = ["read_channel", "search_channels"] as const;
    expect(queuedTurns.map((turn) => turn.channel_read_tools)).toEqual([
      [...both],
      [...both],
      [...both],
    ]);
    // A runtime that did not say it knows the draft is handed the four alone
    // when it takes the turn.
    const four = ["reply", "route_to_task", "spawn_task", "no_reply"] as const;
    expect(queuedTurns.map((turn) => turn.decision_tools)).toEqual([
      [...four, "propose_routine"],
      [...four, "propose_routine"],
      [...four],
    ]);
    // A person's turn reads no repository, wherever it is.
    for (const turn of queuedTurns) {
      expect(turn).not.toHaveProperty("repository_read_tools");
    }
  });

  test("an operator's turn, called as a mention is, is queued to wait 30 s all the same", async () => {
    // A clock that moves between two reads would cut the wait short.
    const h = operatorHarness({ realTime: true, decided: true, stepMs: 1 });
    expect(await h.turns.nextTurn({ runtimeId, waitMs: 0 })).toBeNull();
    const running = h.operator.run(h.request);
    const turn = await h.turns.nextTurn({ runtimeId, waitMs: 2_000 });
    if (turn === null) throw new Error("the turn was not queued");
    const [entry] = h.queued as { takeBy: Date; now?: Date }[];
    expect(h.queued).toMatchObject([{ priorityClass: "called" }]);
    expect(
      (entry?.takeBy.getTime() ?? 0) - (entry?.now?.getTime() ?? Number.NaN),
    ).toBe(OPERATOR_TURN_TAKE_MS);
    expect(OPERATOR_TURN_TAKE_MS).toBe(30_000);
    await h.turns.turnResult({
      runtimeId,
      turnId: turn.turn_id,
      leaseId: turn.lease_id,
      result: {
        outcome: "completed",
        text: "",
        decision: { tool: "no_reply", reason: "not for the agent" },
      },
    });
    await running;
  });

  test("is given every decision tool, and ends on the record the server wrote of its decision", async () => {
    const h = operatorHarness({ realTime: true, decided: true });
    expect(await h.turns.nextTurn({ runtimeId, waitMs: 0 })).toBeNull();
    const running = h.operator.run(h.request);
    const turn = await h.turns.nextTurn({
      runtimeId,
      waitMs: 2_000,
      takes: ["repository_read_tools", "follow_up_tools", "channel_read_tools"],
    });
    if (turn === null) throw new Error("the turn was not queued");
    expect(turn.decision_tools).toEqual([
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
    ]);
    // Not the agent's own turn: no repository read tool, and no person's
    // call in a thread: no follow-up tool, whatever its runtime takes.
    expect(turn).not.toHaveProperty("repository_read_tools");
    expect(turn).not.toHaveProperty("follow_up_tools");
    expect(turn).not.toHaveProperty("channel_read_tools");
    const result = {
      outcome: "completed",
      text: "",
      decision: { tool: "no_reply", reason: "not for the agent" },
    } as const;
    await h.turns.turnResult({
      runtimeId,
      turnId: turn.turn_id,
      leaseId: turn.lease_id,
      result,
    });
    expect(await running).toEqual({
      outcome: "ended",
      turn_id: turn.turn_id,
      turn: result,
      recorded: "decided",
    });
  });

  test("queues its turn as called, for the operator who runs it", async () => {
    const h = operatorHarness({ realTime: true, decided: true });
    expect(await h.turns.nextTurn({ runtimeId, waitMs: 0 })).toBeNull();
    const running = h.operator.run(h.request);
    const turn = await h.turns.nextTurn({ runtimeId, waitMs: 2_000 });
    if (turn === null) throw new Error("the turn was not queued");
    expect(h.queued).toMatchObject([
      {
        priorityClass: "called",
        requester: { kind: "operator", id: "ops@api-host" },
      },
    ]);
    await h.turns.turnResult({
      runtimeId,
      turnId: turn.turn_id,
      leaseId: turn.lease_id,
      result: { outcome: "completed", text: "" },
    });
    expect(await running).toMatchObject({ outcome: "ended" });
  });

  test("in a DM is given spawn_task, as in a channel", async () => {
    const h = operatorHarness({ realTime: true, decided: true, place: "dm" });
    expect(await h.turns.nextTurn({ runtimeId, waitMs: 0 })).toBeNull();
    const running = h.operator.run(h.request);
    const turn = await h.turns.nextTurn({ runtimeId, waitMs: 2_000 });
    if (turn === null) throw new Error("the turn was not queued");
    expect(turn.decision_tools).toEqual([
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
    ]);
    await h.turns.turnResult({
      runtimeId,
      turnId: turn.turn_id,
      leaseId: turn.lease_id,
      result: { outcome: "completed", text: "" },
    });
    expect(await running).toMatchObject({ outcome: "ended" });
  });

  test("writes the turn with its permit, queues it with its scope, and ends it once the runtime reports", async () => {
    const h = operatorHarness({ realTime: true });
    // A runtime is polling.
    expect(await h.turns.nextTurn({ runtimeId, waitMs: 0 })).toBeNull();
    const running = h.operator.run(h.request);
    const turn = await h.turns.nextTurn({ runtimeId, waitMs: 2_000 });
    if (turn === null) throw new Error("the turn was not queued");
    expect(turn).toMatchObject({
      scope: {
        workspace_id: WORKSPACE,
        agent_id: AGENT,
        conversation_id: CONVERSATION,
        topic_id: TOPIC,
      },
      model: "claude-haiku-5",
      provider: {
        kind: "anthropic",
        endpoint: "https://api.anthropic.com",
        auth: { kind: "egress_token", token: CALL_TOKEN },
      },
      call: { max_tokens: OPERATOR_TURN_MAX_TOKENS },
      input: { text: "hello there" },
    });
    expect(
      await h.turns.turnResult({
        runtimeId,
        turnId: turn.turn_id,
        leaseId: turn.lease_id,
        result: { outcome: "completed", text: "hi" },
      }),
    ).toBe("recorded");

    expect(await running).toEqual({
      outcome: "ended",
      turn_id: turn.turn_id,
      turn: { outcome: "completed", text: "hi" },
      recorded: "no_decision",
    });
    // Its row and permit end with it: no call is granted on it after.
    expect(h.ended).toEqual([turn.turn_id]);
    // A turn taken at the last moment still has its whole limit to run in.
    expect(OPERATOR_TURN_TAKE_MS + CONVERSATION_TURN_LEASE_MS).toBeGreaterThan(
      OPERATOR_TURN_TAKE_MS + CONVERSATION_TURN_LIMIT_MS,
    );
    expect(h.issued).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        conversationId: CONVERSATION as never,
        topicId: TOPIC as never,
        // Neither a root nor a key: the operator's are not the command's to choose.
        turnId: turn.turn_id,
        operator: "ops@api-host",
        // The permit outlives the wait to be taken and the whole lease.
        ttlMs: OPERATOR_TURN_TAKE_MS + CONVERSATION_TURN_LEASE_MS,
        releaseId: RELEASE,
        connectionId: "anthropic",
        model: "claude-haiku-5",
        maxTokens: OPERATOR_TURN_MAX_TOKENS,
        maxRequestBytes: OPERATOR_TURN_MAX_REQUEST_BYTES,
      },
    ]);
  });

  test("a turn the runtime never takes ends as not taken", async () => {
    const h = operatorHarness();
    await h.turns.nextTurn({ runtimeId, waitMs: 0 });
    expect(await h.operator.run(h.request)).toMatchObject({
      outcome: "ended",
      turn: { outcome: "failed", reason: "not_taken" },
    });
  });

  test("names why a turn was not started", async () => {
    const polled = async (h: ReturnType<typeof operatorHarness>) => {
      await h.turns.nextTurn({ runtimeId, waitMs: 0 });
      return h;
    };
    const unknown = await polled(operatorHarness());
    expect(
      await unknown.operator.run({
        ...(unknown.request as object),
        agent_id: crypto.randomUUID(),
      } as never),
    ).toEqual({ outcome: "unknown_agent" });
    const unreleased = await polled(operatorHarness({ release: null }));
    expect(await unreleased.operator.run(unreleased.request)).toEqual({
      outcome: "no_active_release",
    });
    for (const release of [
      { connection_id: "gone", runtime_config_snapshot: { model: "m" } },
      { connection_id: "anthropic", runtime_config_snapshot: {} },
    ]) {
      const h = await polled(operatorHarness({ release }));
      expect(await h.operator.run(h.request)).toEqual({
        outcome: "connection_unavailable",
      });
      expect(h.issued).toEqual([]);
    }
    const elsewhere = await polled(
      operatorHarness({ issue: () => ({ outcome: "unknown_conversation" }) }),
    );
    expect(await elsewhere.operator.run(elsewhere.request)).toEqual({
      outcome: "unknown_conversation",
    });
    expect(await elsewhere.turns.nextTurn({ runtimeId, waitMs: 0 })).toBeNull();
    // Nothing was written, so nothing is ended.
    expect(elsewhere.ended).toEqual([]);
  });

  test("names the refusal a turn's call ended it on", async () => {
    const h = operatorHarness({ refusal: "budget" });
    await h.turns.nextTurn({ runtimeId, waitMs: 0 });
    expect(await h.operator.run(h.request)).toMatchObject({
      outcome: "ended",
      turn: { outcome: "failed", reason: "not_taken" },
      refused: "budget",
    });
    expect(h.ended).toHaveLength(1);
  });
});

describe("the conversation-turn command", () => {
  const args = [
    "--workspace",
    WORKSPACE,
    "--agent",
    AGENT,
    "--conversation",
    CONVERSATION,
    "--topic",
    TOPIC,
    "--text",
    "hello there",
  ];
  const capture = () => {
    const lines: string[] = [];
    return {
      lines,
      out: {
        log: (line: string) => lines.push(line),
        error: (line: string) => lines.push(line),
      },
    };
  };

  test("refuses bad arguments and an API whose runtime is off", async () => {
    const { lines, out } = capture();
    expect(await main(["--agent", AGENT], {}, out)).toBe(
      CONVERSATION_TURN_EXIT.usage,
    );
    expect(
      await main([...args.slice(0, 2), "--agent", "not-an-id"], {}, out),
    ).toBe(CONVERSATION_TURN_EXIT.usage);
    expect(await main(args, {}, out)).toBe(CONVERSATION_TURN_EXIT.off);
    expect(lines.at(-1)).toMatch(/conversation runtime is off/);
  });

  test("says so when the API's socket does not answer", async () => {
    const { lines, out } = capture();
    expect(
      await main(
        args,
        {
          CONVERSATION_RUNTIME_TOKEN: CURRENT,
          CONVERSATION_TURN_SOCKET: join(
            tmpdir(),
            `absent-${crypto.randomUUID()}.sock`,
          ),
        },
        out,
      ),
    ).toBe(CONVERSATION_TURN_EXIT.off);
    expect(lines.at(-1)).toMatch(/operator socket does not answer/);
  });

  test("starts a turn over the API's socket and prints how it ended; the API's log names who ran it and neither text", async () => {
    const directory = await mkdtemp(join(tmpdir(), "conversation-turn-"));
    const socketPath = join(directory, "turns.sock");
    const h = operatorHarness({ realTime: true });
    const logged: string[] = [];
    const server = await serveOperatorConversationTurns({
      socketPath,
      operator: h.operator,
      logger: createLogger({
        sinks: [
          { write: (record) => void logged.push(JSON.stringify(record)) },
        ],
      }),
      guard: ambiguousPathGuard({ warn: () => {} }),
    });
    const env = {
      CONVERSATION_RUNTIME_TOKEN: CURRENT,
      CONVERSATION_TURN_SOCKET: socketPath,
    };
    try {
      const { lines, out } = capture();
      // No runtime is polling: refused, and said on stdout.
      expect(await main(args, env, out)).toBe(CONVERSATION_TURN_EXIT.failed);
      expect(JSON.parse(lines.at(-1) ?? "")).toEqual({ outcome: "no_runtime" });

      await h.turns.nextTurn({ runtimeId, waitMs: 0 });
      const running = main(args, env, out);
      let turn = null;
      for (let tries = 0; turn === null && tries < 200; tries += 1) {
        await Bun.sleep(5);
        turn = await h.turns.nextTurn({ runtimeId, waitMs: 0 });
      }
      if (turn === null) throw new Error("the turn was not queued");
      await h.turns.turnResult({
        runtimeId,
        turnId: turn.turn_id,
        leaseId: turn.lease_id,
        result: { outcome: "completed", text: "the private answer" },
      });
      expect(await running).toBe(CONVERSATION_TURN_EXIT.completed);
      expect(JSON.parse(lines.at(-1) ?? "")).toMatchObject({
        outcome: "ended",
        turn: { outcome: "completed", text: "the private answer" },
      });
      const all = logged.join("\n");
      // The user and host the command's own process reports.
      expect(JSON.parse(logged.at(-1) ?? "").fields).toMatchObject({
        operator_user: userInfo().username,
        operator_host: hostname(),
        turn_outcome: "completed",
      });
      expect(all).not.toContain("hello there");
      expect(all).not.toContain("the private answer");
      expect(all).not.toContain(CALL_TOKEN);
    } finally {
      await server.stop();
      await rm(directory, { force: true, recursive: true });
    }
  });
});

describe("an operator's call is the operator command's alone", () => {
  const root = join(import.meta.dir, "../../../..");
  /** The product sources naming `name`, comments included. */
  const naming = (name: string) =>
    [...new Bun.Glob("{apps,packages}/**/*.{ts,tsx}").scanSync(root)]
      .filter(
        (file) =>
          !/(^|\/)(node_modules|dist)\//.test(file) &&
          !/\.(test|integration|e2e|conformance)\.tsx?$/.test(file) &&
          new RegExp(`\\b${name}\\b`).test(
            readFileSync(join(root, file), "utf8"),
          ),
      )
      .sort();

  test("no route, Slack role or web code names the issue an operator's turn takes", () => {
    // Where it is defined, and the operator command's module.
    expect(naming("issueOperatorTurn")).toEqual([
      "apps/control-host/src/api/conversation-runtime.ts",
      "packages/platform/src/conversations/conversation-calls.ts",
    ]);
    // That module's turns are served on the operator socket, by the API's
    // composition alone.
    expect(naming("createOperatorConversationTurns")).toEqual([
      "apps/control-host/src/api/conversation-runtime.ts",
      "apps/control-host/src/api/server.ts",
    ]);
    expect(naming("serveOperatorConversationTurns")).toEqual([
      "apps/control-host/src/api/conversation-runtime.ts",
      "apps/control-host/src/api/server.ts",
    ]);
  }, 30_000);

  test("an operator's turn, given every decision tool, is written by the operator's issue alone", () => {
    // The one writer of a turn's requester as the operator: its store, called
    // by issueOperatorTurn only. beginConversationTurn, every other path's,
    // refuses the kind.
    expect(naming("issueTurnPermitAtomic")).toEqual([
      "packages/db/src/conversations/conversation-call-store.ts",
      "packages/platform/src/conversations/conversation-calls.ts",
      "packages/platform/src/conversations/ports/conversation-call-store.ts",
    ]);
    const calls = readFileSync(
      join(root, "packages/platform/src/conversations/conversation-calls.ts"),
      "utf8",
    );
    expect(calls.match(/\.issueTurnPermitAtomic\(/g)).toHaveLength(1);
    const operatorTurn = calls.slice(calls.indexOf("async issueOperatorTurn("));
    expect(operatorTurn.indexOf(".issueTurnPermitAtomic(")).toBeGreaterThan(0);
    expect(operatorTurn.indexOf(".issueTurnPermitAtomic(")).toBeLessThan(
      operatorTurn.indexOf("endTurn("),
    );
  }, 30_000);
});
