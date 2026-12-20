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
  channel: Channel,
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
        if (channel instanceof Error) throw channel;
        return channel;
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
  const ask = (viewerUserId: string | null = VIEWER, channelId = "C0AAA") =>
    named.named({
      workspaceId: WORKSPACE,
      agentId: AGENT,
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

  test("what Slack cannot say is held private, and no log carries a name", async () => {
    const failing = setup(
      new SlackApiError("conversations.info", "boom", true),
    );
    expect(await failing.ask()).toEqual({ name: null, is_private: true });
    const noToken = setup({ name: NAME, isPrivate: false }, "member", {
      token: null,
    });
    expect(await noToken.ask()).toEqual({ name: null, is_private: true });
    for (const { logs } of [failing, noToken]) {
      expect(logs.length).toBe(1);
      expect(JSON.stringify(logs)).not.toContain(NAME);
    }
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
