import { describe, expect, test } from "bun:test";
import type {
  AgentRelease,
  ConversationId,
  ConversationTopicId,
} from "@werft-ai/contracts";
import {
  type ChannelReadJudgment,
  LOOK_AROUND_CHANNEL_OPEN_MS,
  type LookAroundChannel,
} from "@werft-ai/platform";
import { TURN_TAKE_MS } from "../api/conversation-runtime.ts";
import {
  TEST_CONNECTION_ID,
  TEST_MODEL,
  testCatalog,
} from "../testing/catalog.ts";
import {
  createLookAroundChannelWakes,
  lookAroundChannelRefusal,
} from "./look-around-channels.ts";

const NOW = new Date("2026-12-18T09:00:00.000Z");
const CREATED_AT = NOW.getTime() - 60_000;

const reader = {
  routine: {
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    installationId: crypto.randomUUID(),
    channelId: "C0MADE",
    instructions: "Find what is worth a fix.",
  },
  place: { teamId: "T1", channelKind: "public_channel" as const },
  conversationId: crypto.randomUUID() as ConversationId,
};
const channel: LookAroundChannel = {
  runId: crypto.randomUUID(),
  sourceId: crypto.randomUUID(),
  channelId: "C0SUPPORT",
  name: null,
  state: "queued",
  reason: null,
  attempt: 1,
  turnId: null,
  posts: 0,
  findings: [],
  createdAt: CREATED_AT,
  changedAt: CREATED_AT,
};
const release = () =>
  ({
    id: crypto.randomUUID(),
    connection_id: TEST_CONNECTION_ID,
    runtime_config_snapshot: { model: TEST_MODEL },
  }) as unknown as AgentRelease;

function wiring(
  options: {
    release?: AgentRelease | null;
    budgetStopped?: boolean;
    moved?: boolean;
    queueFails?: boolean;
  } = {},
) {
  const topicId = crypto.randomUUID() as ConversationTopicId;
  const asked = {
    wakes: [] as { turn: Record<string, unknown> }[],
    enqueue: [] as { turn: Record<string, unknown>; how: unknown }[],
    ended: [] as string[],
  };
  const wake = createLookAroundChannelWakes({
    store: {
      async wakeAtomic(input) {
        asked.wakes.push(input);
        return options.moved
          ? { outcome: "moved" }
          : { outcome: "issued", expiresAt: NOW, topicId };
      },
    },
    agents: {
      get: async () =>
        ({
          active_settings:
            options.release === undefined ? release() : options.release,
        }) as never,
    },
    budgets: {
      get: async () =>
        ({
          // Nearly used up, which stops nothing by itself.
          limit: { costUsd: 100 },
          usage: {
            costUsd: { spent: 90, stopped: options.budgetStopped === true },
          },
        }) as never,
    },
    calls: { providerRefused: async () => false } as never,
    async endTurn(turnId) {
      asked.ended.push(turnId);
    },
    queue: {
      async enqueue(turn, how) {
        if (options.queueFails) throw new Error("down");
        asked.enqueue.push({ turn: turn as Record<string, unknown>, how });
        return "queued";
      },
    },
    catalog: testCatalog(),
    runtimeKinds: ["claude_agent_sdk"],
    now: () => NOW,
  });
  return { ask: () => wake(reader, channel, "read it"), asked, topicId };
}

describe("how the Slack role's pass writes the turn that reads one channel", () => {
  test("queues the agent's own turn in a topic of its own, given the channel read and the report alone, never handed out once the run stopped waiting", async () => {
    const { ask, asked, topicId } = wiring();
    expect(await ask()).toBe("queued");
    const turnId = asked.wakes[0]?.turn.turnId;
    const [queued] = asked.enqueue;
    expect(queued?.turn).toMatchObject({
      turn_id: turnId,
      scope: {
        workspace_id: reader.routine.workspaceId,
        agent_id: reader.routine.agentId,
        conversation_id: reader.conversationId,
        topic_id: topicId,
      },
      model: TEST_MODEL,
      input: { text: "read it" },
      decision_tools: ["report_channel", "no_reply"],
      channel_read_tools: ["read_channel"],
    });
    expect(queued?.turn).not.toHaveProperty("repository_read_tools");
    expect(queued?.how).toMatchObject({
      attempt: 2,
      priorityClass: "scheduled",
      requester: { kind: "agent", id: reader.routine.agentId },
    });
    const by = queued?.how as { takeBy: Date; leaseBy: Date };
    expect(by.takeBy.getTime()).toBe(NOW.getTime() + TURN_TAKE_MS);
    expect(by.leaseBy.getTime()).toBe(CREATED_AT + LOOK_AROUND_CHANNEL_OPEN_MS);
  });

  test("an agent with no release this build can run, or a budget that stopped it, waits with no turn written", async () => {
    for (const options of [
      { release: null },
      { release: { ...release(), connection_id: "a-gone-connection" } },
      { release: { ...release(), runtime_config_snapshot: {} } },
      { budgetStopped: true },
    ]) {
      const { ask, asked } = wiring(options);
      expect(await ask()).toBe("wait");
      expect(asked.wakes).toEqual([]);
      expect(asked.enqueue).toEqual([]);
    }
  });

  test("a row another pass moved is left to it", async () => {
    const { ask, asked } = wiring({ moved: true });
    expect(await ask()).toBe("moved");
    expect(asked.enqueue).toEqual([]);
  });

  test("a turn the queue did not take is ended at once", async () => {
    const { ask, asked } = wiring({ queueFails: true });
    await expect(ask()).rejects.toThrow("down");
    expect(asked.ended).toEqual([asked.wakes[0]?.turn.turnId as string]);
  });
});

describe("[보안] why a watched channel is not read", () => {
  const judge = (judged: ChannelReadJudgment, kind?: "private_channel") => {
    const asked: unknown[] = [];
    const refusal = lookAroundChannelRefusal({
      async judge(turn, channelId) {
        asked.push({ turn, channelId });
        return judged;
      },
    });
    const at =
      kind === undefined
        ? reader
        : { ...reader, place: { ...reader.place, channelKind: kind } };
    return { said: refusal(at, "C0SUPPORT"), asked };
  };
  const refused = (
    reason: Extract<ChannelReadJudgment, { outcome: "refused" }>["reason"],
  ): ChannelReadJudgment => ({ outcome: "refused", reason, channel: null });

  test("is judged as the agent's own turn in the routine's channel", async () => {
    const open = { outcome: "open" } as ChannelReadJudgment;
    for (const kind of [undefined, "private_channel"] as const) {
      const { said, asked } = judge(open, kind);
      expect(await said).toBeNull();
      expect(asked).toMatchObject([
        {
          channelId: "C0SUPPORT",
          turn: {
            requester: { kind: "agent", id: reader.routine.agentId },
            place: {
              kind: "channel",
              channelId: "C0MADE",
              private: kind !== undefined,
            },
          },
        },
      ]);
    }
  });

  test("is said as the gate refused it, and a channel not to be seen as private", async () => {
    for (const reason of [
      "external_shared",
      "sharing_unconfirmed",
      "channel_off",
      "not_in_channel",
      "outsiders_here",
      "unavailable",
    ] as const) {
      expect(await judge(refused(reason)).said).toBe(reason);
    }
    for (const reason of ["private_elsewhere", "not_found"] as const) {
      expect(await judge(refused(reason)).said).toBe("private_channel");
    }
  });
});
