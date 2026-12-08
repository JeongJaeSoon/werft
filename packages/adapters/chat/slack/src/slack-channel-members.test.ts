import { describe, expect, test } from "bun:test";
import { SLACK_MEMBER_CACHE_TTL_MS } from "@werft-ai/contracts";
import {
  anyApprover,
  type ChannelMemberStore,
  type RequestPlace,
  type SlackEventAgent,
  type SurfaceInboundClaim,
} from "@werft-ai/platform";
import { createFakeSlackWebApi } from "@werft-ai/testkit/fake-slack-api";
import {
  createSlackChannelMembers,
  createSlackMemberCacheInvalidator,
} from "./slack-channel-members.ts";
import {
  createSlackBotApi,
  type SlackChannelMemberPage,
} from "./slack-config-api.ts";
import { fakeSlackValue } from "./testing/slack-fakes.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const INSTALL = "019a0000-0000-7000-8000-0000000000e1";
const MEMBER = "019a0000-0000-7000-8000-0000000000a1";
const STRANGER = "019a0000-0000-7000-8000-0000000000a2";
const UNLINKED = "019a0000-0000-7000-8000-0000000000a3";
const APP_ID = "A0MEMBERS1";

// The voids' lifetime in the table (SLACK_MEMBER_READ_SPAN_MS in db).
const READ_SPAN_MS = 60 * 60_000;

// The table's rules, in memory: a list is stored as of when its read ended
// and answers a TTL from then, unless a void came at or after its read
// began; a read that began before a void, or past the read span, is dropped.
function memoryStore(clock: () => number) {
  const rows = new Map<
    string,
    { memberIds: string[]; fetchedAt: number | null; voidedAt: number | null }
  >();
  const key = (installationId: string, channelId: string) =>
    `${installationId}/${channelId}`;
  const links = new Map([
    [MEMBER, "U0MEMBER"],
    [STRANGER, "U0STRANGER"],
  ]);
  const store: ChannelMemberStore = {
    async subject(input) {
      const slackUserId = links.get(input.userId);
      return input.agentId === AGENT && slackUserId
        ? { installationId: INSTALL, slackUserId }
        : null;
    },
    async cached(installationId, channelId) {
      const row = rows.get(key(installationId, channelId));
      const now = clock();
      const fresh =
        row?.fetchedAt != null &&
        row.fetchedAt > now - SLACK_MEMBER_CACHE_TTL_MS &&
        (row.voidedAt === null || row.voidedAt < row.fetchedAt);
      return {
        memberIds: fresh ? row.memberIds : null,
        checkedAt: new Date(now),
        fetchedAt: fresh ? new Date(row.fetchedAt as number) : null,
        voidedAt: row?.voidedAt == null ? null : new Date(row.voidedAt),
      };
    },
    async remember(installationId, channelId, memberIds, checkedAt) {
      const at = checkedAt.getTime();
      if (at <= clock() - READ_SPAN_MS) return "stale";
      const row = rows.get(key(installationId, channelId));
      if (row?.voidedAt != null && row.voidedAt >= at) return "overtaken";
      // As the table: a list kept after this read began wins.
      if (row?.fetchedAt != null && row.fetchedAt >= at) return "overtaken";
      rows.set(key(installationId, channelId), {
        memberIds: [...memberIds],
        fetchedAt: clock(),
        voidedAt: row?.voidedAt ?? null,
      });
      return "kept";
    },
    async forget(installationId, channelId) {
      const fetchedAt =
        rows.get(key(installationId, channelId))?.fetchedAt ?? null;
      rows.set(key(installationId, channelId), {
        memberIds: [],
        fetchedAt,
        voidedAt: Math.max(clock(), fetchedAt ?? 0),
      });
    },
  };
  return { store, rows };
}

