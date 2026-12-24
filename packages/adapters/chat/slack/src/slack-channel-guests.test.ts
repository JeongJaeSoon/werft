import { describe, expect, test } from "bun:test";
import {
  SLACK_MEMBER_CACHE_TTL_MS,
  SLACK_PEOPLE_KINDS_MAX_AGE_MS,
  type SlackEventAgent,
} from "@werft-ai/contracts";
import type {
  ChannelMemberStore,
  SurfaceInboundClaim,
} from "@werft-ai/platform";
import {
  createFakeSlackWebApi,
  type FakeSlackUser,
} from "@werft-ai/testkit/fakes/slack";
import {
  createSlackChannelGuests,
  readPeoplePages,
} from "./slack-channel-guests.ts";
import {
  createSlackChannelMembers,
  createSlackMemberCacheInvalidator,
} from "./slack-channel-members.ts";
import { createSlackBotApi, type SlackPeoplePage } from "./slack-config-api.ts";
import {
  createMemorySlackPeopleKindStore,
  fakeSlackValue,
} from "./testing/slack-fakes.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const INSTALL = "019a0000-0000-7000-8000-0000000000e1";
const APP_ID = "A0GUESTS1";
const TEAM = "T0MOCK";

// The member list table's rules that matter here: a list answers a TTL from
// when its read ended unless voided since, and a read that began at or
// before a void is not kept.
function memberLists(clock: () => number) {
  const rows = new Map<
    string,
    { ids: string[]; fetchedAt: number | null; voidedAt: number | null }
  >();
  const store: ChannelMemberStore = {
    subject: async () => null,
    async cached(installationId, channelId) {
      const row = rows.get(`${installationId}/${channelId}`);
      const fresh =
        row?.fetchedAt != null &&
        row.fetchedAt > clock() - SLACK_MEMBER_CACHE_TTL_MS &&
        (row.voidedAt === null || row.voidedAt < row.fetchedAt);
      return {
        memberIds: fresh ? row.ids : null,
        checkedAt: new Date(clock()),
        fetchedAt: fresh ? new Date(row.fetchedAt as number) : null,
        voidedAt: row?.voidedAt == null ? null : new Date(row.voidedAt),
      };
    },
    async remember(installationId, channelId, memberIds, checkedAt) {
      const key = `${installationId}/${channelId}`;
      const row = rows.get(key);
      if (row?.voidedAt != null && row.voidedAt >= checkedAt.getTime()) {
        return "overtaken";
      }
      rows.set(key, {
        ids: [...memberIds],
        fetchedAt: clock(),
        voidedAt: row?.voidedAt ?? null,
      });
      return "kept";
    },
    async forget(installationId, channelId) {
      const key = `${installationId}/${channelId}`;
      rows.set(key, {
        ids: [],
        fetchedAt: rows.get(key)?.fetchedAt ?? null,
        voidedAt: clock(),
      });
    },
  };
  return store;
}

