import { describe, expect, test } from "bun:test";
import { SLACK_INBOUND_MAX_ATTEMPTS } from "@werft-ai/contracts";
import {
  createThreadSessionRouter,
  type SessionLinkRecord,
  type SurfaceInboundClaim,
} from "@werft-ai/platform";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import { createSlackSessionHandler } from "./slack-session-handler.ts";
import { createMemorySlackNoticeSink } from "./testing/slack-fakes.ts";

const BOT = "U0BOT";
const SLACK_DOWN = "slack is down";

const link: SessionLinkRecord = {
  id: "link-1",
  workspaceId: "ws",
  installationId: "inst",
  surfaceBindingId: "bind",
  surfaceRef: "C1:1.0",
  channelId: "C1",
  threadId: "1.0",
  openedByTs: "1.0",
  agentId: "agent",
  releaseId: "rel",
  sessionId: "sess",
  createdBy: null,
  revokedAt: null,
};

/**
 * The handler fails at the missing bot token, the first step after the
 * mention gate and the thread's route, so each case sees only what is said
 * about the failure.
 */
function harness(
  options: { found?: SessionLinkRecord | null; sink?: SlackNoticeSink } = {},
) {
  const memory = createMemorySlackNoticeSink();
  const handler = createSlackSessionHandler({
    threadSessions: createThreadSessionRouter({
      links: {
        slackTurn: () => Promise.resolve(null),
        find: () => options.found ?? null,
      } as never,
      sessions: {} as never,
      conversations: {} as never,
    }),
    agents: {
      resolveSlackEvent: () => ({
        status: "resolved",
        workspaceId: "ws",
        agentId: "agent",
        identity: { id: "id", revision: 1 },
        installationId: "inst",
        botUserId: BOT,
        credentialRef: "ref",
        allowedBotUserIds: [],
        werftBotUserIds: [],
      }),
    },
    botTurns: {
      reset: () => Promise.resolve(),
      release: () => Promise.resolve(),
      claim: () => Promise.resolve({ outcome: "counted" as const }),
    },
    buffer: {
      place: () =>
        Promise.resolve({
          rollout: "shadow",
          agentActive: true,
          channelState: "active",
        }),
    },
    boundReplies: {
      stoppedWork: () => null,
      hiddenWork: () => null,
      heldSince: () => null,
      holdFrom: () => undefined,
      deletedPosts: () => [],
      answeredUnasked: () => Promise.resolve(false),
      takenByTurn: () => Promise.resolve(false),
      engagedBefore: () => Promise.resolve(false),
    },
    sessionLinks: {
      slackTurn: () => Promise.resolve(null),
      find: () => options.found ?? null,
    },
    bindings: {
      resolveSlackChannel: () => null,
      ensureDmBinding: () => null,
    },
    settings: { getSettings: () => null },
    botToken: () => {
      throw new Error(SLACK_DOWN);
    },
    notices: options.sink ?? memory.sink,
    logger: { info() {}, warn() {} },
  } as never);
  const receive = (
    event: Record<string, unknown>,
    attempts: number,
  ): Promise<unknown> =>
    handler({
      id: "row-1",
      eventId: "Ev1",
      appId: "A1",
      teamId: "T1",
      agentId: "agent",
      workspaceId: "ws",
      slackAppId: "sa",
      attempts,
      payload: {
        event: {
          type: "message",
          channel: "C1",
          ts: "2.0",
          user: "U1",
          text: "hello",
          channel_type: "channel",
          ...event,
        },
      },
    } as unknown as SurfaceInboundClaim);
  return { receive, notices: memory.notices };
}

const MENTION = { text: `<@${BOT}> please look` };
const REPLY = { thread_ts: "1.0", ts: "2.0" };

describe("a post the agent was asked to handle, failing on its last try", () => {
  test("the last try is the fifth", () => {
    expect(SLACK_INBOUND_MAX_ATTEMPTS).toBe(5);
  });

  test("a mention is told once, in the thread, with the failed notice, and its error still ends the row", async () => {
    const { receive, notices } = harness();

    await expect(receive(MENTION, 5)).rejects.toThrow();

    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      workspaceId: "ws",
      agentId: "agent",
      installationId: "inst",
      slackAppId: "sa",
      teamId: "T1",
      channelId: "C1",
      threadTs: "2.0",
      slackUserId: "U1",
      reason: "input_failed",
      notice: { message: "failed" },
      onceKey: "inst:C1:2.0:U1:input_failed:2.0",
      threadIfRefused: true,
    });
  });

  test("a try before the last says nothing", async () => {
    for (const attempts of [1, 2, 3, 4]) {
      const { receive, notices } = harness();
      await expect(receive(MENTION, attempts)).rejects.toThrow();
      expect([attempts, notices.length]).toEqual([attempts, 0]);
    }
  });

  test("the same event taken twice, or its app_mention twin, is told once", async () => {
    const { receive, notices } = harness();

    await expect(receive(MENTION, 5)).rejects.toThrow();
    await expect(receive(MENTION, 5)).rejects.toThrow();
    await expect(
      receive({ ...MENTION, type: "app_mention" }, 5),
    ).rejects.toThrow();

    expect(notices).toHaveLength(1);
  });

  test("another post of the thread is told again", async () => {
    const { receive, notices } = harness();

    await expect(receive(MENTION, 5)).rejects.toThrow();
    await expect(receive({ ...MENTION, ts: "3.0" }, 5)).rejects.toThrow();

    expect(notices.map((notice) => notice.onceKey)).toEqual([
      "inst:C1:2.0:U1:input_failed:2.0",
      "inst:C1:3.0:U1:input_failed:3.0",
    ]);
  });

  test("a DM and a reply in a bound thread are told", async () => {
    const dm = harness();
    await expect(
      dm.receive({ channel_type: "im", channel: "D1" }, 5),
    ).rejects.toThrow();
    expect(dm.notices).toHaveLength(1);

    const bound = harness({ found: link });
    await expect(bound.receive(REPLY, 5)).rejects.toThrow();
    expect(bound.notices).toHaveLength(1);
    expect(bound.notices[0]).toMatchObject({
      threadTs: "1.0",
      notice: { message: "failed" },
    });
  });

  test("talk that did not ask the agent, and a bot, are not told", async () => {
    const talk = harness();
    await talk.receive({}, 5).catch(() => undefined);
    expect(talk.notices).toHaveLength(0);

    const fromBot = harness();
    await fromBot
      .receive({ ...MENTION, bot_id: "B1", user: "U9" }, 5)
      .catch(() => undefined);
    expect(fromBot.notices).toHaveLength(0);
  });

  test("a notice that cannot be recorded does not hide the error that failed the post", async () => {
    const { receive } = harness({
      sink: {
        record: () => Promise.reject(new Error("outbox is down")),
        recordInThread: () => Promise.resolve(),
        threadEntry: () => Promise.reject(new Error("not asked")),
      },
    });

    await expect(receive(MENTION, 5)).rejects.toThrow(SLACK_DOWN);
  });
});
