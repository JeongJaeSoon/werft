import { expect, test } from "bun:test";
import {
  hiddenConversationsEn,
  hiddenConversationsJa,
  hiddenConversationsKo,
} from "../apps/web/src/i18n/hidden-conversations.ts";
import { createSlackSessionHandler } from "../packages/adapters/chat/slack/src/slack-session-handler.ts";
import { createMemorySlackNoticeSink } from "../packages/adapters/chat/slack/src/testing/slack-fakes.ts";
import { hidingIsAskedFor } from "../packages/adapters/runtimes/claude/src/repository-instructions.ts";
import { threadCommandOf } from "../packages/platform/src/surface/thread-command.ts";

test.each([
  ["en", hiddenConversationsEn],
  ["ja", hiddenConversationsJa],
  ["ko", hiddenConversationsKo],
] as const)(
  "%s: what an agent tells a person to send or press to ask for hiding is what Slack and the console take",
  (locale, words) => {
    const text = hidingIsAskedFor({ locale, page: true, mention: false });
    const told = [...text.matchAll(/`([^`]+)`/g)].map(
      ([, said = ""]) => threadCommandOf(said)?.name,
    );
    expect(told).toEqual(["hide"]);
    expect(text).toContain(`presses ${words["hiddenConversations.ask"]} on`);
  },
);

const BOT = "U0BOT";

/** The post of a person who does as the agent tells them. */
function postAsTold(guide: string): string {
  const words = /`([^`]+)`/.exec(guide)?.[1] ?? "";
  return guide.includes("mentions you in its Slack thread")
    ? `<@${BOT}> ${words}`
    : words;
}

/** What Slack's inbound handler makes of the starter's post in their thread. */
async function sent(text: string, place: "channel" | "dm") {
  const memory = createMemorySlackNoticeSink();
  const binding = {
    id: "bind",
    status: "ready",
    mode: "on",
    listen: "free",
    approvedAt: null,
    channelKind: place === "dm" ? "dm" : "public_channel",
  };
  const none = async () => null;
  const never = async () => false;
  const handler = createSlackSessionHandler({
    threadSessions: {
      route: async () => ({ link: null, sessionId: null }),
      conversationOf: async () => ({ id: "conversation" }),
      topicOf: async () => "topic",
    },
    agents: {
      resolveSlackEvent: async () => ({
        status: "resolved",
        workspaceId: "workspace",
        agentId: "agent",
        identity: { id: "identity", revision: 1 },
        installationId: "installation",
        botUserId: BOT,
        allowedBotUserIds: [],
        werftBotUserIds: [BOT],
      }),
    },
    authorization: {
      authorize: async () => ({ outcome: "allow", reason_code: "ok" }),
    },
    links: {
      resolveLinkedSubject: async () => ({
        status: "linked",
        userId: "user",
        linkedAccount: { id: "account", revision: 1 },
      }),
    },
    hides: {
      toldOf: async () => ({
        mayAsk: true,
        request: null,
        hidden: null,
      }),
    },
    buffer: {
      place: async () => ({
        rollout: "on",
        agentActive: true,
        channelState: "active",
      }),
      engagedThread: async () => true,
    },
    bindings: {
      ensureDmBinding: async () => binding,
      findLiveSlackChannel: async () => binding,
      resolveSlackChannel: async () => binding,
      findPendingApproval: none,
    },
    settings: { getSettings: none },
    audience: { unheardReason: none, channelSharing: none },
    botToken: async () => "token",
    slack: {
      channelKind: async () => "channel",
      userInfo: async (_token: string, id: string) => ({ id, team_id: "T1" }),
    },
    boundReplies: {
      hiddenByAdmin: none,
      hiddenWork: none,
      deletedPosts: async () => [],
      answeredUnasked: never,
      takenByTurn: never,
      engagedBefore: never,
    },
    sessionLinks: { slackTurn: none, closedSessions: async () => [] },
    threadConversations: {
      conversationOf: async () => ({ turn: null, muted: false }),
    },
    notices: memory.sink,
    logger: { info: () => {}, warn: () => {} },
    connectUrl: "https://werft.example/connect",
  } as never);
  const receipt = await handler({
    id: "row",
    eventId: "Ev1",
    appId: "A1",
    teamId: "T1",
    agentId: "agent",
    workspaceId: "workspace",
    slackAppId: "app",
    attempts: 1,
    receivedAt: new Date(),
    payload: {
      event: {
        type: "message",
        channel: place === "dm" ? "D1" : "C1",
        channel_type: place === "dm" ? "im" : "channel",
        ts: "2.0",
        thread_ts: "1.0",
        user: "U1",
        text,
      },
    },
  } as never);
  return {
    told: memory.notices.map(({ notice }) => notice.message),
    judged: receipt !== undefined && "buffered" in receipt,
  };
}

test.each(["en", "ja", "ko"] as const)(
  "%s: a person who sends what the agent told them is asked to confirm, in a channel's thread and in a DM",
  async (locale) => {
    const inChannel = postAsTold(
      hidingIsAskedFor({ locale, page: false, mention: true }),
    );
    expect(await sent(inChannel, "channel")).toEqual({
      told: ["hideAsk"],
      judged: false,
    });
    const inDm = postAsTold(
      hidingIsAskedFor({ locale, page: true, mention: false }),
    );
    expect(await sent(inDm, "dm")).toEqual({
      told: ["hideAsk"],
      judged: false,
    });
    // Why a channel's guide names the mention.
    expect(await sent(inDm, "channel")).toEqual({ told: [], judged: true });
  },
);

test("an agent not told where it is names the mention, which a DM takes too", async () => {
  const post = postAsTold(hidingIsAskedFor());
  expect(post).toStartWith(`<@${BOT}> `);
  expect((await sent(post, "dm")).told).toEqual(["hideAsk"]);
});
