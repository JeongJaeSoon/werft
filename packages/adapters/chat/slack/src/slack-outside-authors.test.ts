import { describe, expect, test } from "bun:test";
import {
  type AuditAuthorKind,
  conversationIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
} from "@werft-ai/contracts";
import {
  type ConversationThreadReader,
  type ConversationToolTurn,
  createAuditThreadPostTexts,
  createConversationReadTools,
  createThreadPostTexts,
  READ_TOOL_DATA_NOTE,
} from "@werft-ai/platform";
import { createFakeSlackWebApi } from "@werft-ai/testkit/fakes/slack";
import { createSlackAudience } from "./slack-audience.ts";
import { createSlackBotApi } from "./slack-config-api.ts";
import {
  createSlackAuditThreadReader,
  createSlackThreadReader,
} from "./slack-thread-reader.ts";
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
  const auditPostTexts = createAuditThreadPostTexts({
    threads: createSlackAuditThreadReader(readerDeps),
    logger,
  });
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
    /** What an audit read shows of them. */
    audit: async (channelId: string) => [
      ...(await auditPostTexts.texts(asked(channelId))).values(),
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
      toolTurn: unused,
      askersOf: unused,
      beganHere: unused,
      goesOnHere: unused,
      askedToStop: unused,
      keepStopAsked: unused,
      threadHoldsTask: unused,
      admit: async () => ({ outcome: "admitted", turn }),
      recordDecision: unused,
      closeThreadReads: unused,
      addDirectSources: async () => true,
      keepUpdatesTold: unused,
      readTooMuch: async () => false,
      markInternalRead: unused,
      markNotesRead: unused,
      withheldAmong: async () => [],
      endedTurns: unused,
      openTasks: unused,
      threadTask: unused,
      unseenTasks: unused,
      previousTurn: unused,
      earlierReads: unused,
      channelBinding: unused,
      recordRepositoryRead: unused,
      closeRepositoryReads: unused,
      repositoryReadsClosed: unused,
      tallyRepositoryRead: unused,
      askedAtTop: unused,
    },
    threads,
    door: {
      membership: async () => "member",
      slackMembership: async () => "member",
    },
    contexts: { channelSummary: unused, sharing: unused },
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
      {
        ts: postTs(0),
        at: "2025-12-07 05:00 (UTC)",
        author: "U0MEMBER",
        text: wordsOf("U0MEMBER"),
      },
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

  test("an audit read shows every post with who wrote it, a shared channel's too, and one Slack will not tell as unconfirmed", async () => {
    const { audit } = world();
    const post = (user: string, authorKind: AuditAuthorKind) => ({
      state: "read" as const,
      text: wordsOf(user),
      authorKind,
    });
    const everyone = [
      post("U0MEMBER", "member"),
      post("U0GUEST", "guest"),
      post("U0ELSEWHERE", "external"),
      post("U0UNTOLD", "unconfirmed"),
    ];
    expect(await audit(INSIDE)).toEqual(everyone);
    expect(await audit(SHARED)).toEqual(everyone);
  });

  test("an audit read changes nothing of what the model or the usual screens are given next", async () => {
    const mixed = world();
    await mixed.audit(INSIDE);
    await mixed.audit(SHARED);
    await expectModelUnchanged(mixed);
    await expectConsoleUnchanged(mixed);
  });

  test("Slack asking to wait before it says who wrote a post costs no text: that author and the rest are unconfirmed, and Slack is asked no more", async () => {
    const { slack, audit } = world();
    slack.rateLimit("users.info", 30, 1, 1);
    expect(await audit(INSIDE)).toMatchObject([
      { text: wordsOf("U0MEMBER"), authorKind: "member" },
      { text: wordsOf("U0GUEST"), authorKind: "unconfirmed" },
      { text: wordsOf("U0ELSEWHERE"), authorKind: "unconfirmed" },
      { text: wordsOf("U0UNTOLD"), authorKind: "unconfirmed" },
    ]);
    expect(
      slack.calls.filter(({ method }) => method === "users.info"),
    ).toHaveLength(2);
  });

  test("a channel the app was taken out of has no text for an audit read either, and it says why", async () => {
    const { slack, audit } = world();
    slack.failures.set("conversations.replies", "not_in_channel");
    expect(await audit(INSIDE)).toEqual(
      PEOPLE.map(() => ({ state: "unavailable", why: "no_access" })),
    );
  });

  test("an audit read shows what was posted through an app as its user's, unconfirmed while Slack will not say whose the bot is, and no bot's own", async () => {
    const { slack, audit } = world();
    slack.threads.set(`${INSIDE}/${TS}`, [
      { ts: postTs(0), user: "U0GUEST", botId: "B0MIXED", text: "by an app" },
      { ts: postTs(1), botId: "B0MIXED", text: "the agent's own" },
      { ts: postTs(2), text: "by nobody named" },
    ]);
    expect(await audit(INSIDE)).toEqual([
      { state: "read", text: "by an app", authorKind: "guest" },
      { state: "deleted" },
      { state: "read", text: "by nobody named", authorKind: "unconfirmed" },
      { state: "deleted" },
    ]);
    const asked = world();
    asked.slack.threads.set(`${INSIDE}/${TS}`, [
      { ts: postTs(0), user: "U0GUEST", botId: "B0MIXED", text: "by an app" },
    ]);
    asked.slack.failures.set("bots.info", "fatal_error");
    expect((await asked.audit(INSIDE))[0]).toEqual({
      state: "read",
      text: "by an app",
      authorKind: "unconfirmed",
    });
  });
});