function setup(
  options: { botToken?: boolean; gate?: () => Promise<void> } = {},
) {
  let now = Date.parse("2026-11-23T10:00:00.000Z");
  const slack = createFakeSlackWebApi();
  const botToken = fakeSlackValue("xoxb");
  slack.apps.set(APP_ID, {
    appId: APP_ID,
    clientId: "1.1",
    clientSecret: fakeSlackValue("client"),
    signingSecret: fakeSlackValue("signing"),
    manifest: {},
    botTokens: [botToken],
  });
  const [inside, outside] = slack.seedChannels([
    {
      name: "incident",
      isPrivate: true,
      members: [APP_ID],
      people: ["U0MEMBER"],
    },
    { name: "secret", isPrivate: true, people: ["U0MEMBER"] },
  ]);
  if (!inside || !outside) throw new Error("seed failed");
  const memory = memoryStore(() => now);
  // Slack answers once the gate opens: what a caller does before it did
  // not wait on Slack.
  const handle = async (request: Request) => {
    await options.gate?.();
    return slack.handle(request);
  };
  const warnings: Record<string, unknown>[] = [];
  const members = createSlackChannelMembers({
    store: memory.store,
    slack: createSlackBotApi({
      apiUrl: "http://slack.test/api",
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
        (await handle(new Request(input, init))) ??
        new Response("not found", { status: 404 })) as typeof fetch,
    }),
    botToken: async (workspaceId, agentId) =>
      options.botToken !== false &&
      workspaceId === WORKSPACE &&
      agentId === AGENT
        ? botToken
        : null,
    logger: { warn: (_message, fields) => warnings.push(fields ?? {}) },
    now: () => now,
  });
  const ask = (userId: string, channelId = inside.id) =>
    members.isMember({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      channelId,
      userId,
    });
  const memberCalls = () =>
    slack.calls.filter((call) => call.method === "conversations.members")
      .length;
  return {
    members,
    slack,
    inside,
    outside,
    memory,
    warnings,
    ask,
    memberCalls,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("Slack channel member check", () => {
  test("a member is one; a non-member, an unlinked user and a channel the bot is not in are not", async () => {
    const t = setup();

    expect(await t.ask(MEMBER)).toBe(true);
    expect(await t.ask(STRANGER)).toBe(false);
    expect(await t.ask(UNLINKED)).toBe(false);
    // The person is in it, but the bot is not: Slack hides the channel.
    expect(await t.ask(MEMBER, t.outside.id)).toBe(false);
    expect(t.warnings.at(-1)).toMatchObject({
      reason: "slack_error",
      slack_error: "channel_not_found",
    });
  });

  test("a Slack error, a 429, no answer and a missing bot token answer false without throwing", async () => {
    const failing = setup();
    failing.slack.failures.set("conversations.members", "internal_error");
    expect(await failing.ask(MEMBER)).toBe(false);

    const limited = setup();
    limited.slack.rateLimit("conversations.members", 30);
    expect(await limited.ask(MEMBER)).toBe(false);
    expect(limited.warnings).toEqual([
      expect.objectContaining({
        event: "slack.member_check.unconfirmed",
        reason: "rate_limited",
      }),
    ]);

    const tokenless = setup({ botToken: false });
    expect(await tokenless.ask(MEMBER)).toBe(false);
    expect(tokenless.warnings).toEqual([
      expect.objectContaining({ reason: "no_bot_token" }),
    ]);

    // Nothing failed was kept: once Slack answers, the member is one again.
    expect(await limited.ask(MEMBER)).toBe(true);
    expect(await failing.ask(MEMBER)).toBe(false);
    failing.slack.failures.delete("conversations.members");
    expect(await failing.ask(MEMBER)).toBe(true);
  });

  test("a user with no Slack link is unconfirmed without asking Slack, and logged", async () => {
    const t = setup();
    expect(
      await t.members.membership({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        channelId: t.inside.id,
        userId: UNLINKED,
      }),
    ).toBe("unconfirmed");
    expect(t.memberCalls()).toBe(0);
    expect(t.warnings).toEqual([
      {
        event: "slack.member_check.unconfirmed",
        reason: "no_slack_link",
        workspace_id: WORKSPACE,
        agent_id: AGENT,
        channel_id: t.inside.id,
      },
    ]);
  });

  test("a store that throws answers false too", async () => {
    const t = setup();
    t.memory.store.cached = async () => {
      throw new Error("database down");
    };
    expect(await t.ask(MEMBER)).toBe(false);
    expect(t.warnings).toEqual([expect.objectContaining({ reason: "failed" })]);
  });

  test("the same channel asked twice within 5 minutes calls Slack once, and again after", async () => {
    const t = setup();

    expect(await t.ask(MEMBER)).toBe(true);
    expect(await t.ask(STRANGER)).toBe(false);
    t.advance(SLACK_MEMBER_CACHE_TTL_MS - 1);
    expect(await t.ask(MEMBER)).toBe(true);
    expect(t.memberCalls()).toBe(1);

    t.advance(1);
    expect(await t.ask(MEMBER)).toBe(true);
    expect(t.memberCalls()).toBe(2);
  });

  test("a member event voids the list: the next question reads Slack again", async () => {
    const t = setup();
    expect(await t.ask(MEMBER)).toBe(true);

    t.inside.people = [];
    const forwarded: string[] = [];
    const resolved: SlackEventAgent = {
      status: "resolved",
      workspaceId: WORKSPACE,
      agentId: AGENT,
      identity: { id: "019a0000-0000-7000-8000-0000000000b1", revision: 1 },
      installationId: INSTALL,
      botUserId: `U${APP_ID}BOT`,
      credentialRef: "ref",
      allowedBotUserIds: [],
      werftBotUserIds: [],
    };
    const redrawn: unknown[] = [];
    const invalidate = createSlackMemberCacheInvalidator({
      agents: { resolveSlackEvent: async () => resolved },
      members: t.memory.store,
      // Answer 15 (94S-2000): a push card's requester may be the one.
      cards: {
        markChoiceCardsDueIn: async (input) => {
          redrawn.push(input);
          return 1;
        },
      },
      next: async (claim) => {
        forwarded.push((claim.payload.event as { type: string }).type);
      },
    });
    const claim = (event: Record<string, unknown>) =>
      ({
        id: "019a0000-0000-7000-8000-0000000000b2",
        appId: APP_ID,
        teamId: "T0MOCK",
        agentId: AGENT,
        workspaceId: WORKSPACE,
        slackAppId: "019a0000-0000-7000-8000-0000000000d1",
        payload: { event },
      }) as unknown as SurfaceInboundClaim;

    // A message is not a member change: the list stays.
    await invalidate(claim({ type: "message", channel: t.inside.id }));
    expect(await t.ask(MEMBER)).toBe(true);
    expect(t.memberCalls()).toBe(1);

    await invalidate(
      claim({
        type: "member_left_channel",
        user: "U0MEMBER",
        channel: t.inside.id,
      }),
    );
    t.advance(1);
    expect(await t.ask(MEMBER)).toBe(false);
    expect(t.memberCalls()).toBe(2);

    t.inside.people = ["U0MEMBER"];
    await invalidate(
      claim({
        type: "member_joined_channel",
        user: "U0MEMBER",
        channel: t.inside.id,
      }),
    );
    t.advance(1);
    expect(await t.ask(MEMBER)).toBe(true);
    expect(t.memberCalls()).toBe(3);

    await invalidate(claim({ type: "group_left", channel: t.inside.id }));
    t.advance(1);
    expect(await t.ask(MEMBER)).toBe(true);
    expect(t.memberCalls()).toBe(4);
    expect(forwarded).toEqual([
      "message",
      "member_left_channel",
      "member_joined_channel",
      "group_left",
    ]);
    const here = {
      installationId: INSTALL,
      channelId: t.inside.id,
      windowMs: 5 * 60_000,
    };
    expect(redrawn).toEqual([here, here, here]);
  });

  test("a list read before a void is not written back after it", async () => {
    const t = setup();
    const before = await t.memory.store.cached(INSTALL, t.inside.id);
    await t.memory.store.forget(INSTALL, t.inside.id);
    await t.memory.store.remember(
      INSTALL,
      t.inside.id,
      ["U0MEMBER"],
      before.checkedAt,
    );
    expect(
      (await t.memory.store.cached(INSTALL, t.inside.id)).memberIds,
    ).toBeNull();
  });

  test("a large channel is read to the end through its cursor", async () => {
    const t = setup();
    const people = Array.from({ length: 450 }, (_, i) => `U0P${i}`);
    t.inside.people = [...people, "U0MEMBER"];

    expect(await t.ask(MEMBER)).toBe(true);
    // 452 with the bot, 200 a page.
    expect(t.memberCalls()).toBe(3);
  });

  test("a member event during the read leaves that read unused: false, and the next question reads again", async () => {
    const t = setup();
    const remember = t.memory.store.remember;
    t.memory.store.remember = async (installationId, channelId, ids, at) => {
      // The member left, and the void landed, while Slack was being read.
      await t.memory.store.forget(installationId, channelId);
      return remember(installationId, channelId, ids, at);
    };
    expect(await t.ask(MEMBER)).toBe(false);
    expect(t.warnings).toEqual([
      expect.objectContaining({ reason: "overtaken" }),
    ]);

    t.memory.store.remember = remember;
    t.advance(1);
    expect(await t.ask(MEMBER)).toBe(true);
    expect(t.memberCalls()).toBe(2);
  });

  test("a channel of 20,000 people is read whole, kept, and answers who is in it", async () => {
    const t = setup();
    t.inside.people = [
      ...Array.from({ length: 19_999 }, (_, i) => `U0P${i}`),
      "U0MEMBER",
    ];

    expect(await t.ask(MEMBER)).toBe(true);
    expect(await t.ask(STRANGER)).toBe(false);
    expect(t.memberCalls()).toBe(101);
    expect(t.warnings).toEqual([]);
    const [kept] = [...t.memory.rows.values()];
    expect(kept?.memberIds.length).toBe(20_001);
  });
});

// Slack answering a page that does not move the read forward; every
// question reads afresh, so each one asks Slack.
function stalling(page: (cursor: string | null) => SlackChannelMemberPage) {
  const now = Date.parse("2026-11-23T10:00:00.000Z");
  const memory = memoryStore(() => now);
  const asked: (string | null)[] = [];
  const warnings: Record<string, unknown>[] = [];
  const members = createSlackChannelMembers({
    store: memory.store,
    slack: {
      async channelMembers(_token, input) {
        asked.push(input.cursor);
        return page(input.cursor);
      },
    },
    botToken: async () => fakeSlackValue("xoxb"),
    logger: { warn: (_message, fields) => warnings.push(fields ?? {}) },
    now: () => now,
  });
  return { members, memory, asked, warnings };
}

describe("Slack channel member pages that stop moving", () => {
  const question = (channelId: string) => ({
    workspaceId: WORKSPACE,
    agentId: AGENT,
    channelId,
    userId: MEMBER,
  });

  test("a cursor this read already followed ends it unconfirmed, logged with the channel and the pages", async () => {
    const t = stalling((cursor) =>
      cursor === null
        ? { memberIds: ["U0MEMBER"], nextCursor: "c1" }
        : cursor === "c1"
          ? { memberIds: ["U0OTHER1"], nextCursor: "c2" }
          : { memberIds: ["U0OTHER2"], nextCursor: "c1" },
    );

    expect(await t.members.membership(question("G0LOOP"))).toBe("unconfirmed");
    expect(t.asked).toEqual([null, "c1", "c2"]);
    expect(t.warnings).toEqual([
      {
        event: "slack.member_check.cursor_stalled",
        workspace_id: WORKSPACE,
        agent_id: AGENT,
        channel_id: "G0LOOP",
        pages: 3,
      },
      expect.objectContaining({
        event: "slack.member_check.unconfirmed",
        reason: "slack_cursor_stalled",
        channel_id: "G0LOOP",
      }),
    ]);
    expect(t.memory.rows.size).toBe(0);
    // Slack may move again: not unknowable.
    expect(await t.members.answerMembership(question("G0LOOP"))).toBe(
      "unconfirmed",
    );
  });

  test("a page naming a cursor with no one in it ends the read unconfirmed", async () => {
    const t = stalling((cursor) =>
      cursor === null
        ? { memberIds: [], nextCursor: "c1" }
        : { memberIds: ["U0MEMBER"], nextCursor: null },
    );

    expect(await t.members.membership(question("G0EMPTY"))).toBe("unconfirmed");
    expect(t.asked).toEqual([null]);
    expect(t.warnings[0]).toEqual({
      event: "slack.member_check.cursor_stalled",
      workspace_id: WORKSPACE,
      agent_id: AGENT,
      channel_id: "G0EMPTY",
      pages: 1,
    });
    expect(t.memory.rows.size).toBe(0);
  });

  test("stalled background reads give their place back: nine at once all settle", async () => {
    const t = stalling((cursor) => ({
      memberIds: cursor === null ? ["U0MEMBER"] : [],
      nextCursor: "c1",
    }));
    const channels = Array.from({ length: 9 }, (_, i) => `G0BACK${i}`);

    for (const channel of channels) {
      expect(await t.members.cachedMembership(question(channel))).toBe(
        "pending",
      );
    }
    await t.members.idle();

    expect(t.asked.length).toBe(18);
    expect(
      t.warnings.filter(
        (fields) => fields.event === "slack.member_check.cursor_stalled",
      ).length,
    ).toBe(9);
    expect(await t.members.cachedMembership(question("G0BACK0"))).toBe(
      "unconfirmed",
    );
  });
});
// Whether someone may answer a request: what waiting will not change (no
// link, no bot token) is unknowable; what may answer later stays
// unconfirmed. The other reads answer as before.
describe("Slack channel member check for an answer", () => {
  const question = (t: ReturnType<typeof setup>, userId: string) => ({
    workspaceId: WORKSPACE,
    agentId: AGENT,
    channelId: t.inside.id,
    userId,
  });
  const reads = async (t: ReturnType<typeof setup>, userId: string) => ({
    answer: await t.members.answerMembership(question(t, userId)),
    membership: await t.members.membership(question(t, userId)),
    isMember: await t.members.isMember(question(t, userId)),
  });

  test("a member and a non-member answer as membership does", async () => {
    const t = setup();
    expect(await reads(t, MEMBER)).toEqual({
      answer: "member",
      membership: "member",
      isMember: true,
    });
    expect(await reads(t, STRANGER)).toEqual({
      answer: "not_member",
      membership: "not_member",
      isMember: false,
    });
  });

  test("no Slack link and no bot token are unknowable; membership stays unconfirmed", async () => {
    const unlinked = setup();
    expect(await reads(unlinked, UNLINKED)).toEqual({
      answer: "unknowable",
      membership: "unconfirmed",
      isMember: false,
    });
    expect(
      await unlinked.members.cachedMembership(question(unlinked, UNLINKED)),
    ).toBe("unconfirmed");
    expect(unlinked.memberCalls()).toBe(0);

    const tokenless = setup({ botToken: false });
    expect(await reads(tokenless, MEMBER)).toEqual({
      answer: "unknowable",
      membership: "unconfirmed",
      isMember: false,
    });
  });

  test("Slack failing or rate limiting, and a store that throws, may answer later: unconfirmed", async () => {
    const limited = setup();
    limited.slack.rateLimit("conversations.members", 30);
    expect(
      await limited.members.answerMembership(question(limited, MEMBER)),
    ).toBe("unconfirmed");

    const failing = setup();
    failing.slack.failures.set("conversations.members", "internal_error");
    expect(await reads(failing, MEMBER)).toEqual({
      answer: "unconfirmed",
      membership: "unconfirmed",
      isMember: false,
    });

    // The link lookup failing is not the person having no link.
    const storeDown = setup();
    storeDown.memory.store.subject = async () => {
      throw new Error("database down");
    };
    expect(await reads(storeDown, MEMBER)).toEqual({
      answer: "unconfirmed",
      membership: "unconfirmed",
      isMember: false,
    });
    expect(
      await storeDown.members.cachedMembership(question(storeDown, MEMBER)),
    ).toBe("unconfirmed");
    expect(storeDown.warnings).toEqual([]);
  });

  test("a cached list answers while Slack fails", async () => {
    const t = setup();
    expect(await t.ask(MEMBER)).toBe(true);
    t.slack.failures.set("conversations.members", "internal_error");
    expect(await t.members.answerMembership(question(t, MEMBER))).toBe(
      "member",
    );
    expect(await t.members.answerMembership(question(t, STRANGER))).toBe(
      "not_member",
    );
  });

  test("a private channel request over this check: only unlinked approvers is nobody; Slack not answering waits", async () => {
    const at = (t: ReturnType<typeof setup>): RequestPlace => ({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      place: "private_channel",
      requesterUserId: STRANGER,
      channels: [
        { conversationId: "conv-1", agentId: AGENT, channelId: t.inside.id },
      ],
    });
    const admin = (userId: string) => ({
      userId,
      role: "admin" as const,
      agentAdmin: false,
    });
    const unlinked = setup();
    expect(
      await anyApprover(at(unlinked), [admin(UNLINKED)], unlinked.members),
    ).toBe(false);
    expect(
      await anyApprover(
        at(unlinked),
        [admin(UNLINKED), admin(MEMBER)],
        unlinked.members,
      ),
    ).toBe(true);
    const limited = setup();
    limited.slack.rateLimit("conversations.members", 30);
    expect(
      await anyApprover(
        at(limited),
        [admin(UNLINKED), admin(MEMBER)],
        limited.members,
      ),
    ).toBe(true);
  });
});

// Answer 15 (PR2): a session's direct message is checked against the account
// it is addressed to. MEMBER is linked to U0MEMBER now; a row queued for an
// account MEMBER linked before is asked about as that account.
describe("Slack channel member check for one account", () => {
  test("asks about the account itself, not whoever links it now", async () => {
    const t = setup();
    const of = (slackUserId: string) =>
      t.members.slackMembership({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        channelId: t.inside.id,
        installationId: INSTALL,
        slackUserId,
      });
    expect(
      await t.members.membership({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        channelId: t.inside.id,
        userId: MEMBER,
      }),
    ).toBe("member");
    expect(await of("U0MEMBER")).toBe("member");
    expect(await of("U0FORMER")).toBe("not_member");
    expect(await of("U0STRANGER")).toBe("not_member");
  });
});

// 94S-2270 (Architect answer): a read across sessions takes the cached list
// alone. Nothing cached is pending, read in the background; a member event
// voids at once and has the slack role read the channel again.
describe("Slack channel member check from the cache", () => {
  const gated = () => {
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { gate: () => gate, open: () => open() };
  };
  const question = (channelId: string, userId: string) => ({
    workspaceId: WORKSPACE,
    agentId: AGENT,
    channelId,
    userId,
  });
  const resolved: SlackEventAgent = {
    status: "resolved",
    workspaceId: WORKSPACE,
    agentId: AGENT,
    identity: { id: "019a0000-0000-7000-8000-0000000000b1", revision: 1 },
    installationId: INSTALL,
    botUserId: `U${APP_ID}BOT`,
    credentialRef: "ref",
    allowedBotUserIds: [],
    werftBotUserIds: [],
  };
  const claim = (event: Record<string, unknown>) =>
    ({
      id: "019a0000-0000-7000-8000-0000000000b2",
      appId: APP_ID,
      teamId: "T0MOCK",
      agentId: AGENT,
      workspaceId: WORKSPACE,
      slackAppId: "019a0000-0000-7000-8000-0000000000d1",
      payload: { event },
    }) as unknown as SurfaceInboundClaim;

  test("nothing cached answers pending before Slack does, and is read once behind it", async () => {
    const slack = gated();
    const t = setup({ gate: slack.gate });
    const of = (userId: string) =>
      t.members.cachedMembership(question(t.inside.id, userId));

    expect(await of(MEMBER)).toBe("pending");
    expect(await of(STRANGER)).toBe("pending");
    slack.open();
    await t.members.idle();
    expect(t.memberCalls()).toBe(1);
    expect(await of(MEMBER)).toBe("member");
    expect(await of(STRANGER)).toBe("not_member");
    expect(t.memberCalls()).toBe(1);
  });

  test("65 channels asked while Slack holds its answers are all read, none dropped", async () => {
    const slack = gated();
    const t = setup({ gate: slack.gate });
    const channels = t.slack.seedChannels(
      Array.from({ length: 65 }, (_, i) => ({
        name: `wait-${i}`,
        isPrivate: true,
        members: [APP_ID],
        people: ["U0MEMBER"],
      })),
    );
    expect(channels).toHaveLength(65);
    for (const channel of channels) {
      expect(
        await t.members.cachedMembership(question(channel.id, MEMBER)),
      ).toBe("pending");
    }
    slack.open();
    await t.members.idle();
    expect(t.memberCalls()).toBe(65);
    for (const channel of channels) {
      expect(
        await t.members.cachedMembership(question(channel.id, MEMBER)),
      ).toBe("member");
    }
    expect(t.memberCalls()).toBe(65);
    expect(t.warnings).toEqual([]);
  });

  test("a user with no Slack link is unconfirmed, not pending, and nothing is read", async () => {
    const t = setup();
    expect(
      await t.members.cachedMembership(question(t.inside.id, UNLINKED)),
    ).toBe("unconfirmed");
    await t.members.idle();
    expect(t.memberCalls()).toBe(0);
  });

  test("a background read that cannot tell holds the channel unconfirmed for a while, then pending again", async () => {
    const t = setup({ botToken: false });
    const of = () => t.members.cachedMembership(question(t.inside.id, MEMBER));
    expect(await of()).toBe("pending");
    await t.members.idle();
    expect(await of()).toBe("unconfirmed");
    expect(t.warnings).toEqual([
      expect.objectContaining({ reason: "no_bot_token" }),
    ]);
    t.advance(60_000);
    expect(await of()).toBe("pending");
    await t.members.idle();
  });

  test("a list close to its TTL answers and is read again behind it; never one past it", async () => {
    const t = setup();
    expect(await t.ask(MEMBER)).toBe(true);
    const of = () => t.members.cachedMembership(question(t.inside.id, MEMBER));

    t.advance(SLACK_MEMBER_CACHE_TTL_MS - 120_000);
    expect(await of()).toBe("member");
    await t.members.idle();
    expect(t.memberCalls()).toBe(1);

    t.advance(90_000);
    expect(await of()).toBe("member");
    await t.members.idle();
    expect(t.memberCalls()).toBe(2);

    // The fresh list holds a full TTL from its own read.
    t.advance(SLACK_MEMBER_CACHE_TTL_MS - 60_001);
    expect(await of()).toBe("member");
    await t.members.idle();
    expect(t.memberCalls()).toBe(2);
  });

  test("member_left takes the person out at once, and the slack role reads the channel again", async () => {
    const slack = gated();
    const t = setup({ gate: slack.gate });
    const of = () => t.members.cachedMembership(question(t.inside.id, MEMBER));
    slack.open();
    expect(await t.ask(MEMBER)).toBe(true);

    // The read behind a void begins after it.
    const forget = t.memory.store.forget;
    t.memory.store.forget = async (installationId, channelId) => {
      await forget(installationId, channelId);
      t.advance(1);
    };
    const refilled: unknown[] = [];
    const invalidate = createSlackMemberCacheInvalidator({
      agents: { resolveSlackEvent: async () => resolved },
      members: t.memory.store,
      refill: (ref) => {
        refilled.push(ref);
        t.members.refill(ref);
      },
      next: async () => {},
    });

    t.inside.people = [];
    await invalidate(
      claim({
        type: "member_left_channel",
        user: "U0MEMBER",
        channel: t.inside.id,
      }),
    );
    expect(await of()).not.toBe("member");
    await t.members.idle();
    expect(await of()).toBe("not_member");
    expect(t.memberCalls()).toBe(2);

    t.inside.people = ["U0MEMBER"];
    await invalidate(
      claim({
        type: "member_joined_channel",
        user: "U0MEMBER",
        channel: t.inside.id,
      }),
    );
    await t.members.idle();
    // Filled by the event's read, not by this question.
    expect(t.memberCalls()).toBe(3);
    expect(await of()).toBe("member");
    expect(t.memberCalls()).toBe(3);
    const ref = {
      workspaceId: WORKSPACE,
      agentId: AGENT,
      installationId: INSTALL,
      channelId: t.inside.id,
    };
    expect(refilled).toEqual([ref, ref]);
  });

  test("a failed read behind member_left keeps the person out", async () => {
    const t = setup();
    expect(await t.ask(MEMBER)).toBe(true);
    const invalidate = createSlackMemberCacheInvalidator({
      agents: { resolveSlackEvent: async () => resolved },
      members: t.memory.store,
      refill: (ref) => t.members.refill(ref),
      next: async () => {},
    });
    t.slack.failures.set("conversations.members", "internal_error");
    t.advance(1);
    await invalidate(
      claim({
        type: "member_left_channel",
        user: "U0MEMBER",
        channel: t.inside.id,
      }),
    );
    await t.members.idle();
    expect(
      await t.members.cachedMembership(question(t.inside.id, MEMBER)),
    ).toBe("unconfirmed");
    expect(await t.ask(MEMBER)).toBe(false);
  });

  test("a channel made private voids its list and has it read again", async () => {
    const t = setup();
    expect(await t.ask(MEMBER)).toBe(true);
    const refilled: unknown[] = [];
    const forwarded: string[] = [];
    const invalidate = createSlackMemberCacheInvalidator({
      agents: { resolveSlackEvent: async () => resolved },
      members: t.memory.store,
      refill: (ref) => refilled.push(ref),
      next: async (event) => {
        forwarded.push(
          (event.payload.event as { subtype?: string }).subtype ?? "",
        );
      },
    });
    t.advance(1);
    await invalidate(
      claim({
        type: "message",
        subtype: "channel_convert_to_private",
        channel: t.inside.id,
      }),
    );
    expect(
      (await t.memory.store.cached(INSTALL, t.inside.id)).memberIds,
    ).toBeNull();
    expect(refilled).toHaveLength(1);
    expect(forwarded).toEqual(["channel_convert_to_private"]);
  });
});

// Codex review of 94S-2270: the inline check, the read ahead of the TTL and
// the failed holds.
describe("Slack channel member reads that race or fail", () => {
  const question = (channelId: string, userId: string) => ({
    workspaceId: WORKSPACE,
    agentId: AGENT,
    channelId,
    userId,
  });

  // a background read that began later but was kept first
  // must not turn a member's own inline check into a refusal.
  test("an inline read overtaken by a newer read answers from that read", async () => {
    const t = setup();
    const remember = t.memory.store.remember;
    t.memory.store.remember = async (installationId, channelId, ids, at) => {
      t.memory.store.remember = remember;
      await remember(
        installationId,
        channelId,
        ["U0MEMBER"],
        new Date(at.getTime() + 1),
      );
      return remember(installationId, channelId, ids, at);
    };
    expect(await t.ask(MEMBER)).toBe(true);
    expect(await t.ask(STRANGER)).toBe(false);
  });

  test("a read ahead of the TTL that failed holds the channel too", async () => {
    const t = setup();
    expect(await t.ask(MEMBER)).toBe(true);
    const of = () => t.members.cachedMembership(question(t.inside.id, MEMBER));
    t.advance(SLACK_MEMBER_CACHE_TTL_MS - 30_000);
    // The question's own cache read passes; the read behind it fails.
    const cached = t.memory.store.cached;
    let calls = 0;
    t.memory.store.cached = async (installationId, channelId) => {
      calls += 1;
      if (calls === 2) throw new Error("connection terminated");
      return cached(installationId, channelId);
    };
    expect(await of()).toBe("member");
    await t.members.idle();
    expect(await of()).toBe("member");
    await t.members.idle();
    expect(t.memberCalls()).toBe(1);
  });

  test("failed holds stay bounded: past the most, the oldest is read again first", async () => {
    const t = setup({ botToken: false });
    const of = (channelId: string) =>
      t.members.cachedMembership(question(channelId, MEMBER));
    for (let i = 0; i <= 1_024; i += 1) {
      expect(await of(`C0HELD${i}`)).toBe("pending");
      await t.members.idle();
    }
    expect(await of("C0HELD1024")).toBe("unconfirmed");
    expect(await of("C0HELD0")).toBe("pending");
    await t.members.idle();
  });
});

// A channel read page by page while the clock moves `pageMs` a page; the
// first member is U0MEMBER, the rest made up.
function paced(
  people: number,
  pageMs: number,
  onPage?: (from: number) => Promise<void>,
) {
  let now = Date.parse("2026-11-23T10:00:00.000Z");
  const memory = memoryStore(() => now);
  const warnings: Record<string, unknown>[] = [];
  let calls = 0;
  const members = createSlackChannelMembers({
    store: memory.store,
    slack: {
      async channelMembers(_token, input) {
        calls += 1;
        now += pageMs;
        const from = input.cursor === null ? 0 : Number(input.cursor);
        await onPage?.(from);
        const to = Math.min(from + 200, people);
        return {
          memberIds: Array.from({ length: to - from }, (_, i) =>
            from + i === 0 ? "U0MEMBER" : `U0P${from + i}`,
          ),
          nextCursor: to < people ? String(to) : null,
        };
      },
    },
    botToken: async () => fakeSlackValue("xoxb"),
    logger: { warn: (_message, fields) => warnings.push(fields ?? {}) },
    now: () => now,
  });
  const question = (userId: string) => ({
    workspaceId: WORKSPACE,
    agentId: AGENT,
    channelId: "G0HUGE",
    userId,
  });
  return {
    members,
    memory,
    warnings,
    question,
    calls: () => calls,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe("Slack channel member reads longer than the TTL", () => {
  for (const [people, pages] of [
    [220_000, 1_100],
    [190_000, 950],
  ] as const) {
    test(`${people} people read at 300 ms a page are kept and answer the next question`, async () => {
      const t = paced(people, 300);
      const of = (userId: string) =>
        t.members.cachedMembership(t.question(userId));

      expect(await of(MEMBER)).toBe("pending");
      await t.members.idle();
      expect(await of(MEMBER)).toBe("member");
      expect(await of(STRANGER)).toBe("not_member");
      await t.members.idle();
      expect(t.calls()).toBe(pages);
      expect(t.warnings).toEqual([]);
      const [kept] = [...t.memory.rows.values()];
      expect(kept?.memberIds.length).toBe(people);
    });
  }

  test("a void while a long read runs still keeps its list out, with no hold", async () => {
    const t = paced(220_000, 300, async (from) => {
      if (from === 100_000) await t.memory.store.forget(INSTALL, "G0HUGE");
    });
    const of = () => t.members.cachedMembership(t.question(MEMBER));

    expect(await of()).toBe("pending");
    await t.members.idle();
    expect(
      (await t.memory.store.cached(INSTALL, "G0HUGE")).memberIds,
    ).toBeNull();
    expect(t.warnings).toEqual([
      expect.objectContaining({ reason: "overtaken", channel_id: "G0HUGE" }),
    ]);
    // The void's own read follows it; a question does not wait on a hold.
    expect(await of()).toBe("pending");
    await t.members.idle();
  });

  test("a read longer than a void is kept is dropped, logged with its pages and time, and held", async () => {
    const t = paced(220_000, 4_000);
    const of = () => t.members.cachedMembership(t.question(MEMBER));

    expect(await of()).toBe("pending");
    await t.members.idle();
    expect(t.memory.rows.size).toBe(0);
    expect(t.warnings).toEqual([
      {
        event: "slack.member_check.stale_read",
        workspace_id: WORKSPACE,
        agent_id: AGENT,
        channel_id: "G0HUGE",
        pages: 1_100,
        elapsed_ms: 4_400_000,
      },
      expect.objectContaining({
        event: "slack.member_check.unconfirmed",
        reason: "stale_read",
      }),
    ]);
    expect(await of()).toBe("unconfirmed");
    expect(t.calls()).toBe(1_100);
    t.advance(60_000);
    expect(await of()).toBe("pending");
    await t.members.idle();
  });
});

describe("Slack channel member reads of one channel at once", () => {
  test("many questions about one large channel at once read Slack once, background read included", async () => {
    const t = paced(20_000, 300);
    const answers = await Promise.all([
      t.members.membership(t.question(MEMBER)),
      t.members.answerMembership(t.question(MEMBER)),
      t.members.isMember(t.question(STRANGER)),
      t.members.cachedMembership(t.question(MEMBER)),
      t.members.membership(t.question(STRANGER)),
    ]);
    await t.members.idle();

    expect(answers).toEqual([
      "member",
      "member",
      false,
      "pending",
      "not_member",
    ]);
    expect(t.calls()).toBe(100);
    expect(t.warnings).toEqual([]);
  });

  test("a question 1 ms after a void does not wait on the read begun before it: a member who just joined is one", async () => {
    let after: Promise<string> | undefined;
    const t = paced(20_000, 300, async (from) => {
      if (from !== 10_000 || after !== undefined) return;
      await t.memory.store.forget(INSTALL, "G0HUGE");
      t.advance(1);
      after = t.members.membership(t.question(MEMBER));
    });

    expect(await t.members.membership(t.question(MEMBER))).toBe("unconfirmed");
    expect(await after).toBe("member");
    expect(t.calls()).toBe(200);
    expect(t.warnings).toEqual([
      expect.objectContaining({ reason: "overtaken", channel_id: "G0HUGE" }),
    ]);
  });

  test("a read after the shared one settles reads Slack again", async () => {
    const t = paced(20_000, 300);
    expect(await t.members.membership(t.question(MEMBER))).toBe("member");
    t.advance(SLACK_MEMBER_CACHE_TTL_MS);
    expect(await t.members.membership(t.question(MEMBER))).toBe("member");
    expect(t.calls()).toBe(200);
  });
});
