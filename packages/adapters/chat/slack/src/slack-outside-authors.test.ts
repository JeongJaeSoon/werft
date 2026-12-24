import { describe, expect, test } from "bun:test";
import {
  conversationIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import {
  type ConversationThreadReader,
  type ConversationToolTurn,
  createConversationReadTools,
  createThreadPostTexts,
  READ_TOOL_DATA_NOTE,
} from "@werft-ai/platform";
import { createFakeSlackWebApi } from "@werft-ai/testkit/fakes/slack";
import { createSlackAudience } from "./slack-audience.ts";
import { createSlackBotApi } from "./slack-config-api.ts";
import { createSlackThreadReader } from "./slack-thread-reader.ts";
import { fakeSlackValue } from "./testing/slack-fakes.ts";

// One thread with posts by everyone who may write in a channel, over the
// Slack API: what each reader of it is given.

const TEAM = "T0ACME";
const TS = "1765083600.000100";
const INSIDE = "C0INSIDE";
const SHARED = "C0SHARED";
const PEOPLE = ["U0MEMBER", "U0GUEST", "U0ELSEWHERE", "U0UNTOLD"] as const;
const postTs = (index: number) => `${1765083600 + index}.000100`;
const wordsOf = (user: string) => `written by ${user}`;

function world() {
  const slack = createFakeSlackWebApi({ teamId: TEAM });
  const token = fakeSlackValue("xoxb");
  slack.apps.set("A0MIXED", {
    appId: "A0MIXED",
    clientId: "1.1",
    clientSecret: fakeSlackValue("client"),
    signingSecret: fakeSlackValue("signing"),
    manifest: {},
    botTokens: [token],
  });
  slack.users.set("U0GUEST", { isRestricted: true });
  slack.users.set("U0ELSEWHERE", { teamId: "T0OTHER", isStranger: true });
  slack.users.set("U0UNTOLD", { unread: "user_not_found" });
  slack.channels.set(SHARED, { isExtShared: true });
  for (const channelId of [INSIDE, SHARED]) {
    slack.threads.set(
      `${channelId}/${TS}`,
      PEOPLE.map((user, index) => ({
        ts: postTs(index),
        user,
        text: wordsOf(user),
      })),
    );
  }
  const api = createSlackBotApi({
    apiUrl: "http://slack.test/api",
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
      (await slack.handle(new Request(input, init))) ??
      new Response("not found", { status: 404 })) as typeof fetch,
  });
  const logger = { warn: () => {} };
  const readerDeps = {
    slack: api,
    audience: createSlackAudience({
      slack: api,
      bindings: { recordExternalShared: async () => null },
      logger,
    }),
    botToken: async () => token,
    logger,
  };
  const threads = createSlackThreadReader(readerDeps);
  const postTexts = createThreadPostTexts({ threads, logger });
  const asked = (channelId: string) => ({
    workspaceId: "w-1",
    agentId: "agent-1",
    thread: { teamId: TEAM, channelId, ts: TS },
    dm: false,
    posts: PEOPLE.map((_, index) => ({
      ts: postTs(index),
      sentAt: "2026-12-07T00:00:00.000Z",
    })),
  });
  return {
    slack,
    /** What the turn's `read_thread` tool hands the model. */
    model: (channelId: string) => readThread(threads, channelId),
    /** What the console's usual screens show of the same posts. */
    console: async (channelId: string) => [
      ...(await postTexts.texts(asked(channelId))).values(),
    ],
  };
}

async function readThread(
  threads: ConversationThreadReader,
  channelId: string,
) {
  const turn: ConversationToolTurn = {
    turnId: conversationTurnIdSchema.parse(crypto.randomUUID()),
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    conversationId: conversationIdSchema.parse(crypto.randomUUID()),
    topicId: conversationTopicIdSchema.parse(crypto.randomUUID()),
    requester: { kind: "slack_user", id: "U0MEMBER" },
    installationId: "install-1",
    place: { kind: "channel", teamId: TEAM, channelId, private: false },
    thread: { teamId: TEAM, channelId, ts: TS },
  };
  const unused = () => Promise.reject(new Error("not asked here"));
  const tools = createConversationReadTools({
    store: {
      admit: async () => ({ outcome: "admitted", turn }),
      recordDecision: unused,
      closeThreadReads: unused,
      addDirectSources: async () => true,
      markInternalRead: unused,
      deletedAmong: async () => [],
      endedTurns: unused,
      openTasks: unused,
      threadTask: unused,
      postedReplies: unused,
      deletedReplyTurns: unused,
      previousTurn: unused,
      earlierReads: unused,
      channelBinding: unused,
      recordRepositoryRead: unused,
      closeRepositoryReads: unused,
      repositoryReadsClosed: unused,
      tallyRepositoryRead: unused,
    },
    threads,
    door: {
      membership: async () => "member",
      slackMembership: async () => "member",
    },
    contexts: { channelSummary: unused, sharing: unused },
    events: { readEvents: unused },
    sharingOf: unused,
  });
  const answered = await tools.call({
    runtimeId: conversationRuntimeIdSchema.parse(crypto.randomUUID()),
    turnId: turn.turnId,
    leaseId: conversationTurnLeaseIdSchema.parse(crypto.randomUUID()),
    tool: "read_thread",
  });
  return answered.outcome === "read" ? JSON.parse(answered.text) : answered;
}

type World = ReturnType<typeof world>;

async function expectModelUnchanged({ model }: World) {
  expect(await model(INSIDE)).toEqual({
    note: READ_TOOL_DATA_NOTE,
    read: "thread",
    messages: [
      { ts: postTs(0), author: "U0MEMBER", text: wordsOf("U0MEMBER") },
    ],
    withheld: 3,
  });
  expect(await model(SHARED)).toEqual({
    outcome: "refused",
    reason: "external_shared_channel",
  });
}

async function expectConsoleUnchanged({ console }: World) {
  expect(await console(INSIDE)).toEqual([
    { state: "read", text: wordsOf("U0MEMBER") },
    { state: "unavailable" },
    { state: "unavailable" },
    { state: "unavailable" },
  ]);
  expect(await console(SHARED)).toEqual(
    PEOPLE.map(() => ({ state: "unavailable" })),
  );
}

describe("a thread people outside the company write in", () => {
  test("the model is given a member's posts alone, and nothing of a shared channel", async () => {
    await expectModelUnchanged(world());
  });

  test("the usual console screens show a member's posts alone, and nothing of a shared channel", async () => {
    await expectConsoleUnchanged(world());
  });
});