function setup(
  people: Record<string, FakeSlackUser>,
  channels: Record<string, string[]>,
) {
  let now = Date.parse("2026-12-16T10:00:00.000Z");
  const clock = () => now;
  const slack = createFakeSlackWebApi({ teamId: TEAM });
  const token = fakeSlackValue("xoxb");
  slack.apps.set(APP_ID, {
    appId: APP_ID,
    clientId: "1.1",
    clientSecret: fakeSlackValue("client"),
    signingSecret: fakeSlackValue("signing"),
    manifest: {},
    botTokens: [token],
  });
  for (const [id, user] of Object.entries(people)) slack.users.set(id, user);
  const names = Object.keys(channels);
  const seeded = slack.seedChannels(
    names.map((name) => ({ name, people: channels[name] ?? [] })),
  );
  const channelIds = new Map(seeded.map((c, i) => [names[i], c]));
  const api = createSlackBotApi({
    apiUrl: "http://slack.test/api",
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) =>
      (await slack.handle(new Request(input, init))) ??
      new Response("not found", { status: 404 })) as typeof fetch,
  });
  const lists = memberLists(clock);
  const warnings: Record<string, unknown>[] = [];
  const logger = {
    warn: (_message: string, fields?: Record<string, unknown>) =>
      warnings.push(fields ?? {}),
  };
  const members = createSlackChannelMembers({
    store: lists,
    slack: api,
    botToken: async () => token,
    logger,
    now: clock,
  });
  const kinds = createMemorySlackPeopleKindStore(clock);
  // A sleep that ends when the test says so; each wait asked is kept.
  const slept: number[] = [];
  const wakes = new Map<number, () => void>();
  const guests = createSlackChannelGuests({
    members: lists,
    fillMembers: (ref) => members.fill(ref),
    people: kinds.store,
    slack: api,
    botToken: async () => token,
    logger,
    now: clock,
    sleep: (ms) =>
      new Promise<void>((done) => {
        slept.push(ms);
        wakes.set(ms, done);
      }),
  });
  const refOf = (name: string) => {
    const channel = channelIds.get(name);
    if (!channel) throw new Error(`no channel ${name}`);
    return {
      workspaceId: WORKSPACE,
      agentId: AGENT,
      installationId: INSTALL,
      teamId: TEAM,
      channelId: channel.id,
    };
  };
  const ask = (name: string) => guests.guests(refOf(name));
  const settle = async () => {
    await members.idle();
    await guests.idle();
  };
  // Asks until the member list and the kinds are read: the first answers
  // are unknown while each is read in the background.
  const warm = async (name: string) => {
    expect(await ask(name)).toBe("unknown");
    await settle();
    expect(await ask(name)).toBe("unknown");
    await settle();
    return ask(name);
  };
  const peopleCalls = () =>
    slack.calls.filter((call) => call.method === "users.list").length;
  const memberCalls = () =>
    slack.calls.filter((call) => call.method === "conversations.members")
      .length;
  return {
    memberCalls,
    slack,
    lists,
    members,
    kinds,
    guests,
    warnings,
    slept,
    /** Ends the wait of that long, or the last asked. */
    wake: (ms = slept.at(-1) ?? 0) => wakes.get(ms)?.(),
    refOf,
    ask,
    settle,
    warm,
    peopleCalls,
    channel: (name: string) => channelIds.get(name),
    advance: (ms: number) => {
      now += ms;
    },
  };
}

const MEMBER = { teamId: TEAM };

