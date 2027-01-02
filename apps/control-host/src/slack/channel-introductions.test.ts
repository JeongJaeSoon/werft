import { describe, expect, test } from "bun:test";
import type {
  AgentRelease,
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type { DueChannelIntroduction } from "@werft-ai/platform";
import { TURN_TAKE_MS } from "../api/conversation-runtime.ts";
import {
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testCatalog,
} from "../testing/catalog.ts";
import {
  type ChannelIntroductionTurnIssue,
  createChannelIntroductionWakes,
  introductionChannelReader,
} from "./channel-introductions.ts";

const NOW = new Date("2026-12-18T09:00:00.000Z");
const QUEUED_AT = Date.parse("2026-12-18T01:00:00.000Z");

const introOf = (): DueChannelIntroduction => ({
  installationId: crypto.randomUUID(),
  channelId: "C0INTRO",
  workspaceId: crypto.randomUUID(),
  agentId: crypto.randomUUID(),
  teamId: "T1",
  state: "queued",
  invitedAt: QUEUED_AT,
  invited: true,
  emoji: false,
  quiet: false,
  fixedLanguage: null,
  inviterLanguage: null,
  queuedAt: QUEUED_AT,
  changedAt: QUEUED_AT,
  attempt: 0,
  turnId: null,
  conversationId: null,
  topicId: null,
});

const release = () =>
  ({
    id: crypto.randomUUID(),
    connection_id: TEST_CONNECTION_ID,
    runtime_config_snapshot: { model: TEST_MODEL },
  }) as unknown as AgentRelease;

/** The waker over fakes that keep what each was asked. */
function wiring(
  options: {
    release?: AgentRelease | null;
    budget?: "takes" | "stopped" | "none";
    issued?: Awaited<ReturnType<ChannelIntroductionTurnIssue>>;
  } = {},
) {
  const token = crypto.randomUUID();
  const placed = {
    conversationId: crypto.randomUUID() as ConversationId,
    topicId: crypto.randomUUID() as ConversationTopicId,
  };
  const asked = {
    placed: 0,
    issue: [] as Parameters<ChannelIntroductionTurnIssue>[0][],
    enqueue: [] as { turn: Record<string, unknown>; how: unknown }[],
    budget: [] as [string, string][],
  };
  const wake = createChannelIntroductionWakes({
    store: {
      async placeAtomic() {
        asked.placed += 1;
        return placed;
      },
    },
    agents: {
      async get() {
        return {
          agent: { managing_team_id: crypto.randomUUID() },
          active_settings:
            options.release === undefined ? release() : options.release,
        } as never;
      },
    },
    budgets: {
      async get(workspaceId, agentId) {
        asked.budget.push([workspaceId, agentId]);
        return {
          // Nearly used up, which stops nothing by itself.
          limit: { costUsd: options.budget === "none" ? 0 : 100 },
          usage: {
            costUsd: {
              spent: 90,
              stopped: (options.budget ?? "takes") !== "takes",
            },
          },
        } as never;
      },
    },
    async issue(input) {
      asked.issue.push(input);
      return options.issued ?? { outcome: "issued", token };
    },
    async endTurn() {},
    queue: {
      async enqueue(turn, how) {
        asked.enqueue.push({ turn: turn as Record<string, unknown>, how });
        return "queued";
      },
    },
    catalog: testCatalog(),
    runtimeKinds: ["claude_agent_sdk"],
    now: () => NOW,
  });
  return { wake, asked, placed, token };
}

const how = {
  attempt: 2,
  text: "the introduction's input",
  sources: [{ ts: "1.0", slackUserId: "U0WRITER" }],
};

describe("how the Slack role's pass writes an introduction's turn", () => {
  test("queues the agent's own turn, scheduled, given only the tools to introduce or stay quiet, never handed out past its day", async () => {
    const { wake, asked, placed, token } = wiring();
    const intro = introOf();
    const woke = await wake(intro, how);
    const turnId = asked.issue[0]?.turnId as ConversationTurnId;
    expect(woke).toEqual({ outcome: "queued", turnId });
    expect(asked.budget).toEqual([[intro.workspaceId, intro.agentId]]);
    expect(asked.issue[0]).toMatchObject({
      intro: { ...intro, ...placed },
      sources: how.sources,
    });
    expect(asked.enqueue).toHaveLength(1);
    const [queued] = asked.enqueue;
    expect(queued?.turn).toMatchObject({
      turn_id: turnId,
      scope: {
        workspace_id: intro.workspaceId,
        agent_id: intro.agentId,
        conversation_id: placed.conversationId,
        topic_id: placed.topicId,
      },
      model: TEST_MODEL,
      provider: { auth: { kind: "egress_token", token } },
      decision_tools: ["introduce", "no_reply"],
    });
    expect(queued?.how).toMatchObject({
      attempt: 2,
      priorityClass: "scheduled",
      requester: { kind: "agent", id: intro.agentId },
    });
    // Bun's toMatchObject takes any two dates as equal.
    const by = queued?.how as { takeBy: Date; leaseBy: Date };
    expect(by.takeBy.getTime()).toBe(NOW.getTime() + TURN_TAKE_MS);
    expect(by.leaseBy.getTime()).toBe(
      new Date("2026-12-19T01:00:00.000Z").getTime(),
    );
  });

  test.each<[string, Parameters<typeof wiring>[0]]>([
    ["an agent with no release", { release: null }],
    ["a budget that stopped the agent", { budget: "stopped" }],
    [
      "a connection gone from the catalog",
      { issued: { outcome: "unavailable" } },
    ],
    [
      "a message read for it deleted since",
      { issued: { outcome: "source_deleted" } },
    ],
  ])("%s: it waits, with no turn queued", async (_name, options) => {
    const { wake, asked } = wiring(options);
    expect(await wake(introOf(), how)).toEqual({ outcome: "wait" });
    expect(asked.enqueue).toEqual([]);
  });

  test("an agent with a budget of 0 is greeted and no turn is written", async () => {
    const none = wiring({ budget: "none" });
    expect(await none.wake(introOf(), how)).toEqual({ outcome: "no_budget" });
    expect(none.asked.placed).toBe(0);
    expect(none.asked.issue).toEqual([]);
    expect(none.asked.enqueue).toEqual([]);
  });

  test("an agent with no release waits even when its budget is 0", async () => {
    const { wake } = wiring({ release: null, budget: "none" });
    expect(await wake(introOf(), how)).toEqual({ outcome: "wait" });
  });

  test("no topic is written for an agent that cannot run the turn", async () => {
    const { wake, asked } = wiring({ release: null });
    await wake(introOf(), how);
    expect(asked.placed).toBe(0);
  });

  test("a channel no longer to introduce is withdrawn, and one another pass moved is left to it", async () => {
    for (const outcome of ["withdrawn", "moved"] as const) {
      const { wake, asked } = wiring({ issued: { outcome } });
      expect(await wake(introOf(), how)).toEqual({ outcome });
      expect(asked.enqueue).toEqual([]);
    }
  });
});

test("an introduction is given none of the messages an agent may not read", async () => {
  const intro = introOf();
  const [withheld, other] = ["1765000100.000100", "1765000200.000200"];
  const read = await introductionChannelReader({
    slack: {
      channelAbout: async () => ({ name: "pay", topic: "", purpose: "" }),
      channelHistory: async () => ({
        messages: [other, withheld].map((ts) => ({
          ts,
          text: `said at ${ts}`,
          user: "U0PERSON",
        })),
        more: false,
      }),
    },
    botToken: async () => crypto.randomUUID(),
    reads: {
      withheldAmong: async (workspaceId, places) =>
        workspaceId === intro.workspaceId
          ? places.filter(
              ({ teamId, channelId, ts }) =>
                teamId === intro.teamId &&
                channelId === intro.channelId &&
                ts === withheld,
            )
          : [],
    },
    logger: { warn: () => {} },
  })(intro);
  expect(read?.messages.map(({ ts }) => ts)).toEqual([other]);
});
