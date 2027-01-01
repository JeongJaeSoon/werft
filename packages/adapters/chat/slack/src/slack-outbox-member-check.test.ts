import { describe, expect, test } from "bun:test";
import type {
  ChannelMemberStore,
  SurfaceCardClaim,
  SurfaceOutboxClaim,
  SurfaceOutboxEntry,
  SurfaceOutboxSettle,
  SurfaceOutboxStore,
} from "@werft-ai/platform";
import { createFakeSlackWebApi } from "@werft-ai/testkit/fakes/slack";
import {
  createRowDelivery,
  SLACK_RETRY_AFTER_MAX_MS,
} from "./outbox-delivery.ts";
import { SLACK_CARD_SETTLE_TIMING } from "./slack-card-settle.ts";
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
const ABSENT = crypto.randomUUID();
const SLACK_OF: Record<string, string> = {
  [ADMIN]: "U0ADMIN",
  [ABSENT]: "U0ABSENT",
};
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
  const [inside, outside, town] = slack.seedChannels([
    {
      name: "incident",
      isPrivate: true,
      members: [APP_ID],
      people: ["U0ADMIN"],
    },
    { name: "secret", isPrivate: true, members: [APP_ID], people: [] },
    { name: "town", members: [APP_ID], people: ["U0ADMIN"] },
  ]);
  if (!inside || !outside || !town) throw new Error("seed failed");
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
      const slackUserId = SLACK_OF[input.userId];
      return input.agentId === AGENT && slackUserId !== undefined
        ? { installationId: INSTALL, slackUserId }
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
  return { slack, api, inside, outside, town, members, kept };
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
  cards?: SurfaceOutboxStore["cards"],
) {
  const settlements: SurfaceOutboxSettle[] = [];
  const begun: string[] = [];
  const asked: string[] = [];
  const enqueued: SurfaceOutboxEntry[] = [];
  const batches = cards === undefined ? [[row], []] : [];
  const outbox: SurfaceOutboxStore = {
    ...(cards && { cards }),
    enqueue: async (written) => {
      enqueued.push(written);
      return "enqueued";
    },
    readerLocale: async () => null,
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
    enqueued,
    said: t.slack.messages.slice(before),
    posted: t.slack.messages.slice(before).map((message) => message.channelId),
    memberReads: t.slack.calls.filter(
      (call) => call.method === "conversations.members",
    ).length,
  };
}

