import { describe, expect, jest, test } from "bun:test";
import {
  conversationIdSchema,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  SLACK_CHANNEL_INTERNAL_FRESH_MS,
} from "@werft-ai/contracts";
import {
  createConversationRuntimeTurns,
  createMemoryConversationTurnQueue,
  type SessionPlaceOf,
} from "@werft-ai/platform";
import { createSlackChannelSharingReader } from "./slack-channel-sharing.ts";
import {
  SLACK_HTTP_TIMEOUT_MS,
  SlackApiError,
  SlackRateLimitedError,
} from "./slack-config-api.ts";
import {
  createSlackSessionPlaceObserver,
  type SlackPlaceChannel,
} from "./slack-session-place.ts";

const NOW = 1_000_000_000;
const ago = (ms: number) => new Date(NOW - ms);
const channel = (
  channelId: string,
  over: Partial<SlackPlaceChannel> = {},
): SlackPlaceChannel => ({
  workspaceId: "ws-1",
  agentId: "agent-1",
  installationId: "inst-1",
  teamId: "T0TEAM",
  channelId,
  surfaceKind: "public_channel",
  externalShared: false,
  externalSharedAt: ago(1_000),
  ...over,
});

function observer(
  channels: SlackPlaceChannel[],
  answer: (channelId: string) => Promise<"internal" | "external">,
  guests: () => Promise<"absent"> = async () => "absent",
) {
  const lookedUp: [string, number][] = [];
  const asked: string[] = [];
  const recorded: [string, boolean][] = [];
  const unconfirmed: string[] = [];
  const bindings = {
    recordExternalShared: async (
      _agentId: string,
      channelId: string,
      shared: boolean,
    ) => {
      recorded.push([channelId, shared]);
      return shared ? ("external" as const) : ("internal" as const);
    },
    unconfirmExternalShared: async (_agentId: string, channelId: string) => {
      unconfirmed.push(channelId);
    },
  };
  const of: SessionPlaceOf[] = [];
  const place = createSlackSessionPlaceObserver({
    channels: async (placeOf) => {
      of.push(placeOf);
      return channels;
    },
    // The reader the api role asks with, the agent's own app and token.
    sharing: createSlackChannelSharingReader({
      apps: { findForAgent: async () => ({ id: "app-1" }) as never },
      secrets: { get: async () => "bot-token-test" as never },
      slack: {
        channelSharing: async (_token, channelId) => {
          asked.push(channelId);
          return { sharing: await answer(channelId), organizations: [] };
        },
      },
      bindings,
    }),
    bindings,
    guests: {
      guestsWithin: async (question, waitMs) => {
        lookedUp.push([question.channelId, waitMs]);
        return guests();
      },
    },
    now: () => NOW,
  });
  return { place, asked, recorded, unconfirmed, of, lookedUp };
}

