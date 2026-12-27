import { describe, expect, test } from "bun:test";
import type {
  ChannelMemberStore,
  SurfaceOutboxClaim,
  SurfaceOutboxSettle,
  SurfaceOutboxStore,
} from "@werft-ai/platform";
import { createFakeSlackWebApi } from "@werft-ai/testkit/fakes/slack";
import {
  createRowDelivery,
  SLACK_RETRY_AFTER_MAX_MS,
} from "./outbox-delivery.ts";
import { createSlackChannelMembers } from "./slack-channel-members.ts";
import { createSlackBotApi } from "./slack-config-api.ts";
import { slackInboundBackoffMs } from "./slack-inbox.ts";
import { drainSlackOutbox } from "./slack-outbox.ts";
import { SLACK_SEND_MAX_ATTEMPTS } from "./slack-send-result.ts";

/**
 * An approval wait's direct message the reconciler wrote while the private
 * channel's cached list was cold carries the channel (`member_of`): the
 * slack role reads Slack's list before it sends, and sends only to a member.
 */

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const INSTALL = "019a0000-0000-7000-8000-0000000000e1";
const ADMIN = "019a0000-0000-7000-8000-0000000000a1";
const APP_ID = "A0MEMBERCHK";
const CREDENTIAL = "test-bot-credential";

function setup(
  options: {
    botToken?: boolean;
    /** Every conversations.members call is a 429 with this Retry-After. */
    rateLimit?: { retryAfter: string | null };
  } = {},
) {
  const slack = createFakeSlackWebApi();
  slack.apps.set(APP_ID, {
    appId: APP_ID,
    clientId: "1.1",
    clientSecret: "test-client",
    signingSecret: "test-signing",
    manifest: {},
    botTokens: [CREDENTIAL],
  });
  const [inside, outside] = slack.seedChannels([
    {
      name: "incident",
      isPrivate: true,
      members: [APP_ID],
      people: ["U0ADMIN"],
    },
    { name: "secret", isPrivate: true, members: [APP_ID], people: [] },
  ]);
  if (!inside || !outside) throw new Error("seed failed");
  const api = createSlackBotApi({
    apiUrl: "http://slack.test/api",
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
      (options.rateLimit !== undefined &&
      String(input).endsWith("/conversations.members")
        ? new Response("", {
            status: 429,
            headers:
              options.rateLimit.retryAfter === null
                ? {}
                : { "retry-after": options.rateLimit.retryAfter },
          })
        : await slack.handle(new Request(input, init))) ??
      new Response("not found", { status: 404 })) as typeof fetch,
  });
  // Nothing cached: the list a reconciler pass found cold.
  const kept = new Map<string, string[]>();
  const store: ChannelMemberStore = {
    async subject(input) {
      return input.agentId === AGENT && input.userId === ADMIN
        ? { installationId: INSTALL, slackUserId: "U0ADMIN" }
        : null;
    },
    async cached(installationId, channelId) {
      return {
        memberIds: kept.get(`${installationId}/${channelId}`) ?? null,
        checkedAt: new Date(),
        fetchedAt: null,
        voidedAt: null,
      };
    },
    async remember(installationId, channelId, memberIds) {
      kept.set(`${installationId}/${channelId}`, [...memberIds]);
      return "kept" as const;
    },
    async forget() {},
  };
  const members = createSlackChannelMembers({
    store,
    slack: api,
    botToken: async () => (options.botToken === false ? null : CREDENTIAL),
    logger: { warn: () => {} },
  });
  return { slack, api, inside, outside, members, kept };
}

const dm = (
  over: Partial<SurfaceOutboxClaim> & { channelOf?: string } = {},
): SurfaceOutboxClaim => ({
  id: "outbox-dm-1",
  claimToken: "claim-1",
  workspaceId: WORKSPACE,
  agentId: AGENT,
  appId: "app-1",
  installationId: INSTALL,
  kind: "approval_dm",
  channelId: "U0ADMIN",
  threadTs: "",
  surfaceUserId: null,
  sessionId: "session-1",
  sessionLinkId: null,
  body: {
    text: "This task is paused waiting on approval.",
    approver_as: "agent_admin",
    ...(over.channelOf === undefined
      ? {}
      : {
          member_of: {
            user_id: ADMIN,
            channels: [{ agent_id: AGENT, channel_id: over.channelOf }],
          },
        }),
  },
  dedupeKey: `approval_wait:7:first:${ADMIN}`,
  attempts: 1,
  ...over,
});