describe("a direct message that is up, its words written again", () => {
  /** What one pass does to it, and how it leaves it. */
  async function redrawn(
    t: ReturnType<typeof setup>,
    { channelOf, ...over }: Partial<SurfaceCardClaim> & { channelOf?: string },
    withMembers = true,
  ) {
    const row = dm(channelOf === undefined ? {} : { channelOf });
    const claims: SurfaceCardClaim[] = [
      {
        ...row,
        messageTs: "1700000000.000400",
        rendered: "said:ending.cut_off",
        uncertainRev: 0,
        uncertain: false,
        inherited: false,
        attempts: 0,
        ...over,
        body: { ...row.body, tells: "ending.cut_off", text: "It was merged." },
      },
    ];
    const did: string[] = [];
    await drain(t, row, withMembers, null, {
      expireInflight: async () => 0,
      markDue: async () => 0,
      claim: async () => claims.splice(0),
      standing: async () => ({ standing: "over" }),
      beginSend: async () => new Date(0),
      finish: async () => did.push("finish"),
      abandon: async (_claim: unknown, why: string) => did.push(why),
      defer: async (_claim: unknown, { error }: { error: string | null }) =>
        did.push(`later: ${error}`),
    } as unknown as SurfaceOutboxStore["cards"]);
    return { did, edits: t.slack.updates.map(({ channelId }) => channelId) };
  }

  test("changes for a reader who is in its private channel, as Slack says then", async () => {
    const t = setup();
    expect(await redrawn(t, { channelOf: t.inside.id })).toEqual({
      did: ["finish"],
      edits: ["D0ADMIN"],
    });
    expect((await redrawn(setup(), {})).did).toEqual(["finish"]);
  });

  test("stays as it is for one who is not, or may not be told of it", async () => {
    const t = setup();
    const left = { did: ["reader_gone"], edits: [] };
    expect(await redrawn(t, { channelOf: t.outside.id })).toEqual(left);
    expect(
      await redrawn(t, { channelOf: t.inside.id, detached: true }),
    ).toEqual(left);
    expect(await redrawn(t, { detached: true })).toEqual(left);
  });

  test("waits while Slack does not say, and is given up as it is", async () => {
    const t = setup({ rateLimit: { retryAfter: "2" } });
    const channelOf = t.inside.id;
    expect(await redrawn(t, { channelOf })).toEqual({
      did: ["later: member_unconfirmed"],
      edits: [],
    });
    const attempts = SLACK_CARD_SETTLE_TIMING.maxAttempts - 1;
    expect(await redrawn(t, { channelOf, attempts })).toEqual({
      did: ["member_unconfirmed"],
      edits: [],
    });
  });
});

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

  test("[보안] what became of an asked address is held to the channel it names as well", async () => {
    const t = setup();
    const answer = (channelOf: string) =>
      dm({
        channelOf,
        kind: "agent_admin_dm",
        dedupeKey: `address-requests-decided:${AGENT}:${ADMIN}:1`,
      });
    const outside = await drain(t, answer(t.outside.id));
    expect([outside.posted, outside.settlements]).toEqual([
      [],
      [{ status: "failed", errorCode: "not_member" }],
    ]);
    expect((await drain(t, answer(t.inside.id))).posted).toEqual(["D0ADMIN"]);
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

describe("a thread's line that calls people to a request", () => {
  const LINK = crypto.randomUUID();
  const called = (user_id: string, name: string) => ({
    user_id,
    name,
    slack_user_id: SLACK_OF[user_id] ?? "",
    as: "agent_admin" as const,
    dm: {
      tells: "approvalCallDm" as const,
      text: "Waiting for an answer.",
      locale: "en" as const,
    },
  });
  const call = (
    channelId: string,
    over: Partial<SurfaceOutboxClaim> & { closed?: boolean } = {},
  ): SurfaceOutboxClaim => {
    const { closed = false, ...row } = over;
    return dm({
      kind: "failure_notice",
      channelId,
      threadTs: "1700000000.000300",
      sessionLinkId: LINK,
      body: {
        tells: "approvalWaitReminder",
        text: "This task is paused.",
        locale: "en",
        called: true,
        calls: {
          people: [called(ADMIN, "Ada"), called(ABSENT, "Grace")],
          kept_to: closed ? [{ agent_id: AGENT, channel_id: channelId }] : [],
        },
      },
      dedupeKey: `approval_wait:7:first:${LINK}:${LINK}`,
      ...row,
    });
  };
  const internal = (t: ReturnType<typeof setup>, row: SurfaceOutboxClaim) =>
    drain(t, row, true, "internal");

  test("mentions those the channel has, and sends the rest a DM the thread tells of", async () => {
    const t = setup();
    const sent = await internal(t, call(t.town.id));
    expect(sent.said).toHaveLength(1);
    const [post] = sent.said;
    expect(post).toMatchObject({
      channelId: t.town.id,
      threadTs: "1700000000.000300",
    });
    expect(post?.text).toContain("<@U0ADMIN>");
    expect(post?.text).not.toContain("U0ABSENT");
    expect(post?.text).toContain("told in a direct message: Grace");
    expect(sent.enqueued).toMatchObject([
      {
        kind: "approval_dm",
        channelId: "U0ABSENT",
        dedupeKey: `approval_wait:7:first:${ABSENT}`,
        body: { called: true, called_in: t.town.id },
      },
    ]);
  });

  test("in a private channel asks its people to invite the rest, and tells nobody outside it", async () => {
    const t = setup();
    const sent = await internal(t, call(t.inside.id, { closed: true }));
    expect(sent.posted).toEqual([t.inside.id]);
    expect(sent.said[0]?.text).toContain("<@U0ADMIN>");
    expect(sent.said[0]?.text).toContain("Please invite them");
    expect(sent.enqueued).toEqual([]);
  });

  test("while Slack cannot say who is in the channel it waits, then mentions them all and sends no DM", async () => {
    const t = setup({ rateLimit: { retryAfter: "2" } });
    const first = await internal(t, call(t.town.id));
    expect(first.posted).toEqual([]);
    expect(first.settlements).toEqual([
      {
        status: "pending",
        errorCode: "member_unconfirmed",
        retryInMs: 2_000,
      },
    ]);
    const last = await internal(
      t,
      call(t.town.id, { attempts: SLACK_SEND_MAX_ATTEMPTS }),
    );
    expect(last.said[0]?.text).toContain("<@U0ADMIN> <@U0ABSENT>");
    expect(last.enqueued).toEqual([]);
  });

  test("a thread that will not take the line leaves each a DM, of a private channel's work only as its member", async () => {
    for (const closed of [false, true]) {
      const t = setup();
      const at = closed ? t.inside.id : t.town.id;
      const sent = await drain(t, call(at, { closed }), true, "external");
      expect(sent.posted).toEqual([]);
      const dms = new Map(
        sent.enqueued.map((row) => [row.channelId, row.body.member_of]),
      );
      const memberOf = (user_id: string) =>
        closed
          ? { user_id, channels: [{ agent_id: AGENT, channel_id: at }] }
          : undefined;
      expect(Object.fromEntries(dms)).toEqual({
        U0ADMIN: memberOf(ADMIN),
        U0ABSENT: memberOf(ABSENT),
      });
    }
  });

  test("the DM names its work's channel while that is public, and opens the session with a button", async () => {
    const said = async (channelId: string) => {
      const t = setup();
      const id = channelId === "town" ? t.town.id : t.inside.id;
      const sent = await drain(
        t,
        dm({
          conversationScope: { kind: "channel", teamId: "T1", channelId: id },
          body: {
            tells: "approvalCallDm",
            text: "Waiting for an answer.",
            locale: "en",
            approver_as: "agent_admin",
            called_in: id,
          },
        }),
      );
      const [post] = sent.said;
      expect(post?.options.blocks).toContain("Open session");
      return { text: `${post?.text}${post?.options.blocks}`, id };
    };
    const open = await said("town");
    expect(open.text).toContain(`<#${open.id}>`);
    const closed = await said("inside");
    expect(closed.text).not.toContain(closed.id);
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