describe("createSlackSessionPlaceObserver", () => {
  test("a turn asks about every channel of the session not known shared: a DM, a share kept as the audience keeps one, and a channel its surface already asked about are not asked", async () => {
    const { place, asked, recorded } = observer(
      [
        channel("C0FRESH"),
        channel("C0NEVER", { externalSharedAt: null }),
        channel("C0OLD", {
          externalSharedAt: ago(SLACK_CHANNEL_INTERNAL_FRESH_MS + 1),
        }),
        channel("C0SHARED", { externalShared: true }),
        channel("C0SHAREDOLD", {
          externalShared: true,
          externalSharedAt: ago(SLACK_CHANNEL_INTERNAL_FRESH_MS + 1),
        }),
        channel("D0PERSON", { surfaceKind: "dm" }),
        channel("C0ASKED"),
        channel("C0FRESH"),
      ],
      async () => "internal",
    );
    await place.observe(
      { sessionId: "sess-1" },
      { asked: ["C0ASKED"], staleOnly: false },
    );
    expect(asked).toEqual(["C0FRESH", "C0NEVER", "C0OLD", "C0SHAREDOLD"]);
    expect(recorded).toEqual([
      ["C0FRESH", false],
      ["C0NEVER", false],
      ["C0OLD", false],
      ["C0SHAREDOLD", false],
    ]);
  });

  test("for a connected tool's call only a word grown old, or none, is asked of, shared or not", async () => {
    const { place, asked } = observer(
      [
        channel("C0FRESH"),
        channel("C0NEVER", { externalSharedAt: null }),
        channel("C0OLD", {
          externalSharedAt: ago(SLACK_CHANNEL_INTERNAL_FRESH_MS + 1),
        }),
        channel("C0SHAREDOLD", {
          externalShared: true,
          externalSharedAt: ago(SLACK_CHANNEL_INTERNAL_FRESH_MS + 1),
        }),
      ],
      async () => "internal",
    );
    await place.observe(
      { sessionId: "sess-1" },
      { asked: [], staleOnly: true },
    );
    expect(asked).toEqual(["C0NEVER", "C0OLD", "C0SHAREDOLD"]);
  });

  test("a word of not shared holds five minutes: told 4m59s ago it is not asked about for an MCP call, told 5m01s ago it is", async () => {
    const { place, asked } = observer(
      [
        channel("C0JUSTFRESH", { externalSharedAt: ago(4 * 60_000 + 59_000) }),
        channel("C0JUSTOLD", { externalSharedAt: ago(5 * 60_000 + 1_000) }),
      ],
      async () => "internal",
    );
    await place.observe(
      { sessionId: "sess-1" },
      { asked: [], staleOnly: true },
    );
    expect(asked).toEqual(["C0JUSTOLD"]);
  });

  test("a channel shared since with no event is recorded shared on the ask", async () => {
    const { place, recorded, unconfirmed } = observer(
      [channel("C0OPS")],
      async () => "external",
    );
    await place.observe(
      { sessionId: "sess-1" },
      { asked: [], staleOnly: false },
    );
    expect(recorded).toEqual([["C0OPS", true]]);
    expect(unconfirmed).toEqual([]);
  });

  test("Slack not answering, its 429 included, unconfirms the channel and records no answer", async () => {
    for (const error of [
      new SlackRateLimitedError("conversations.info", 30),
      new SlackApiError("conversations.info", "timeout", false),
    ]) {
      const { place, recorded, unconfirmed } = observer(
        [channel("C0OPS")],
        async () => {
          throw error;
        },
      );
      await place.observe(
        { sessionId: "sess-1" },
        { asked: [], staleOnly: false },
      );
      expect(recorded).toEqual([]);
      expect(unconfirmed).toEqual(["C0OPS"]);
    }
  });

  test("settling a place reads who is in each channel not known shared, a direct message's aside, and holds the turn for one Slack timeout at most", async () => {
    const channels = [
      channel("C0OPS"),
      channel("G0GROUP", { surfaceKind: "private_channel" }),
      channel("C0SHARED", { externalShared: true }),
      channel("D0PERSON", { surfaceKind: "dm" }),
    ];
    const read = observer(channels, async () => "internal");
    await read.place.settle({ sessionId: "sess-1" });
    expect(read.lookedUp).toEqual([
      ["C0OPS", SLACK_HTTP_TIMEOUT_MS],
      ["G0GROUP", SLACK_HTTP_TIMEOUT_MS],
    ]);
    // A turn taken has them read behind it, and does not wait.
    const taken = observer(
      channels,
      async () => "internal",
      () => new Promise(() => {}),
    );
    await taken.place.observe(
      { sessionId: "sess-1" },
      { asked: [], staleOnly: false },
    );
    await Bun.sleep(0);
    expect(taken.lookedUp).toEqual(read.lookedUp);

    jest.useFakeTimers();
    try {
      let settled = false;
      const held = taken.place.settle({ sessionId: "sess-1" }).then(() => {
        settled = true;
      });
      jest.advanceTimersByTime(SLACK_HTTP_TIMEOUT_MS - 1);
      await Promise.resolve();
      expect(settled).toBe(false);
      jest.advanceTimersByTime(1);
      await held;
    } finally {
      jest.useRealTimers();
    }
  });

  test("a session not made yet under a conversation asks about the conversation's channel: shared with no event is recorded shared, no answer unconfirms it", async () => {
    const unmade = { agentId: "agent-1", parentConversationId: "conv-1" };
    const shared = observer([channel("C0OPS")], async () => "external");
    await shared.place.observe(unmade, { asked: [], staleOnly: false });
    // Once for the shares and once for the people.
    expect(shared.of).toEqual([unmade, unmade]);
    expect(shared.recorded).toEqual([["C0OPS", true]]);
    const silent = observer([channel("C0OPS")], async () => {
      throw new SlackApiError("conversations.info", "timeout", false);
    });
    await silent.place.observe(unmade, { asked: [], staleOnly: false });
    expect(silent.unconfirmed).toEqual(["C0OPS"]);
  });

  // Its folders in both, or their read would not be waited for.
  for (const takes of [
    ["beats_at_once", "memory_folders"],
    ["memory_folders"],
  ]) {
    test(`a turn whose people are still being read when the wait for them ends is still its runtime's to beat for, one that takes ${JSON.stringify(takes)}`, async () => {
      const { place } = observer(
        [channel("C0OPS")],
        async () => "internal",
        () => new Promise(() => {}),
      );
      let clock = NOW;
      const turns = createConversationRuntimeTurns({
        queue: createMemoryConversationTurnQueue(),
        now: () => new Date(clock),
        memory: async () => {
          await place.settle({
            agentId: "agent-1",
            parentConversationId: "conv-1",
          });
          return null;
        },
      });
      const runtimeId = conversationRuntimeIdSchema.parse(crypto.randomUUID());
      const turnId = conversationTurnIdSchema.parse(crypto.randomUUID());
      const input = { id: crypto.randomUUID(), text: "hi" };
      await turns.queue.enqueue(
        {
          turn_id: turnId,
          scope: {
            workspace_id: crypto.randomUUID(),
            agent_id: crypto.randomUUID(),
            conversation_id: conversationIdSchema.parse(crypto.randomUUID()),
            topic_id: conversationTopicIdSchema.parse(crypto.randomUUID()),
          },
          model: "claude-haiku-5-5",
          provider: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.com",
            auth: { kind: "egress_token", token: crypto.randomUUID() },
          },
          call: { max_tokens: 1_024 },
          input,
          fresh_input: input,
        },
        {
          inputId: conversationInputIdSchema.parse(crypto.randomUUID()),
          attempt: 1,
          priorityClass: "called",
          requester: { kind: "user", id: "U0ASKER" },
          takeBy: new Date(clock + 30_000),
          now: new Date(clock),
        },
      );
      jest.useFakeTimers();
      try {
        const poll = turns.nextTurn({ runtimeId, waitMs: 0, takes });
        for (let ms = 0; ms < SLACK_HTTP_TIMEOUT_MS; ms += 100) {
          for (let n = 0; n < 20; n += 1) await Promise.resolve();
          clock += 100;
          jest.advanceTimersByTime(100);
        }
        const turn = await poll;
        if (turn === null) throw new Error("no turn");
        expect(
          await turns.beat({
            runtimeId,
            leases: [{ turnId, leaseId: turn.lease_id }],
          }),
        ).toEqual([]);
      } finally {
        jest.useRealTimers();
      }
    });
  }
});
