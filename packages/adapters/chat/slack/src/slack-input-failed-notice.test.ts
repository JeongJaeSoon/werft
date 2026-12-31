import { describe, expect, test } from "bun:test";
import {
  SLACK_INBOUND_MAX_ATTEMPTS,
  type SlackNotice,
} from "@werft-ai/contracts";
import {
  createThreadSessionRouter,
  type SessionLinkRecord,
  type SurfaceInboundClaim,
} from "@werft-ai/platform";
import type { SlackNoticeSink } from "./slack-notice-sink.ts";
import { slackThreadNoticeEntry } from "./slack-outbox-enqueue.ts";
import { createSlackSessionHandler } from "./slack-session-handler.ts";
import { githubConnectNotice } from "./slack-start-refusals.ts";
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
      waitsForPerson: () => false,
      hiddenWork: () => null,
      hiddenByAdmin: () => null,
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

  test("only a new post in a channel is answered in the channel itself", async () => {
    const shownInChannel = async (event: Record<string, unknown>) => {
      const { receive, notices } = harness({ found: link });
      await expect(receive(event, 5)).rejects.toThrow();
      return notices[0]?.aloneInChannel ?? false;
    };

    expect(await shownInChannel(MENTION)).toBe(true);
    expect(await shownInChannel({ ...MENTION, ...REPLY })).toBe(false);
    expect(await shownInChannel({ channel_type: "im", channel: "D1" })).toBe(
      false,
    );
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

describe("a start a missing GitHub piece refused: the thread's connect card", () => {
  const urls = {
    app: "https://console.example/settings/workspace/integrations/github",
    agent: (agentId: string) =>
      `https://console.example/agents/${agentId}?tab=github`,
  };

  test.each([
    {
      refusal: "app_missing" as const,
      message: "githubAppMissing",
      text: "PR을 열려면 이 저장소에 GitHub App이 필요해요. 연결은 워크스페이스 오너가 할 수 있어요. 연결한 뒤 다시 불러 주세요.",
      url: "https://console.example/settings/workspace/integrations/github",
    },
    {
      refusal: "repository_not_chosen" as const,
      message: "githubRepositoryNotChosen",
      text: "이 에이전트가 쓸 저장소가 아직 골라지지 않았어요. 저장소는 에이전트 관리자가 고를 수 있어요. 연결한 뒤 다시 불러 주세요.",
      url: "https://console.example/agents/agent-1?tab=github",
    },
    {
      refusal: "unknown" as const,
      message: "githubSetupUnknown",
      text: "이 에이전트가 쓸 수 있는 저장소가 없거나(저장소를 고르지 않았거나, 카탈로그에서 빠졌거나, 워크스페이스 상한이 허용하지 않아요) 에이전트의 GitHub 설정을 읽을 수 없어 시작하지 못했어요. 연결은 워크스페이스 오너나 에이전트 관리자가 할 수 있어요. 연결한 뒤 다시 불러 주세요.",
      url: "https://console.example/agents/agent-1?tab=github",
    },
  ])(
    "$refusal: who connects it and where",
    ({ refusal, message, text, url }) => {
      const notice = githubConnectNotice(refusal, "agent-1", urls);
      expect(notice).toEqual({
        message: message as SlackNotice["message"],
        link_url: url,
      });
      const entry = slackThreadNoticeEntry(
        {
          workspaceId: "ws",
          agentId: "agent-1",
          installationId: "inst",
          slackAppId: "A1",
          teamId: "T1",
          channelId: "C1",
          threadTs: "1.0",
          sessionId: null,
          sessionLinkId: "link-1",
          notice,
          onceKey: "inst:C1:1.0:github_connect",
          connectCard: true,
        },
        "ko",
      );
      expect(entry.kind).toBe("failure_notice");
      expect(entry.body.blocks).toEqual([
        {
          type: "context",
          elements: [{ type: "mrkdwn", text: `🚫 ${text}`, verbatim: true }],
        },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              action_id: "prompt.open_web",
              text: { type: "plain_text", text: "콘솔에서 연결", emoji: false },
              url,
            },
          ],
        },
      ]);
    },
  );

  test("with no console the card has no button and its words go as a line", () => {
    const notice = githubConnectNotice("app_missing", "agent-1", undefined);
    expect(notice).toEqual({ message: "githubAppMissing" });
    const entry = slackThreadNoticeEntry(
      {
        workspaceId: "ws",
        agentId: "agent-1",
        installationId: "inst",
        slackAppId: "A1",
        teamId: "T1",
        channelId: "C1",
        threadTs: "1.0",
        sessionId: null,
        sessionLinkId: "link-1",
        notice,
        onceKey: "inst:C1:1.0:github_connect",
        connectCard: true,
      },
      "en",
    );
    expect(entry.body).toEqual({
      tells: "githubAppMissing",
      text: "Opening a pull request needs the GitHub App on this repository. A workspace owner can connect it. Mention me again once it is connected.",
      locale: "en",
      under_stop: "goes",
    });
  });
});