describe("Slack channel guests", () => {
  test("members only: absent; a multi-channel guest, a single-channel guest or a person of another organization: present", async () => {
    const t = setup(
      {
        U0MEMBER: MEMBER,
        U0MEMBER2: MEMBER,
        U0GUEST: { teamId: TEAM, isRestricted: true },
        U0SINGLE: { teamId: TEAM, isUltraRestricted: true },
        U0CONNECT: { teamId: "T0OTHERORG" },
      },
      {
        members: ["U0MEMBER", "U0MEMBER2"],
        multi: ["U0MEMBER", "U0GUEST"],
        single: ["U0MEMBER", "U0SINGLE"],
        connect: ["U0MEMBER", "U0CONNECT"],
      },
    );
    expect(await t.warm("members")).toBe("absent");
    for (const name of ["multi", "single", "connect"]) {
      await t.ask(name);
      await t.settle();
      expect(await t.ask(name)).toBe("present");
    }
    // One whole read of the people answers every channel.
    expect(t.peopleCalls()).toBe(1);
  });

  test("a bot of the install's team is a member: a channel of members and the team's bots is absent", async () => {
    const t = setup(
      {
        U0MEMBER: MEMBER,
        U0TEAMBOT: { teamId: TEAM, isBot: true, name: "deploy-bot" },
      },
      { bots: ["U0MEMBER", "U0TEAMBOT"] },
    );
    expect(await t.warm("bots")).toBe("absent");
    expect(Object.fromEntries(t.kinds.people.get(INSTALL) ?? [])).toMatchObject(
      { U0TEAMBOT: { kind: "member" } },
    );
  });

  test("a guest joining the channel (member_joined_channel) is present from the next judgment", async () => {
    const t = setup(
      { U0MEMBER: MEMBER, U0GUEST: { teamId: TEAM, isRestricted: true } },
      { team: ["U0MEMBER"] },
    );
    expect(await t.warm("team")).toBe("absent");
    const forget = t.lists.forget;
    t.lists.forget = async (installationId, channelId) => {
      await forget(installationId, channelId);
      t.advance(1);
    };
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
    const invalidate = createSlackMemberCacheInvalidator({
      agents: { resolveSlackEvent: async () => resolved },
      members: t.lists,
      refill: (ref) => t.members.refill(ref),
      next: async () => {},
    });
    const channel = t.channel("team");
    if (!channel) throw new Error("no channel");
    channel.people = ["U0MEMBER", "U0GUEST"];
    await invalidate({
      id: "019a0000-0000-7000-8000-0000000000b2",
      appId: APP_ID,
      teamId: TEAM,
      agentId: AGENT,
      workspaceId: WORKSPACE,
      slackAppId: "019a0000-0000-7000-8000-0000000000d1",
      payload: {
        event: {
          type: "member_joined_channel",
          user: "U0GUEST",
          channel: channel.id,
        },
      },
    } as unknown as SurfaceInboundClaim);
    await t.settle();
    expect(await t.ask("team")).toBe("present");
  });

  test("a guest already in a channel the bot joins later is present", async () => {
    const t = setup(
      { U0MEMBER: MEMBER, U0GUEST: { teamId: TEAM, isRestricted: true } },
      { team: ["U0MEMBER"] },
    );
    expect(await t.warm("team")).toBe("absent");
    const [shared] = t.slack.seedChannels([
      { name: "shared", isPrivate: true, people: ["U0MEMBER", "U0GUEST"] },
    ]);
    if (!shared) throw new Error("no channel");
    const ref = { ...t.refOf("team"), channelId: shared.id };
    // Slack shows a private channel's members only to a bot in it.
    expect(await t.guests.guests(ref)).toBe("unknown");
    await t.settle();
    expect(await t.guests.guests(ref)).toBe("unknown");
    shared.members.push(APP_ID);
    const invalidate = createSlackMemberCacheInvalidator({
      agents: {
        resolveSlackEvent: async () => ({
          status: "resolved",
          workspaceId: WORKSPACE,
          agentId: AGENT,
          identity: { id: "019a0000-0000-7000-8000-0000000000b1", revision: 1 },
          installationId: INSTALL,
          botUserId: `U${APP_ID}BOT`,
          credentialRef: "ref",
          allowedBotUserIds: [],
          werftBotUserIds: [],
        }),
      },
      members: {
        forget: async (installationId, channelId) => {
          await t.lists.forget(installationId, channelId);
          t.advance(1);
        },
      },
      refill: (joined) => t.members.refill(joined),
      next: async () => {},
    });
    await invalidate({
      id: "019a0000-0000-7000-8000-0000000000b3",
      appId: APP_ID,
      teamId: TEAM,
      agentId: AGENT,
      workspaceId: WORKSPACE,
      slackAppId: "019a0000-0000-7000-8000-0000000000d1",
      payload: {
        event: {
          type: "member_joined_channel",
          user: `U${APP_ID}BOT`,
          channel: shared.id,
        },
      },
    } as unknown as SurfaceInboundClaim);
    await t.settle();
    expect(await t.guests.guests(ref)).toBe("present");
  });

  test("a cold member list answers unknown that turn without waiting on Slack; once read behind, the next judgment is present or absent", async () => {
    const t = setup(
      { U0MEMBER: MEMBER, U0GUEST: { teamId: TEAM, isRestricted: true } },
      { members: ["U0MEMBER"], guests: ["U0MEMBER", "U0GUEST"] },
    );
    expect(await t.warm("members")).toBe("absent");
    const listed = () => t.lists.cached(INSTALL, t.refOf("guests").channelId);
    expect(await t.ask("guests")).toBe("unknown");
    expect((await listed()).memberIds).toBeNull();
    await t.members.idle();
    expect((await listed()).memberIds).toEqual(["U0MEMBER", "U0GUEST"]);
    expect(await t.ask("guests")).toBe("present");
    // Past the member list's TTL: cold again.
    t.advance(SLACK_MEMBER_CACHE_TTL_MS);
    expect(await t.ask("members")).toBe("unknown");
    await t.members.idle();
    expect(await t.ask("members")).toBe("absent");
  });

  test("asked to wait, a cold channel is read and answered at once; a read not done in that time answers unknown and goes on behind", async () => {
    const people = {
      U0MEMBER: MEMBER,
      U0GUEST: { teamId: TEAM, isRestricted: true },
    };
    const channels = { members: ["U0MEMBER"], guests: ["U0MEMBER", "U0GUEST"] };
    const t = setup(people, channels);
    const within = (name: string) => t.guests.guestsWithin(t.refOf(name), 500);
    expect(await within("members")).toBe("absent");
    expect(await within("guests")).toBe("present");
    expect([t.memberCalls(), t.peopleCalls()]).toEqual([2, 1]);

    const slow = setup(people, channels);
    slow.slack.rateLimit("users.list", 30);
    const waited = slow.guests.guestsWithin(slow.refOf("members"), 500);
    for (let i = 0; i < 20 && slow.slept.length < 2; i += 1) {
      await Bun.sleep(1);
    }
    expect(slow.slept).toEqual([500, 30_000]);
    slow.wake(500);
    expect(await waited).toBe("unknown");
    slow.wake(30_000);
    await slow.guests.idle();
    expect(await slow.ask("members")).toBe("absent");
  });

  test("turns crowding a cold channel read its members once, and the channels of an install read its people once", async () => {
    const t = setup({ U0MEMBER: MEMBER }, { a: ["U0MEMBER"], b: ["U0MEMBER"] });
    const crowd = (names: string[]) =>
      Promise.all(
        names.flatMap((name) => Array.from({ length: 10 }, () => t.ask(name))),
      );
    expect(new Set(await crowd(["a"]))).toEqual(new Set(["unknown"]));
    await t.members.idle();
    expect(t.memberCalls()).toBe(1);
    expect(new Set(await crowd(["b"]))).toEqual(new Set(["unknown"]));
    await t.members.idle();
    expect(t.memberCalls()).toBe(2);
    // Both lists read, the people not yet.
    expect(new Set(await crowd(["a", "b"]))).toEqual(new Set(["unknown"]));
    await t.guests.idle();
    expect(t.peopleCalls()).toBe(1);
    expect(await t.ask("a")).toBe("absent");
    expect(await t.ask("b")).toBe("absent");
    expect(t.memberCalls()).toBe(2);
  });

  test("a member read behind that fails keeps the judgment unknown turn after turn, with no new read until its hold passes", async () => {
    const t = setup({ U0MEMBER: MEMBER }, { team: ["U0MEMBER"] });
    t.slack.failures.set("conversations.members", "internal_error");
    expect(await t.ask("team")).toBe("unknown");
    await t.settle();
    const read = t.memberCalls();
    expect(read).toBeGreaterThan(0);
    for (let turn = 0; turn < 3; turn += 1) {
      expect(await t.ask("team")).toBe("unknown");
      await t.settle();
    }
    expect(t.memberCalls()).toBe(read);
    t.slack.failures.delete("conversations.members");
    t.advance(60_000);
    expect(await t.warm("team")).toBe("absent");
  });

  test("Slack's 429 on users.list waits out its Retry-After and reads on from the same page; unknown meanwhile", async () => {
    const people: Record<string, FakeSlackUser> = {};
    for (let i = 0; i < 450; i += 1) people[`U0P${i}`] = MEMBER;
    people.U0LATEGUEST = { teamId: TEAM, isRestricted: true };
    const t = setup(people, { late: ["U0P0", "U0LATEGUEST"] });
    expect(await t.ask("late")).toBe("unknown");
    await t.members.idle();
    // The second page answers 429 once.
    t.slack.rateLimit("users.list", 30, 1, 1);
    expect(await t.ask("late")).toBe("unknown");
    for (let i = 0; i < 20 && t.slept.length === 0; i += 1) {
      await Bun.sleep(1);
    }
    expect(t.slept).toEqual([30_000]);
    expect(await t.ask("late")).toBe("unknown");
    t.wake();
    await t.guests.idle();
    expect(await t.ask("late")).toBe("present");
    // Three pages read, the 429'd one twice: no page after it was skipped.
    expect(t.peopleCalls()).toBe(4);
  });

  test("a 429 whose wait would outlast the kinds' max age ends the read: unknown", async () => {
    const t = setup({ U0MEMBER: MEMBER }, { team: ["U0MEMBER"] });
    t.slack.rateLimit("users.list", SLACK_PEOPLE_KINDS_MAX_AGE_MS / 1000);
    expect(await t.ask("team")).toBe("unknown");
    await t.settle();
    expect(await t.ask("team")).toBe("unknown");
    await t.settle();
    expect(t.slept).toEqual([]);
    expect(await t.ask("team")).toBe("unknown");
    expect(t.warnings).toContainEqual(
      expect.objectContaining({
        event: "slack.channel_guests.unknown",
        reason: "too_long",
      }),
    );
  });

  test("kinds past their max age answer unknown and are read again", async () => {
    const t = setup({ U0MEMBER: MEMBER }, { team: ["U0MEMBER"] });
    expect(await t.warm("team")).toBe("absent");
    t.advance(SLACK_PEOPLE_KINDS_MAX_AGE_MS - 10 * 60_000);
    // Close to the age: still answers, and is read again behind.
    await t.members.refill(t.refOf("team"));
    await t.members.idle();
    expect(await t.ask("team")).toBe("absent");
    await t.guests.idle();
    expect(t.peopleCalls()).toBe(2);
    t.advance(SLACK_PEOPLE_KINDS_MAX_AGE_MS);
    t.members.refill(t.refOf("team"));
    await t.members.idle();
    expect(await t.ask("team")).toBe("unknown");
  });

  test("the member list unread or empty, or a member the kinds do not know: unknown", async () => {
    const unread = setup({ U0MEMBER: MEMBER }, { team: ["U0MEMBER"] });
    unread.slack.failures.set("conversations.members", "internal_error");
    expect(await unread.warm("team")).toBe("unknown");

    const empty = setup({ U0MEMBER: MEMBER }, { nobody: [] });
    expect(await empty.ask("nobody")).toBe("unknown");
    await empty.settle();
    expect(await empty.ask("nobody")).toBe("unknown");

    const stranger = setup(
      { U0MEMBER: MEMBER },
      { team: ["U0MEMBER", "U0NEW"] },
    );
    expect(await stranger.warm("team")).toBe("unknown");
  });

  test("users.list failing or no bot token: unknown, held a minute before the next read", async () => {
    const t = setup({ U0MEMBER: MEMBER }, { team: ["U0MEMBER"] });
    t.slack.failures.set("users.list", "internal_error");
    expect(await t.warm("team")).toBe("unknown");
    expect(t.peopleCalls()).toBe(1);
    await t.ask("team");
    await t.settle();
    expect(t.peopleCalls()).toBe(1);
    t.slack.failures.delete("users.list");
    t.advance(60_000);
    t.members.refill(t.refOf("team"));
    await t.members.idle();
    await t.ask("team");
    await t.settle();
    expect(await t.ask("team")).toBe("absent");
  });

  test("a store failure marked as Werft's own is thrown; any other is unknown", async () => {
    const t = setup({ U0MEMBER: MEMBER }, { team: ["U0MEMBER"] });
    expect(await t.warm("team")).toBe("absent");
    const own = new Error("storage unavailable");
    const failing = createSlackChannelGuests({
      members: t.lists,
      fillMembers: () => Promise.resolve(),
      people: {
        ...t.kinds.store,
        kindsOf: async () => {
          throw own;
        },
      },
      slack: { listPeople: async () => ({ people: [], nextCursor: null }) },
      botToken: async () => null,
      logger: { warn: () => {} },
      storageUnavailable: (error) => error === own,
    });
    await expect(failing.guests(t.refOf("team"))).rejects.toBe(own);
    const other = createSlackChannelGuests({
      members: t.lists,
      fillMembers: () => Promise.resolve(),
      people: {
        ...t.kinds.store,
        kindsOf: async () => {
          throw new Error("boom");
        },
      },
      slack: { listPeople: async () => ({ people: [], nextCursor: null }) },
      botToken: async () => null,
      logger: { warn: () => {} },
      storageUnavailable: (error) => error === own,
    });
    expect(await other.guests(t.refOf("team"))).toBe("unknown");
  });
});