async function drain(
  t: ReturnType<typeof setup>,
  row: SurfaceOutboxClaim,
  withMembers = true,
  sharing: "internal" | "external" | null = null,
) {
  const settlements: SurfaceOutboxSettle[] = [];
  const begun: string[] = [];
  const asked: string[] = [];
  const batches = [[row], []];
  const outbox: SurfaceOutboxStore = {
    enqueue: async () => "enqueued",
    readerLocale: async () => null,
    aiLabelFor: async () => null,
    advanceAnswered: async () => 0,
    closeFinishedLinks: async () => 0,
    unpostedInstructions: async () => [],
    unmirroredInputs: async () => [],
    dropInputMirror: async () => false,
    unansweredTurns: async () => [],
    afterTurnReplies: async () => [],
    promptCard: async () => null,
    progressLink: async () => null,
    postedCard: async () => null,
    unpromptedRequests: async () => [],
    unpromptedOwnerRequests: async () => [],
    expireSending: async () => [],
    closeUnaddressed: async () => [],
    closeOverdueHeld: async () => 0,
    matchMirrorEcho: async () => "no_candidate",
    untoldUncertain: async () => [],
    claim: async () => batches.shift() ?? [],
    beginSend: async (fence) => {
      begun.push(fence.id);
      return true;
    },
    settle: async (_fence, outcome) => {
      settlements.push(outcome);
      return true;
    },
  };
  const botToken = async () => CREDENTIAL;
  const before = t.slack.messages.length;
  await drainSlackOutbox({
    outbox,
    slack: t.api,
    botToken,
    delivery: createRowDelivery({
      slack: t.api,
      botToken,
      consoleOrigin: "https://console.example",
    }),
    ...(withMembers ? { members: t.members } : {}),
    sharingOf: async (_row, use) => {
      asked.push(use);
      return sharing;
    },
    logger: { info: () => {}, warn: () => {} },
    consoleOrigin: "https://console.example",
    batchSize: 10,
    leaseMs: 30_000,
    deadline: 1_000,
    now: () => 0,
  });
  return {
    settlements,
    asked,
    begun,
    posted: t.slack.messages.slice(before).map((message) => message.channelId),
    memberReads: t.slack.calls.filter(
      (call) => call.method === "conversations.members",
    ).length,
  };
}

