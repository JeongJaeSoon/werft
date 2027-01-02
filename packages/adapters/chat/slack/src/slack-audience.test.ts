import { describe, expect, test } from "bun:test";
import type { SlackChannelSharing, SlackUser } from "@werft-ai/contracts";
import {
  createSlackAudience,
  observeChannelSharing,
} from "./slack-audience.ts";
import { SlackApiError, SlackRateLimitedError } from "./slack-config-api.ts";

const TEAM = "T0ACME";
const question = {
  agentId: "agent-1",
  teamId: TEAM,
  channelId: "C0OPS",
  slackUserId: "U0PERSON",
  botToken: "bot-token-1",
};

function audienceWith(
  sharing: () => Promise<SlackChannelSharing>,
  user: () => Promise<Partial<SlackUser>> = async () => ({}),
) {
  let clock = 0;
  let newer: SlackChannelSharing | null = null;
  const calls: string[] = [];
  const recorded: [string, boolean, number][] = [];
  const audience = createSlackAudience({
    slack: {
      channelSharing: async (_token, channelId) => {
        calls.push(`conversations.info ${channelId}`);
        return { sharing: await sharing(), organizations: [] };
      },
      userInfo: async (_token, userId) => {
        calls.push(`users.info ${userId}`);
        return { id: userId, team_id: TEAM, ...(await user()) };
      },
    },
    bindings: {
      recordExternalShared: async (_installation, channelId, shared, at) => {
        recorded.push([channelId, shared, at.getTime()]);
        return newer ?? (shared ? "external" : "internal");
      },
    },
    logger: { warn: () => {} },
    ttlMs: 1000,
    now: () => clock,
  });
  return {
    audience,
    calls,
    recorded,
    /** What the binding heard after Slack was asked; null for nothing. */
    hears: (value: SlackChannelSharing | null) => {
      newer = value;
    },
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe("createSlackAudience", () => {
  test.each([
    [{}, null],
    [{ is_restricted: true }, "guest_author"],
    [{ team_id: "T0PARTNER" }, "external_author"],
  ] as const)(
    "an author's own reason, the channel not asked: %o: %s",
    async (user, reason) => {
      const { audience, calls } = audienceWith(
        async () => "external",
        async () => user,
      );
      expect(await audience.authorUnheardReason(question)).toBe(reason);
      expect(calls).toEqual(["users.info U0PERSON"]);
    },
  );

  test("a channel shared with another organization is not heard; its author is not asked", async () => {
    const { audience, calls, recorded } = audienceWith(async () => "external");
    expect(await audience.unheardReason(question)).toBe(
      "external_shared_channel",
    );
    expect(calls).toEqual(["conversations.info C0OPS"]);
    expect(recorded).toEqual([["C0OPS", true, 0]]);
  });

  test.each([
    [{}, null],
    [{ is_restricted: true }, "guest_author"],
    [{ is_ultra_restricted: true }, "guest_author"],
    [{ team_id: "T0PARTNER" }, "external_author"],
  ] as const)(
    "in an unshared channel, an author %o: %s",
    async (user, reason) => {
      const { audience, recorded } = audienceWith(
        async () => "internal",
        async () => user,
      );
      expect(await audience.unheardReason(question)).toBe(reason);
      expect(recorded).toEqual([["C0OPS", false, 0]]);
    },
  );

  test("a post by a deactivated account is nothing to judge, and is still read as what was written", async () => {
    const { audience } = audienceWith(
      async () => "internal",
      async () => ({ deleted: true }),
    );
    expect(await audience.unheardReason(question)).toBe("author_deactivated");
    expect(await audience.authorUnheardReason(question)).toBeNull();
    expect(await audience.authorKind(question)).toBe("member");
    const guest = audienceWith(
      async () => "internal",
      async () => ({ deleted: true, is_restricted: true }),
    );
    expect(await guest.audience.unheardReason(question)).toBe("guest_author");
  });

  test("a post that came as a person's is nothing to judge where Slack says a bot wrote it", async () => {
    const { audience } = audienceWith(
      async () => "internal",
      async () => ({ is_bot: true }),
    );
    expect(await audience.unheardReason(question)).toBe("author_bot");
    expect(await audience.authorUnheardReason(question)).toBeNull();
  });

  test("a person's kind is kept for the cache time; an unshared channel is asked about every post", async () => {
    const { audience, calls, recorded, tick } = audienceWith(
      async () => "internal",
    );
    await audience.unheardReason(question);
    tick(999);
    await audience.unheardReason(question);
    tick(1);
    await audience.unheardReason(question);
    expect(calls).toEqual([
      "conversations.info C0OPS",
      "users.info U0PERSON",
      "conversations.info C0OPS",
      "conversations.info C0OPS",
      "users.info U0PERSON",
    ]);
    expect(recorded.map(([, , at]) => at)).toEqual([0, 999, 1000]);
  });

  test("a channel shared with no event after it is caught on the next post, and the share is kept", async () => {
    let sharing: SlackChannelSharing = "internal";
    const { audience, calls } = audienceWith(async () => sharing);
    expect(await audience.unheardReason(question)).toBeNull();
    sharing = "external";
    expect(await audience.unheardReason(question)).toBe(
      "external_shared_channel",
    );
    sharing = "internal";
    expect(await audience.unheardReason(question)).toBe(
      "external_shared_channel",
    );
    expect(
      calls.filter((call) => call.startsWith("conversations")),
    ).toHaveLength(2);
  });

  test("a fresh question asks Slack whatever is kept", async () => {
    let sharing: SlackChannelSharing = "external";
    const { audience, recorded } = audienceWith(async () => sharing);
    await audience.channelSharing(question);
    sharing = "internal";
    expect(await audience.channelSharing(question)).toBe("external");
    expect(await audience.channelSharing({ ...question, fresh: true })).toBe(
      "internal",
    );
    expect(recorded.map(([, shared]) => shared)).toEqual([true, false]);
  });

  test("a fresh question asks what the author is whatever is kept, and keeps the answer", async () => {
    let user: Partial<SlackUser> = {};
    const { audience, calls } = audienceWith(
      async () => "internal",
      async () => user,
    );
    expect(await audience.unheardReason(question)).toBeNull();
    user = { is_restricted: true };
    expect(await audience.unheardReason(question)).toBeNull();
    expect(await audience.unheardReason({ ...question, fresh: true })).toBe(
      "guest_author",
    );
    expect(await audience.unheardReason(question)).toBe("guest_author");
    expect(calls.filter((call) => call.startsWith("users"))).toHaveLength(2);
  });

  test("Slack not answering, or no bot token, is unconfirmed and keeps nothing", async () => {
    let fail = true;
    const { audience, calls, recorded } = audienceWith(async () => {
      if (fail) throw new SlackApiError("conversations.info", "timeout", false);
      return "internal";
    });
    const told: unknown[] = [];
    expect(
      await audience.channelSharing({
        ...question,
        failed: (error) => told.push(error),
      }),
    ).toBeNull();
    expect(told).toEqual([expect.any(SlackApiError)]);
    expect(await audience.unheardReason({ ...question, botToken: null })).toBe(
      "audience_unconfirmed",
    );
    fail = false;
    expect(await audience.unheardReason(question)).toBeNull();
    expect(
      calls.filter((call) => call.startsWith("conversations")),
    ).toHaveLength(2);
    expect(recorded).toEqual([["C0OPS", false, 0]]);

    const guestUnknown = audienceWith(
      async () => "internal",
      async () => {
        throw new SlackApiError("users.info", "ratelimited", true);
      },
    );
    expect(await guestUnknown.audience.unheardReason(question)).toBe(
      "audience_unconfirmed",
    );
  });

  test("an answer the input already heard with the channel's kind is recorded as asked then, and Slack is not asked again", async () => {
    const { audience, calls, recorded, tick } = audienceWith(
      async () => "internal",
    );
    tick(5);
    const askedAt = new Date(2);
    expect(
      await audience.channelSharing({
        ...question,
        heard: { sharing: "external", organizations: ["T2"], askedAt },
      }),
    ).toBe("external");
    expect(calls).toEqual([]);
    expect(recorded).toEqual([["C0OPS", true, 2]]);
    // A share heard so is kept as one asked for.
    expect(await audience.channelSharing(question)).toBe("external");
    expect(calls).toEqual([]);
    expect(
      await audience.channelSharing({
        ...question,
        heard: {
          sharing: "internal",
          organizations: [],
          askedAt: new Date(4),
        },
      }),
    ).toBe("internal");
    expect(recorded.at(-1)).toEqual(["C0OPS", false, 4]);
  });

  test("a word the binding heard while Slack was asked wins over the older answer: only a share is kept", async () => {
    let answer: SlackChannelSharing = "external";
    const { audience, calls, hears } = audienceWith(async () => answer);
    hears("internal");
    expect(await audience.channelSharing(question)).toBe("internal");
    expect(await audience.channelSharing(question)).toBe("internal");
    expect(calls).toHaveLength(2);
    answer = "internal";
    hears("external");
    expect(await audience.channelSharing(question)).toBe("external");
    expect(await audience.channelSharing(question)).toBe("external");
    expect(calls).toHaveLength(3);
  });
});

describe("observeChannelSharing, for the place a session's MCP calls are judged on", () => {
  const observing = (sharing: () => Promise<SlackChannelSharing>) => {
    const { audience, calls, recorded } = audienceWith(sharing);
    const unconfirmed: string[] = [];
    const observe = (botToken: string | null = question.botToken) =>
      observeChannelSharing(
        {
          audience,
          bindings: {
            unconfirmExternalShared: async (_agent, channelId) => {
              unconfirmed.push(channelId);
            },
          },
        },
        { ...question, botToken },
      );
    return { observe, calls, recorded, unconfirmed };
  };

  test("a channel not shared is asked every time, so a share with no event is found by the next ask", async () => {
    let sharing: SlackChannelSharing = "internal";
    const { observe, calls, recorded, unconfirmed } = observing(
      async () => sharing,
    );
    expect(await observe()).toBe("internal");
    sharing = "external";
    expect(await observe()).toBe("external");
    expect(calls).toEqual([
      "conversations.info C0OPS",
      "conversations.info C0OPS",
    ]);
    expect(recorded.map(([, shared]) => shared)).toEqual([false, true]);
    expect(unconfirmed).toEqual([]);
  });

  test("Slack not answering, or no bot token to ask with, unconfirms the channel", async () => {
    const { observe, recorded, unconfirmed } = observing(async () => {
      throw new SlackApiError("conversations.info", "timeout", false);
    });
    expect(await observe()).toBeNull();
    expect(await observe(null)).toBeNull();
    expect(recorded).toEqual([]);
    expect(unconfirmed).toEqual(["C0OPS", "C0OPS"]);
  });

  test("Slack's 429 is no answer: a channel told not shared before is unconfirmed, never taken as still not shared", async () => {
    let limited = false;
    const { observe, recorded, unconfirmed } = observing(async () => {
      if (limited) throw new SlackRateLimitedError("conversations.info", 30);
      return "internal";
    });
    expect(await observe()).toBe("internal");
    limited = true;
    expect(await observe()).toBeNull();
    expect(recorded.map(([, shared]) => shared)).toEqual([false]);
    expect(unconfirmed).toEqual(["C0OPS"]);
  });
});
