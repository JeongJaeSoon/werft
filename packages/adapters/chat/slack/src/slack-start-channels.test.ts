import { describe, expect, test } from "bun:test";
import type { ChannelMembership } from "@werft-ai/platform";
import { SLACK_CHANNEL_CACHE_TTL_MS } from "./slack-channel-search.ts";
import { SlackApiError } from "./slack-config-api.ts";
import { createSlackStartChannels } from "./slack-start-channels.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000c1";
const VIEWER = "019a0000-0000-7000-8000-0000000000e1";
const NAME = "payments-ops-secret";

type Channel = { name: string; isPrivate: boolean } | Error;

function setup(
  channel: Channel | ((call: number) => Channel),
  membership: ChannelMembership | "pending" = "member",
  options: { token?: string | null } = {},
) {
  let clock = 1_000;
  const calls = { info: 0, member: 0 };
  const logs: unknown[] = [];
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
    },
    members: {
      cachedMembership: async () => {
        calls.member += 1;
        return membership;
      },
    },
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
  return {
    ask,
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
});