describe("an approval wait's DM that carries its private channel", () => {
  test("a cold list is read from Slack before the send, and a member is sent the DM", async () => {
    const t = setup();
    const sent = await drain(t, dm({ channelOf: t.inside.id }));
    expect(sent.memberReads).toBe(1);
    expect(sent.posted).toEqual(["D0ADMIN"]);
    expect(sent.settlements).toMatchObject([{ status: "sent" }]);
    // The list read is kept for the next pass, the reconciler's included.
    expect(t.kept.get(`${INSTALL}/${t.inside.id}`)).toContain("U0ADMIN");
  });

  test("someone Slack does not list in the channel is not sent it, and the row closes", async () => {
    const t = setup();
    const sent = await drain(t, dm({ channelOf: t.outside.id }));
    expect(sent.posted).toEqual([]);
    expect(sent.begun).toEqual([]);
    expect(sent.settlements).toEqual([
      { status: "failed", errorCode: "not_member" },
    ]);
  });

  test("a list Slack cannot read now waits and tries again, then gives up unsent", async () => {
    const t = setup({ botToken: false });
    const first = await drain(t, dm({ channelOf: t.inside.id }));
    expect(first.posted).toEqual([]);
    expect(first.settlements).toMatchObject([
      { status: "pending", errorCode: "member_unconfirmed" },
    ]);
    const last = await drain(
      t,
      dm({ channelOf: t.inside.id, attempts: SLACK_SEND_MAX_ATTEMPTS }),
    );
    expect(last.posted).toEqual([]);
    expect(last.settlements).toEqual([
      { status: "failed", errorCode: "member_unconfirmed" },
    ]);
  });

  const afterLimit = async (retryAfter: string | null, attempts = 1) => {
    const t = setup({ rateLimit: { retryAfter } });
    const sent = await drain(t, dm({ channelOf: t.inside.id, attempts }));
    expect(sent.posted).toEqual([]);
    expect(sent.begun).toEqual([]);
    return sent.settlements;
  };
  const waits = (retryInMs: number) => [
    { status: "pending" as const, errorCode: "member_unconfirmed", retryInMs },
  ];

  test("a 429 waits the Retry-After Slack names, up to the outbox's limit", async () => {
    expect(await afterLimit("2")).toEqual(waits(2_000));
    expect(await afterLimit("2", 3)).toEqual(waits(2_000));
    expect(await afterLimit("86400")).toEqual(waits(SLACK_RETRY_AFTER_MAX_MS));
  });

  test("a 429 with no readable Retry-After waits the fixed backoff", async () => {
    for (const header of [null, "", "soon", "0", "-3", "1.5", "1e30"]) {
      expect(await afterLimit(header)).toEqual(waits(slackInboundBackoffMs(1)));
    }
    expect(await afterLimit(null, 3)).toEqual(waits(slackInboundBackoffMs(3)));
  });

  test("a 429 on the last attempt gives up unsent, whatever it asks", async () => {
    expect(await afterLimit("2", SLACK_SEND_MAX_ATTEMPTS)).toEqual([
      { status: "failed", errorCode: "member_unconfirmed" },
    ]);
  });

  test("without a way to ask Slack, it is not sent", async () => {
    const t = setup();
    const sent = await drain(t, dm({ channelOf: t.inside.id }), false);
    expect(sent.posted).toEqual([]);
    expect(sent.settlements).toMatchObject([
      { status: "pending", errorCode: "member_unconfirmed" },
    ]);
  });

  test("a DM with no channel to check goes without asking Slack for a list", async () => {
    const t = setup();
    const sent = await drain(t, dm());
    expect(sent.memberReads).toBe(0);
    expect(sent.posted).toEqual(["D0ADMIN"]);
  });
});

test("a post waits to learn who shares its channel, and a private notice does not", async () => {
  const t = setup();
  const channelId = t.inside.id;
  const body = { text: "A line." };
  for (const [sharing, attempts, settled] of [
    [null, 1, { status: "pending", errorCode: "sharing_unconfirmed" }],
    [
      null,
      SLACK_SEND_MAX_ATTEMPTS,
      { status: "failed", errorCode: "sharing_unconfirmed" },
    ],
    ["external", 1, { status: "failed", errorCode: "channel_shared" }],
    ["internal", 1, { status: "sent" }],
  ] as const) {
    const post = await drain(
      t,
      dm({ kind: "routine_notice", channelId, body, attempts }),
      true,
      sharing,
    );
    expect(post.posted).toEqual(sharing === "internal" ? [channelId] : []);
    expect(post.settlements).toMatchObject([settled]);
  }
  const notice = await drain(
    t,
    dm({ kind: "notice", channelId, surfaceUserId: ADMIN, body }),
    true,
    "external",
  );
  expect(notice.asked).toEqual([]);
  expect(notice.settlements).toMatchObject([{ status: "sent" }]);
});

test.each([
  ["reply", "call", "channel_shared"],
  // One that names no person goes to the whole thread.
  ["notice", "call", "channel_shared"],
  ["routine_notice", "call", "channel_shared"],
  ["budget_notice", "recall", "channel_shared"],
  ["thread_post", "own_account", "channel_shared"],
  ["file_post", "files", "channel_shared"],
  ["look_around_post", "listen", "look_around_shared_channel"],
  ["look_around_proposal", "listen", "look_around_shared_channel"],
] as const)(
  "a %s in a shared channel is judged as %s",
  async (kind, use, errorCode) => {
    const t = setup();
    const sent = await drain(
      t,
      dm({ kind, channelId: t.inside.id }),
      true,
      "external",
    );
    expect(sent.asked).toEqual([use]);
    expect(sent.posted).toEqual([]);
    expect(sent.settlements).toEqual([{ status: "failed", errorCode }]);
  },
);
