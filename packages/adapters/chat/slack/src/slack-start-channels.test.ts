import { describe, expect, test } from "bun:test";
import type { ChannelMembership } from "@werft-ai/platform";
import { SLACK_CHANNEL_CACHE_TTL_MS } from "./slack-channel-search.ts";
import { SlackApiError, SlackRateLimitedError } from "./slack-config-api.ts";
import {
  createSlackStartChannels,
  SEARCH_CHANNELS_ASKED_MAX,
  SEARCH_PAGES_ASKED_MAX,
} from "./slack-start-channels.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const VIEWER = "019a0000-0000-7000-8000-0000000000e1";
const NAME = "payments-ops-secret";

type Channel = { name: string; isPrivate: boolean } | Error;

function setup(
  channel: Channel | ((call: number) => Channel),
  membership: ChannelMembership | "pending" = "member",
  /** `pages`: what each page of the list of channels holds. */
  options: { pages?: (string[] | Error)[]; token?: string | null } = {},
) {
  let clock = 1_000;
  const calls = { info: 0, list: 0, member: 0 };
  const logs: unknown[] = [];
  const cachedMembership = async () => {
    calls.member += 1;
    return membership;
  };
  const named = createSlackStartChannels({
    apps: {
      findForAgent: async () =>
        ({ id: "app-row", workspaceId: WORKSPACE }) as never,
    },
    secrets: {
      get: async () =>
        options.token === undefined ? "runtime-token" : options.token,
    },
    slack: {
      channelNamed: async () => {
        calls.info += 1;
        const answer =
          typeof channel === "function" ? channel(calls.info) : channel;
        if (answer instanceof Error) throw answer;
        return answer;
      },
      listChannels: async (_bot, cursor) => {
        calls.list += 1;
        const nth = Number(cursor ?? 0);
        const page = (options.pages ?? [[]])[nth] ?? [];
        if (page instanceof Error) throw page;
        return {
          channels: page.map((id) => ({
            id,
            name: `listed-${id}`,
            is_private: false,
            is_member: true,
          })),
          nextCursor:
            nth + 1 < (options.pages?.length ?? 1) ? String(nth + 1) : null,
        };
      },
    },
    members: { cachedMembership, forOneRead: () => ({ cachedMembership }) },
    logger: { warn: (...args) => logs.push(args) },
    now: () => clock,
  });
  const ask = (
    viewerUserId: string | null = VIEWER,
    channelId = "C0AAA",
    owner: { workspaceId?: string; agentId?: string } = {},
  ) =>
    named.named({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      ...owner,
      channelId,
      viewerUserId,
    });
  /** The names a search is told of each channel; null for one unconfirmed. */
  const search = async (
    channelIds: readonly string[],
    viewerUserId: string | null = VIEWER,
  ) =>
    (
      await named.namedInSearch(
        { workspaceId: WORKSPACE, viewerUserId },
        channelIds.map((channelId) => ({ agentId: AGENT, channelId })),
      )
    ).map((answer) => (answer.unconfirmed ? null : answer));
  return {
    ask,
    search,
    calls,
    logs,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe("createSlackStartChannels", () => {
  test("a public channel's name goes to anyone, with no member check", async () => {
    const { ask, calls } = setup(
      { name: NAME, isPrivate: false },
      "not_member",
    );
    expect(await ask()).toEqual({ name: NAME, is_private: false });
    expect(await ask(null)).toEqual({ name: NAME, is_private: false });
    expect(calls.member).toBe(0);
  });

  test("a private channel's name goes to a member", async () => {
    const { ask } = setup({ name: NAME, isPrivate: true }, "member");
    expect(await ask()).toEqual({ name: NAME, is_private: true });
  });

  test.each(["not_member", "unconfirmed", "pending"] as const)(
    "a private channel's name is withheld from a viewer who is %s",
    async (membership) => {
      const { ask } = setup({ name: NAME, isPrivate: true }, membership);
      const answer = await ask();
      expect(answer).toEqual({ name: null, is_private: true });
      expect(JSON.stringify(answer)).not.toContain(NAME);
    },
  );

  test("a key, which is never a member, gets no private name", async () => {
    const { ask, calls } = setup({ name: NAME, isPrivate: true }, "member");
    expect(await ask(null)).toEqual({ name: null, is_private: true });
    expect(calls.member).toBe(0);
  });

  test("a DM is no channel", async () => {
    const { ask, calls } = setup({ name: NAME, isPrivate: false });
    expect(await ask(VIEWER, "D0AAA")).toBeNull();
    expect(calls.info).toBe(0);
  });

  test.each([
    [
      "Slack's refusal",
      new SlackApiError("conversations.info", "boom", true),
      { reason: "slack_error", slack_error: "boom" },
    ],
    [
      "no answer",
      new SlackApiError("conversations.info", "timeout", false),
      { reason: "slack_unanswered", slack_error: "timeout" },
    ],
    ["another failure", new Error(NAME), { reason: "failed" }],
  ])("%s is held private and logged without a name", async (_, error, log) => {
    const { ask, logs } = setup(error);
    expect(await ask()).toEqual({
      name: null,
      is_private: true,
      unconfirmed: true,
    });
    expect(logs).toEqual([[expect.any(String), expect.objectContaining(log)]]);
    expect(JSON.stringify(logs)).not.toContain(NAME);
  });

  test("an agent with no bot token is held private and logged", async () => {
    const { ask, logs } = setup({ name: NAME, isPrivate: false }, "member", {
      token: null,
    });
    expect(await ask()).toEqual({
      name: null,
      is_private: true,
      unconfirmed: true,
    });
    expect(logs).toEqual([
      [expect.any(String), expect.objectContaining({ reason: "no_bot_token" })],
    ]);
    expect(JSON.stringify(logs)).not.toContain(NAME);
  });

  test.each([
    ["workspace", { workspaceId: "019a0000-0000-7000-8000-0000000000f2" }],
    ["agent", { agentId: "019a0000-0000-7000-8000-0000000000c2" }],
  ])("the same channel id under another %s is read apart", async (_, owner) => {
    const { ask, calls } = setup((call) => ({
      name: `channel-${call}`,
      isPrivate: false,
    }));
    expect(await ask()).toMatchObject({ name: "channel-1" });
    expect(await ask(VIEWER, "C0AAA", owner)).toMatchObject({
      name: "channel-2",
    });
    expect(await ask()).toMatchObject({ name: "channel-1" });
    expect(calls.info).toBe(2);
  });

  test("reads of one channel at the same time ask Slack once", async () => {
    const { ask, calls } = setup({ name: NAME, isPrivate: false });
    const answer = { name: NAME, is_private: false };
    expect(await Promise.all([ask(), ask()])).toEqual([answer, answer]);
    expect(calls.info).toBe(1);
  });

  test("past 25,000 channels the oldest read is dropped", async () => {
    const { ask, calls, tick } = setup({ name: NAME, isPrivate: false });
    const read = (index: number) => ask(VIEWER, `C${index}`);
    await read(0);
    tick(SLACK_CHANNEL_CACHE_TTL_MS);
    await read(1);
    // Read again after its time, channel 0 is now newer than channel 1.
    await read(0);
    for (let index = 2; index < 25_000; index += 1) await read(index);
    let asked = calls.info;
    await read(0);
    await read(1);
    expect(calls.info).toBe(asked);

    await read(25_000);
    asked = calls.info;
    await read(0);
    await read(25_000);
    expect(calls.info).toBe(asked);
    await read(1);
    expect(calls.info).toBe(asked + 1);
  });

  test("a read is kept until its time is up", async () => {
    const { ask, calls, tick } = setup({ name: NAME, isPrivate: false });
    await ask();
    await ask();
    expect(calls.info).toBe(1);
    tick(SLACK_CHANNEL_CACHE_TTL_MS - 1);
    await ask();
    expect(calls.info).toBe(1);
    tick(1);
    await ask();
    expect(calls.info).toBe(2);
  });

  test("a private channel's name is not kept for the next viewer", async () => {
    const { ask } = setup({ name: NAME, isPrivate: true }, "member");
    await ask();
    expect(await ask(null)).toEqual({ name: null, is_private: true });
  });

  test.each([
    ["no answer", new SlackApiError("conversations.info", "timeout", false)],
    ["another failure", new Error("store")],
  ])("%s is not kept: the next read asks again", async (_, error) => {
    const { ask, calls } = setup((call) =>
      call === 1 ? error : { name: NAME, isPrivate: false },
    );
    expect(await ask()).toMatchObject({ unconfirmed: true });
    expect(await ask()).toEqual({ name: NAME, is_private: false });
    expect(calls.info).toBe(2);
  });

  test("Slack's refusal is kept, as a name is", async () => {
    const { ask, calls } = setup(
      new SlackApiError("conversations.info", "channel_not_found", true),
    );
    await ask();
    expect(await ask()).toMatchObject({ unconfirmed: true });
    expect(calls.info).toBe(1);
  });

  test("Slack is asked nothing until the wait it named has passed, and at once then", async () => {
    const { ask, calls, tick } = setup((call) =>
      call === 1
        ? new SlackRateLimitedError("conversations.info", 5)
        : { name: NAME, isPrivate: false },
    );
    expect(await ask()).toMatchObject({ unconfirmed: true });
    tick(4_999);
    expect(await ask(VIEWER, "C0BBB")).toMatchObject({ unconfirmed: true });
    expect(calls.info).toBe(1);
    tick(1);
    expect(await ask()).toEqual({ name: NAME, is_private: false });
  });
});

describe("the channels of a search", () => {
  const ids = (count: number, from = 0) =>
    Array.from({ length: count }, (_, index) => `C${from + index}`);
  const open: Channel = { name: NAME, isPrivate: false };
  const unknown = (answers: readonly unknown[]) =>
    answers.filter((answer) => answer === null).length;

  test("few are each asked of, and what is known is not asked again", async () => {
    const { ask, search, calls } = setup(open);
    await ask(VIEWER, "C0");
    const answers = await search(ids(SEARCH_CHANNELS_ASKED_MAX));
    expect(answers).toEqual(
      ids(SEARCH_CHANNELS_ASKED_MAX).map(() => ({
        name: NAME,
        is_private: false,
      })),
    );
    expect(calls).toEqual({
      info: SEARCH_CHANNELS_ASKED_MAX,
      list: 0,
      member: 0,
    });
  });

  test("many are read from the list, and those it leaves out are asked of", async () => {
    const { search, calls } = setup(open, "member", {
      pages: [ids(200), ids(200, 200)],
    });
    const answers = await search([...ids(400), "C0GONE"]);
    expect(answers.at(399)).toEqual({ name: "listed-C399", is_private: false });
    expect(answers.at(400)).toEqual({ name: NAME, is_private: false });
    expect(unknown(answers)).toBe(0);
    expect(calls).toMatchObject({ info: 1, list: 2 });
  });

  test("all searches of a minute ask Slack a share, and the rest is unconfirmed", async () => {
    const pages = Array.from({ length: 30 }, () => [] as string[]);
    const { ask, search, calls, tick } = setup(open, "member", { pages });
    const asked = {
      info: SEARCH_CHANNELS_ASKED_MAX,
      list: SEARCH_PAGES_ASKED_MAX,
    };
    const [one, other] = await Promise.all([
      search(ids(100)),
      search(ids(100, 100)),
    ]);
    expect(unknown([...one, ...other])).toBe(200 - SEARCH_CHANNELS_ASKED_MAX);
    expect(calls).toMatchObject(asked);
    tick(SLACK_CHANNEL_CACHE_TTL_MS - 1);
    await search(ids(100, 200));
    expect(calls).toMatchObject(asked);
    // One read for itself is not of the searches' share.
    expect(await ask(VIEWER, "C999")).toEqual({
      name: NAME,
      is_private: false,
    });
    tick(1);
    await search(ids(100, 300));
    expect(calls).toMatchObject({
      info: 2 * SEARCH_CHANNELS_ASKED_MAX + 1,
      list: 2 * SEARCH_PAGES_ASKED_MAX,
    });
  });

  test("a list Slack stops keeps what it had, and is not asked for until its wait passed", async () => {
    const { search, calls, tick } = setup(open, "member", {
      pages: [
        ids(200),
        new SlackRateLimitedError(
          "conversations.list",
          (2 * SLACK_CHANNEL_CACHE_TTL_MS) / 1_000,
        ),
      ],
    });
    expect(unknown(await search(ids(400)))).toBe(
      200 - SEARCH_CHANNELS_ASKED_MAX,
    );
    expect(calls.list).toBe(2);
    tick(SLACK_CHANNEL_CACHE_TTL_MS);
    await search(ids(400));
    expect(calls.list).toBe(2);
    tick(SLACK_CHANNEL_CACHE_TTL_MS);
    await search(ids(400));
    expect(calls.list).toBe(4);
  });

  test.each([
    ["member", { name: NAME, is_private: true }],
    ["not_member", { name: null, is_private: true }],
    ["unconfirmed", null],
  ] as const)(
    "a private one's name for a viewer who is %s",
    async (membership, told) => {
      const { search } = setup({ name: NAME, isPrivate: true }, membership);
      expect(await search(["C0AAA"])).toEqual([told]);
    },
  );

  test("a private one is withheld from a key, which is known to be no member", async () => {
    const { search } = setup({ name: NAME, isPrivate: true });
    expect(await search(["C0AAA"], null)).toEqual([
      { name: null, is_private: true },
    ]);
  });
});