describe("readPeoplePages", () => {
  const clock = { now: () => 0, sleep: async () => {} };
  const pages = (answers: SlackPeoplePage[]) => {
    let call = 0;
    return {
      listPeople: async () => {
        const answer = answers[Math.min(call, answers.length - 1)];
        call += 1;
        if (!answer) throw new Error("no page");
        return answer;
      },
    };
  };
  const person = (id: string) => ({ id, team_id: TEAM });

  test("a cursor already followed, or one that adds no one, ends the read with no list", async () => {
    const repeated = pages([
      { people: [person("U0A")], nextCursor: "c1" },
      { people: [person("U0B")], nextCursor: "c1" },
    ]);
    expect(await readPeoplePages(repeated, "t", TEAM, clock)).toBe(
      "cursor_stalled",
    );
    const empty = pages([
      { people: [person("U0A")], nextCursor: "c1" },
      { people: [], nextCursor: "c2" },
    ]);
    expect(await readPeoplePages(empty, "t", TEAM, clock)).toBe(
      "cursor_stalled",
    );
    const whole = pages([
      { people: [person("U0A")], nextCursor: "c1" },
      { people: [{ ...person("U0B"), is_restricted: true }], nextCursor: null },
    ]);
    expect(await readPeoplePages(whole, "t", TEAM, clock)).toEqual(
      new Map([
        ["U0A", "member"],
        ["U0B", "guest"],
      ]),
    );
  });
});
