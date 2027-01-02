import { describe, expect, test } from "bun:test";
import { TALK_RECORD_TOOL } from "@werft-ai/contracts";
import {
  FOLLOW_UP_WAKING,
  givingToolDefinitions,
  personTurnToolDefinitions,
  type QueuedConversationTurn,
} from "@werft-ai/platform";
import {
  createMentionConversationTurns,
  runtimeCanEnroll,
} from "./conversation-runtime.ts";

const CALL_TOKEN = `wec_${crypto.randomUUID()}`;
const WORKSPACE = crypto.randomUUID();
const AGENT = crypto.randomUUID();
const CONVERSATION = crypto.randomUUID();
const TOPIC = crypto.randomUUID();
const RELEASE = "release-1";

describe("whether the runtime is on", () => {
  test("a runtime can enrol by the socket or by Kubernetes, and by neither not", () => {
    const yes = () => true;
    const no = () => false;
    expect(runtimeCanEnroll(yes, () => null)).toBe(true);
    expect(runtimeCanEnroll(no, () => ({}))).toBe(true);
    expect(runtimeCanEnroll(no, () => null)).toBe(false);
  });
});

describe("a mention's conversation turn", () => {
  test("a mention gets no permit on an active release a removed runtime made, though a current connection took its id", async () => {
    const on = (kind: string) => {
      const issued: unknown[] = [];
      const mentions = createMentionConversationTurns({
        slackGrant: async () => null,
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
            active_settings: {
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
      slackGrant: async () => null,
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
          active_settings: {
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
        slackGrant: async () => null,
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
            active_settings: {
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
          requesterRefusal: async () => null,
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

  test("a mention in a channel's thread is queued with the routine draft and, once follow-ups are woken, their tool, first try or again; one in a DM with neither", async () => {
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
    const mentionsIn = (
      place: "channel" | "dm",
      waking?: typeof FOLLOW_UP_WAKING,
      botScopes: readonly string[] = [],
      managingTeam: string | null = "team-1",
    ) =>
      createMentionConversationTurns({
        ...(waking === undefined ? {} : { waking }),
        slackGrant: async () => ({ botScopes }),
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
            agent: { managing_team_id: managingTeam },
            active_settings: {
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
          requesterRefusal: async () => null,
        },
      });

    const toolsWhen = async (waking?: typeof FOLLOW_UP_WAKING) => {
      queuedTurns.length = 0;
      const channel = mentionsIn("channel", waking);
      await channel.start(mention as never, async () => {});
      await channel.retry(crypto.randomUUID() as never, async () => {});
      await mentionsIn("dm", waking).start(mention as never, async () => {});
      return queuedTurns.map((turn) => turn.follow_up_tools);
    };
    const given = [["set_follow_up"], ["set_follow_up"], undefined];
    const none = [undefined, undefined, undefined];
    expect(await toolsWhen("on")).toEqual(given);
    expect(await toolsWhen("record")).toEqual(none);
    // Told nothing, it goes by the constant: turning that on brings it back.
    expect(await toolsWhen()).toEqual(FOLLOW_UP_WAKING === "on" ? given : none);
    // The wait is given either way. In a DM it is refused, with what works
    // there instead.
    const wait = ["wait_for"];
    expect(queuedTurns.map((turn) => turn.wait_tools)).toEqual([
      wait,
      wait,
      wait,
    ]);
    // Each is refused where it may not, with why.
    const handing = [
      ...givingToolDefinitions(),
      ...personTurnToolDefinitions(false),
    ].map(({ name }) => name);
    expect(handing).toContain("scheduled_work");
    expect(handing).toContain("stop_work");
    expect(
      queuedTurns.map((turn) => turn.handoff_tools?.map(({ name }) => name)),
    ).toEqual([handing, handing, [...handing, TALK_RECORD_TOOL]]);
    // One who called may ask of another channel, from a channel or their DM.
    // This agent's app was approved for no search, nor for files.
    expect(queuedTurns.map((turn) => turn.channel_read_tools)).toEqual([
      ["read_channel"],
      ["read_channel"],
      ["read_channel"],
    ]);
    // A runtime that did not say it knows the draft is handed the four alone
    // when it takes the turn.
    const four = ["reply", "route_to_task", "spawn_task", "no_reply"] as const;
    expect(queuedTurns.map((turn) => turn.decision_tools)).toEqual([
      [...four, "propose_routine"],
      [...four, "propose_routine"],
      [...four],
    ]);
    // Its question calls who asked in a channel's thread, not in their DM.
    expect(queuedTurns.map((turn) => turn.reply_calls_asker)).toEqual([
      true,
      true,
      undefined,
    ]);
    // A person's turn reads no repository, wherever it is.
    for (const turn of queuedTurns) {
      expect(turn).not.toHaveProperty("repository_read_tools");
      expect(turn).not.toHaveProperty("tasks_read_files");
    }

    queuedTurns.length = 0;
    for (const scope of ["search:read.public", "files:read"]) {
      await mentionsIn("channel", undefined, [scope]).start(
        mention as never,
        async () => {},
      );
    }
    expect(
      queuedTurns.map((turn) => [
        turn.channel_read_tools,
        turn.tasks_read_files,
      ]),
    ).toEqual([
      [["read_channel", "search_channels"], undefined],
      [["read_channel"], true],
    ]);

    // Its tasks keep a time, whoever's agent it is.
    queuedTurns.length = 0;
    for (const team of ["team-1", null]) {
      const dm = mentionsIn("dm", undefined, [], team);
      await dm.start(mention as never, async () => {});
    }
    expect(
      queuedTurns.map((turn) => [turn.tasks_keep_times, turn.answer_expected]),
    ).toEqual([
      [true, true],
      [true, true],
    ]);
    // The assistant alone is not told how a person makes a task of their own.
    const scheduledWork = (newWork: boolean) =>
      personTurnToolDefinitions(newWork).find(
        ({ name }) => name === "scheduled_work",
      );
    expect(
      queuedTurns.map((turn) =>
        turn.handoff_tools?.find(({ name }) => name === "scheduled_work"),
      ),
    ).toEqual([scheduledWork(true), scheduledWork(false)]);
    expect(scheduledWork(true)).not.toEqual(scheduledWork(false));
  });
});
