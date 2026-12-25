import { describe, expect, test } from "bun:test";
import {
  givingToolDefinitions,
  type QueuedConversationTurn,
} from "@werft-ai/platform";
import {
  conversationRuntimeBearer,
  conversationRuntimeConfigFromEnv,
  createMentionConversationTurns,
  runtimeCanEnroll,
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
      });
    }
  });

  test("takes the current bearer, and the one being rotated out beside it", () => {
    expect(
      conversationRuntimeConfigFromEnv({ CONVERSATION_RUNTIME_TOKEN: CURRENT }),
    ).toEqual({
      tokens: [CURRENT],
    });
    expect(
      conversationRuntimeConfigFromEnv({
        CONVERSATION_RUNTIME_TOKEN: CURRENT,
        CONVERSATION_RUNTIME_TOKEN_PREVIOUS: PREVIOUS,
      }),
    ).toEqual({ tokens: [CURRENT, PREVIOUS] });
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

describe("a mention's conversation turn", () => {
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
    // In a DM it is refused, with what works there instead.
    const wait = ["wait_for"];
    expect(queuedTurns.map((turn) => turn.wait_tools)).toEqual([
      wait,
      wait,
      wait,
    ]);
    // Refused there too where it may not, with why.
    const handing = givingToolDefinitions().map(({ name }) => name);
    expect(handing.length).toBeGreaterThan(0);
    expect(
      queuedTurns.map((turn) => turn.handoff_tools?.map(({ name }) => name)),
    ).toEqual([handing, handing, handing]);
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
});
