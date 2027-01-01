import { describe, expect, test } from "bun:test";
import type {
  SurfaceChannelKind,
  SurfaceMembership,
} from "@werft-ai/contracts";
import type {
  SurfaceBindingRecord,
  SurfaceInboundClaim,
} from "@werft-ai/platform";
import {
  createSlackArchivedCheck,
  createSlackChannelJoiner,
  createSlackMemberJoinedHandler,
  createSlackMemberLeftHandler,
  joinSlackChannel,
} from "./slack-channel-join.ts";
import {
  SlackApiError,
  type SlackBotApi,
  type SlackChannelMembership,
  SlackRateLimitedError,
} from "./slack-config-api.ts";

const WORKSPACE = "019a0000-0000-7000-8000-0000000000f1";
const AGENT = "019a0000-0000-7000-8000-0000000000a1";
const INSTALLATION = "019a0000-0000-7000-8000-0000000000c1";
const BOT = "U0BOT";
// What users.info says of each inviter the tests name.
const PEOPLE: Record<string, { is_bot?: boolean; deleted?: boolean } | Error> =
  {
    U0PERSON: { is_bot: false },
    U0QUIET: {},
    U0APP: { is_bot: true },
    U0GONE: { deleted: true },
    U0HIDDEN: new SlackApiError("users.info", "user_not_found", true),
    U0LIMITED: new SlackRateLimitedError("users.info", 30),
    U0SILENT: new SlackApiError("users.info", "timeout", false),
  };

function slackWith(
  seen: Partial<SlackChannelMembership> | Error,
  join?: Error,
) {
  const calls: string[] = [];
  const slack: Pick<SlackBotApi, "channelMembership" | "joinChannel"> = {
    async channelMembership(_token, channelId) {
      calls.push(`info:${channelId}`);
      if (seen instanceof Error) throw seen;
      return {
        kind: "public_channel",
        isMember: false,
        isArchived: false,
        ...seen,
      };
    },
    async joinChannel(_token, channelId) {
      calls.push(`join:${channelId}`);
      if (join) throw join;
    },
  };
  return { slack, calls };
}

const refusal = (method: string, code: string) =>
  new SlackApiError(method, code, true);

describe("joining a bound channel", () => {
  const cases: [
    string,
    Partial<SlackChannelMembership> | Error,
    Error | undefined,
    SurfaceMembership | null,
    string[],
  ][] = [
    [
      "already in",
      { isMember: true },
      undefined,
      { state: "joined", error: null },
      ["info:C1"],
    ],
    [
      "public: joins",
      {},
      undefined,
      { state: "joined", error: null },
      ["info:C1", "join:C1"],
    ],
    [
      "private: waits for the invite",
      { kind: "private_channel" },
      undefined,
      { state: "awaiting_invite", error: null },
      ["info:C1"],
    ],
    [
      "unseen private: waits for the invite",
      refusal("conversations.info", "channel_not_found"),
      undefined,
      { state: "awaiting_invite", error: "channel_not_found" },
      ["info:C1"],
    ],
    [
      "archived",
      { isArchived: true },
      undefined,
      { state: "join_failed", error: "is_archived" },
      ["info:C1"],
    ],
    [
      "archived while in it",
      { isMember: true, isArchived: true },
      undefined,
      { state: "join_failed", error: "is_archived" },
      ["info:C1"],
    ],
    [
      "join refused by policy",
      {},
      refusal("conversations.join", "restricted_action"),
      { state: "join_failed", error: "restricted_action" },
      ["info:C1", "join:C1"],
    ],
    [
      "join scope missing (app not reinstalled)",
      {},
      refusal("conversations.join", "missing_scope"),
      { state: "config_error", error: "missing_scope" },
      ["info:C1", "join:C1"],
    ],
    [
      "lookup scope missing",
      refusal("conversations.info", "missing_scope"),
      undefined,
      { state: "config_error", error: "missing_scope" },
      ["info:C1"],
    ],
    [
      "no answer: nothing known",
      new SlackApiError("conversations.info", "timeout", false),
      undefined,
      null,
      ["info:C1"],
    ],
    [
      "rate limited: nothing known",
      {},
      new SlackRateLimitedError("conversations.join", 30),
      null,
      ["info:C1", "join:C1"],
    ],
  ];
  for (const [name, seen, join, expected, calls] of cases) {
    test(name, async () => {
      const fake = slackWith(seen, join);
      expect(
        await joinSlackChannel(fake.slack, "bot-credential", "C1"),
      ).toEqual(expected);
      expect(fake.calls).toEqual(calls);
    });
  }

  test("the joiner records only a change, and skips the DM row, an off binding and a missing token", async () => {
    const recorded: [string, SurfaceMembership][] = [];
    const fake = slackWith({ isMember: true });
    let token: string | null = "bot-credential";
    let meanwhile: SurfaceMembership | null = null;
    const joiner = createSlackChannelJoiner({
      bindings: {
        setMembership: async (id, membership) => {
          if (meanwhile !== null) return meanwhile;
          recorded.push([id, membership]);
          return membership;
        },
        botRemovedFrom: async () => false,
        lastLeaveNoted: async () => null,
        channelNotFound: async () => "unchanged" as const,
      },
      slack: fake.slack,
      botToken: async () => token,
    });
    const base = {
      id: "b1",
      workspaceId: WORKSPACE,
      agentId: AGENT,
      channelId: "C1",
      mode: "on",
      membership: null,
    } as SurfaceBindingRecord;
    expect(await joiner(base)).toEqual({ state: "joined", error: null });
    expect(
      await joiner({ ...base, membership: { state: "joined", error: null } }),
    ).toEqual({ state: "joined", error: null });
    // What was recorded while Slack was asked stands, and is the answer.
    meanwhile = { state: "awaiting_invite", error: null };
    expect(await joiner(base)).toEqual(meanwhile);
    expect(await joiner({ ...base, channelId: null })).toBeNull();
    expect(await joiner({ ...base, mode: "off" })).toBeNull();
    token = null;
    expect(await joiner(base)).toBeNull();
    expect(recorded).toEqual([["b1", { state: "joined", error: null }]]);
    expect(fake.calls).toEqual(["info:C1", "info:C1", "info:C1"]);
  });

  test("Slack not finding the channel tells the store; a channel it changed takes no membership, and other errors tell it nothing", async () => {
    const recorded: [string, SurfaceMembership][] = [];
    const told: string[] = [];
    const asked: (number | undefined)[] = [];
    let verdict: "gone" | "left" | "unchanged" | "stale" = "gone";
    const joinerFor = (error: Error) =>
      createSlackChannelJoiner({
        bindings: {
          setMembership: async (id, membership) => {
            recorded.push([id, membership]);
            return membership;
          },
          botRemovedFrom: async () => false,
          lastLeaveNoted: async () => null,
          channelNotFound: async (installation, channelId, askedAt) => {
            told.push(`${installation}:${channelId}`);
            asked.push(askedAt);
            return verdict;
          },
        },
        slack: slackWith(error).slack,
        botToken: async () => "bot-credential",
      });
    const base = {
      id: "b1",
      workspaceId: WORKSPACE,
      agentId: AGENT,
      installationId: INSTALLATION,
      channelId: "C1",
      mode: "on",
      membership: null,
    } as SurfaceBindingRecord;
    const notFound = new SlackApiError(
      "conversations.info",
      "channel_not_found",
      true,
    );
    expect(await joinerFor(notFound)(base)).toEqual({
      state: "awaiting_invite",
      error: "channel_not_found",
    });
    expect(told).toEqual([`${INSTALLATION}:C1`]);
    // When Slack was asked, so a join noted since outdates the answer.
    expect(asked[0]).toBeGreaterThan(0);
    expect(asked[0]).toBeLessThanOrEqual(Date.now() * 1000);
    expect(recorded).toEqual([]);
    // An answer the bot's later join outdated records no membership either.
    verdict = "stale";
    await joinerFor(notFound)(base);
    expect(recorded).toEqual([]);
    // A private channel the bot never joined stays as it was: its membership
    // is recorded as before.
    verdict = "unchanged";
    await joinerFor(notFound)(base);
    expect(recorded).toEqual([
      ["b1", { state: "awaiting_invite", error: "channel_not_found" }],
    ]);
    told.length = 0;
    for (const error of [
      new SlackRateLimitedError("conversations.info", 30),
      new SlackApiError("conversations.info", "invalid_auth", true),
      new SlackApiError("conversations.info", "fatal_error", true),
      new SlackApiError("conversations.info", "timeout", false),
    ]) {
      await joinerFor(error)(base);
    }
    expect(told).toEqual([]);
  });
});

test("whether a channel is archived is Slack's word, and no answer where Slack gives none or there is no token", async () => {
  const ask = (
    seen: Partial<SlackChannelMembership> | Error,
    held: string | null = "held",
  ) =>
    createSlackArchivedCheck({
      slack: slackWith(seen).slack,
      botToken: async () => held,
    })(WORKSPACE, AGENT, "C1");
  expect(await ask({ isArchived: true })).toBe(true);
  expect(await ask({ isArchived: false })).toBe(false);
  await expect(ask({ isArchived: true }, null)).rejects.toThrow();
  await expect(
    ask(new SlackRateLimitedError("conversations.info", 30)),
  ).rejects.toThrow();
});

test("a public channel the bot was removed from is asked about but not joined again; an invite Slack shows is recorded", async () => {
  const recorded: [string, SurfaceMembership][] = [];
  let member = false;
  const calls: string[] = [];
  const joiner = createSlackChannelJoiner({
    bindings: {
      setMembership: async (id, membership) => {
        recorded.push([id, membership]);
        return membership;
      },
      botRemovedFrom: async () => false,
      lastLeaveNoted: async () => null,
      channelNotFound: async () => "unchanged" as const,
    },
    slack: {
      async channelMembership(_token, channelId) {
        calls.push(`info:${channelId}`);
        return { kind: "public_channel", isMember: member, isArchived: false };
      },
      async joinChannel(_token, channelId) {
        calls.push(`join:${channelId}`);
      },
    },
    botToken: async () => "bot-credential",
  });
  const removed = {
    id: "b1",
    workspaceId: WORKSPACE,
    agentId: AGENT,
    channelId: "C1",
    mode: "on",
    membership: { state: "awaiting_invite", error: null },
  } as SurfaceBindingRecord;
  expect(await joiner(removed)).toEqual({
    state: "awaiting_invite",
    error: null,
  });
  expect(recorded).toEqual([]);
  member = true;
  expect(await joiner(removed)).toEqual({ state: "joined", error: null });
  expect(recorded).toEqual([["b1", { state: "joined", error: null }]]);
  expect(calls).toEqual(["info:C1", "info:C1"]);
});

describe("a removal the membership no longer shows", () => {
  function joinerWith(opts: {
    removed: () => boolean;
    onAsk?: () => void;
    lookup?: Error;
    member?: boolean;
  }) {
    const calls: string[] = [];
    const recorded: SurfaceMembership[] = [];
    const guards: (number | null | undefined)[] = [];
    const joiner = createSlackChannelJoiner({
      bindings: {
        setMembership: async (_id, membership, _expected, leaveNoted) => {
          recorded.push(membership);
          guards.push(leaveNoted);
          return membership;
        },
        botRemovedFrom: async (installationId, channelId) => {
          calls.push(`removed?:${installationId}:${channelId}`);
          return opts.removed();
        },
        // The fake's one leave is at 7.
        lastLeaveNoted: async (installationId, channelId) => {
          calls.push(`leave?:${installationId}:${channelId}`);
          return opts.removed() ? 7 : null;
        },
        channelNotFound: async () => "unchanged" as const,
      },
      slack: {
        channelMembership: async (_token, channelId) => {
          calls.push(`info:${channelId}`);
          opts.onAsk?.();
          if (opts.lookup) throw opts.lookup;
          return {
            kind: "public_channel",
            isMember: opts.member ?? false,
            isArchived: false,
          };
        },
        joinChannel: async (_token, channelId) => {
          calls.push(`join:${channelId}`);
        },
      },
      botToken: async () => "bot-credential",
    });
    return { joiner, calls, recorded, guards };
  }
  const binding = (membership: SurfaceMembership | null) =>
    ({
      id: "b1",
      workspaceId: WORKSPACE,
      agentId: AGENT,
      installationId: INSTALLATION,
      channelId: "C1",
      mode: "on",
      membership,
    }) as SurfaceBindingRecord;

  test("a Slack error recorded after the removal does not let the next run join", async () => {
    const lookup = refusal("conversations.info", "missing_scope");
    const first = joinerWith({ removed: () => true, lookup });
    // The error replaces awaiting_invite on the binding.
    expect(
      await first.joiner(binding({ state: "awaiting_invite", error: null })),
    ).toEqual({ state: "config_error", error: "missing_scope" });
    expect(first.recorded).toEqual([
      { state: "config_error", error: "missing_scope" },
    ]);
    // Fixed scope, next run: the membership says nothing of the removal,
    // the channel's event record still does.
    const next = joinerWith({ removed: () => true });
    expect(
      await next.joiner(
        binding({ state: "config_error", error: "missing_scope" }),
      ),
    ).toEqual({ state: "awaiting_invite", error: null });
    expect(next.calls).toEqual([
      `leave?:${INSTALLATION}:C1`,
      "info:C1",
      `removed?:${INSTALLATION}:C1`,
    ]);
    expect(next.guards).toEqual([7]);
  });

  test("a leave noted while Slack was being asked stops the join", async () => {
    let left = false;
    const run = joinerWith({
      removed: () => left,
      onAsk: () => {
        left = true;
      },
    });
    expect(await run.joiner(binding({ state: "joined", error: null }))).toEqual(
      { state: "awaiting_invite", error: null },
    );
    expect(run.calls).toEqual([
      `leave?:${INSTALLATION}:C1`,
      "info:C1",
      `removed?:${INSTALLATION}:C1`,
    ]);
    // The answer is written only while no leave is noted, as before asking.
    expect(run.guards).toEqual([null]);
  });

  test("Slack's answer from before a leave is written only while no newer leave is noted", async () => {
    let left = false;
    const run = joinerWith({
      removed: () => left,
      member: true,
      onAsk: () => {
        left = true;
      },
    });
    expect(
      await run.joiner(binding({ state: "awaiting_invite", error: null })),
    ).toEqual({ state: "joined", error: null });
    // The store refuses it: the leave noted meanwhile left the membership
    // value as this run read it, so only the record shows the change.
    expect(run.recorded).toEqual([{ state: "joined", error: null }]);
    expect(run.guards).toEqual([null]);
  });

  test("with no removal noted, a public channel is joined", async () => {
    const run = joinerWith({ removed: () => false });
    expect(await run.joiner(binding(null))).toEqual({
      state: "joined",
      error: null,
    });
    expect(run.calls).toEqual([
      `leave?:${INSTALLATION}:C1`,
      "info:C1",
      `removed?:${INSTALLATION}:C1`,
      "join:C1",
    ]);
  });
});

describe("the bot's invite", () => {
  function handler(
    bound: Partial<SurfaceBindingRecord> | null,
    kinds: Record<string, SurfaceChannelKind | Error> = {
      G1: "private_channel",
      G2: "private_channel",
      C3: "public_channel",
    },
    botToken: string | null = "xoxb-test",
    fresh = true,
    overtakenAfterCheck = false,
  ) {
    const lifecycle: [string, number | null][] = [];
    const joinKinds: unknown[] = [];
    const asked: string[] = [];
    const demoted: string[] = [];
    const recorded: [string, SurfaceMembership][] = [];
    const welcomed: string[] = [];
    const passed: string[] = [];
    const invited: [string, string][] = [];
    const introduced: [string, string, string][] = [];
    const described: string[] = [];
    const handle = createSlackMemberJoinedHandler({
      agents: {
        resolveSlackEvent: async () => ({
          status: "resolved",
          workspaceId: WORKSPACE,
          agentId: AGENT,
          installationId: INSTALLATION,
          identityId: "identity-1",
          botUserId: BOT,
        }),
      } as never,
      bindings: {
        ensureInvitedChannel: async (_installation, channelId, kind) => {
          invited.push([channelId, kind]);
          return {
            id: bound === null ? "b2" : "b1",
            workspaceId: WORKSPACE,
            agentId: AGENT,
            home: false,
            status: kind === "private_channel" ? "pending_approval" : "ready",
            channelKind: kind,
            ...bound,
          } as SurfaceBindingRecord;
        },
        requireApproval: async (id) => {
          demoted.push(id);
          return {
            id,
            workspaceId: WORKSPACE,
            agentId: AGENT,
            home: false,
            status: "pending_approval",
            channelKind: "private_channel",
          } as SurfaceBindingRecord;
        },
        recordJoin: async (_installation, channelId, id, at, kind) => {
          lifecycle.push([channelId, at]);
          joinKinds.push(kind);
          if (!overtakenAfterCheck) {
            recorded.push([id, { state: "joined", error: null }]);
          }
          return !overtakenAfterCheck;
        },
        observeLifecycle: async (_installation, channelId, at) => {
          lifecycle.push([channelId, at]);
          return fresh;
        },
      },
      introductions: {
        claim: async (input) => {
          introduced.push([
            input.installationId,
            input.channelId,
            input.inviterSlackUserId,
          ]);
          return "queued";
        },
      },
      slack: {
        userInfo: async (_token, userId) => {
          described.push(userId);
          const person = PEOPLE[userId];
          if (person === undefined) throw new Error(`unknown ${userId}`);
          if (person instanceof Error) throw person;
          return { id: userId, team_id: "T1", ...person };
        },
        channelKind: async (_token, channelId) => {
          asked.push(channelId);
          if (kinds[channelId] instanceof Error) throw kinds[channelId];
          return (kinds[channelId] as SurfaceChannelKind | undefined) ?? "dm";
        },
      },
      botToken: async () => botToken,
      welcome: {
        welcome: async (_workspace, agentId) => {
          welcomed.push(agentId);
          return { status: "enqueued", channelId: "G1" };
        },
      },
      next: async (claim) => {
        passed.push(claim.eventType);
      },
    });
    return {
      handle,
      recorded,
      welcomed,
      passed,
      invited,
      introduced,
      described,
      asked,
      demoted,
      lifecycle,
      joinKinds,
    };
  }

  const claim = (event: Record<string, unknown>) =>
    ({
      id: "e1",
      workspaceId: WORKSPACE,
      agentId: AGENT,
      appId: "A1",
      teamId: "T1",
      eventType: String(event.type),
      eventTime: null,
      payload: { event },
    }) as unknown as SurfaceInboundClaim;

  test("the bot invited to its approved home: joined, then the welcome", async () => {
    const h = handler({
      home: true,
      status: "ready",
      channelKind: "private_channel",
    });
    await h.handle(
      claim({ type: "member_joined_channel", user: BOT, channel: "G1" }),
    );
    expect(h.recorded).toEqual([["b1", { state: "joined", error: null }]]);
    expect(h.welcomed).toEqual([AGENT]);
  });

  test("a deleted public channel's bot joining it again tells the store the kind Slack reports now, so one turned private is not put back in use", async () => {
    const h = handler({
      home: false,
      status: "gone",
      channelKind: "public_channel",
    });
    await h.handle(
      claim({ type: "member_joined_channel", user: BOT, channel: "G1" }),
    );
    expect(h.joinKinds).toEqual(["private_channel"]);
    // The ready-only demotion does not run on a gone binding: the store's
    // join decides.
    expect(h.demoted).toEqual([]);
  });

  test("a bound channel that is not home is marked joined, with no welcome", async () => {
    const h = handler({ home: false });
    await h.handle(
      claim({ type: "member_joined_channel", user: BOT, channel: "G1" }),
    );
    expect(h.recorded).toHaveLength(1);
    expect(h.welcomed).toEqual([]);
  });

  test("the bot invited to an unbound channel binds it with the kind Slack reports, joined, with no welcome", async () => {
    const h = handler(null);
    await h.handle(
      claim({
        type: "member_joined_channel",
        user: BOT,
        channel: "G2",
        channel_type: "C",
      }),
    );
    await h.handle(
      claim({ type: "member_joined_channel", user: BOT, channel: "C3" }),
    );
    expect(h.asked).toEqual(["G2", "C3"]);
    expect(h.invited).toEqual([
      ["G2", "private_channel"],
      ["C3", "public_channel"],
    ]);
    expect(h.recorded).toEqual([
      ["b2", { state: "joined", error: null }],
      ["b2", { state: "joined", error: null }],
    ]);
    expect(h.welcomed).toEqual([]);
    expect(h.demoted).toEqual([]);
  });

  test("a private channel waiting for approval is joined but never welcomed, even as the home", async () => {
    const h = handler({ status: "pending_approval", home: true });
    await h.handle(
      claim({ type: "member_joined_channel", user: BOT, channel: "G1" }),
    );
    expect(h.recorded).toEqual([["b1", { state: "joined", error: null }]]);
    expect(h.welcomed).toEqual([]);
  });

  test("a channel bound as public that Slack now calls private waits for approval", async () => {
    const h = handler({
      status: "ready",
      channelKind: "public_channel",
      home: true,
    });
    await h.handle(
      claim({ type: "member_joined_channel", user: BOT, channel: "G1" }),
    );
    expect(h.demoted).toEqual(["b1"]);
    expect(h.recorded).toEqual([["b1", { state: "joined", error: null }]]);
    expect(h.welcomed).toEqual([]);
  });

  test("a read of the kind that fails, or an app with no token, binds nothing and the event fails", async () => {
    const unread = handler(null, { G2: new Error("slack down") });
    await expect(
      unread.handle(
        claim({ type: "member_joined_channel", user: BOT, channel: "G2" }),
      ),
    ).rejects.toThrow("slack down");
    const tokenless = handler(null, undefined, null);
    await expect(
      tokenless.handle(
        claim({ type: "member_joined_channel", user: BOT, channel: "G2" }),
      ),
    ).rejects.toThrow("no bot token");
    expect([...unread.invited, ...tokenless.invited]).toEqual([]);
    expect([...unread.recorded, ...tokenless.recorded]).toEqual([]);
    // The join was noted (and a missed leave acted on) before Slack failed.
    expect(unread.lifecycle).toEqual([["G2", null]]);
    expect(tokenless.lifecycle).toEqual([["G2", null]]);
  });

  test("someone else joining binds nothing; a message goes on", async () => {
    const h = handler({ home: true });
    await h.handle(
      claim({
        type: "member_joined_channel",
        user: "U0PERSON",
        channel: "G1",
      }),
    );
    await h.handle(claim({ type: "app_mention", user: "U0PERSON" }));
    expect(h.asked).toEqual([]);
    expect(h.invited).toEqual([]);
    expect(h.recorded).toEqual([]);
    expect(h.welcomed).toEqual([]);
    expect(h.passed).toEqual(["app_mention"]);
  });

  test("a join that a later leave overtook changes nothing and asks Slack nothing", async () => {
    const h = handler({ home: true }, undefined, undefined, false);
    await h.handle(
      claim({ type: "member_joined_channel", user: BOT, channel: "G1" }),
    );
    expect(h.asked).toEqual([]);
    expect(h.invited).toEqual([]);
    expect(h.recorded).toEqual([]);
    expect(h.welcomed).toEqual([]);
  });

  test("the join is ordered by event_ts, else by the envelope's time", async () => {
    const h = handler({ home: false });
    await h.handle(
      claim({
        type: "member_joined_channel",
        user: BOT,
        channel: "G1",
        event_ts: "1700000000.000250",
      }),
    );
    await h.handle({
      ...claim({ type: "member_joined_channel", user: BOT, channel: "G1" }),
      eventTime: new Date(1_700_000_005_000),
    });
    await h.handle(
      claim({
        type: "member_joined_channel",
        user: BOT,
        channel: "G1",
        event_ts: "not-a-time",
      }),
    );
    // Each join is checked, then recorded, with the same time; the
    // microseconds of event_ts are kept.
    expect(h.lifecycle).toEqual([
      ["G1", 1_700_000_000_000_250],
      ["G1", 1_700_000_000_000_250],
      ["G1", 1_700_000_005_000_000],
      ["G1", 1_700_000_005_000_000],
      ["G1", null],
      ["G1", null],
    ]);
  });

  test("a leave noted between the check and the last write wins: no membership, no welcome", async () => {
    const h = handler(
      { home: true, status: "ready", channelKind: "private_channel" },
      undefined,
      undefined,
      true,
      true,
    );
    await h.handle(
      claim({ type: "member_joined_channel", user: BOT, channel: "G1" }),
    );
    expect(h.invited).toEqual([["G1", "private_channel"]]);
    expect(h.recorded).toEqual([]);
    expect(h.welcomed).toEqual([]);
  });

  test("an event_ts past the safe integer range falls back to the envelope's time", async () => {
    const h = handler({ home: false });
    await h.handle({
      ...claim({
        type: "member_joined_channel",
        user: BOT,
        channel: "G1",
        event_ts: "999999999999.000001",
      }),
      eventTime: new Date(1_700_000_005_000),
    });
    expect(h.lifecycle[0]).toEqual(["G1", 1_700_000_005_000_000]);
  });

  test("a person's invite writes the channel's introduction with the inviter, after the join is recorded", async () => {
    const h = handler({ home: false });
    await h.handle(
      claim({
        type: "member_joined_channel",
        user: BOT,
        channel: "C3",
        inviter: "U0PERSON",
      }),
    );
    await h.handle(
      claim({
        type: "member_joined_channel",
        user: BOT,
        channel: "G1",
        inviter: "U0QUIET",
      }),
    );
    expect(h.recorded).toHaveLength(2);
    expect(h.described).toEqual(["U0PERSON", "U0QUIET"]);
    expect(h.introduced).toEqual([
      [INSTALLATION, "C3", "U0PERSON"],
      [INSTALLATION, "G1", "U0QUIET"],
    ]);
  });

  test.each([
    ["no inviter: the bot joined on its own", undefined, []],
    ["an app's bot user", "U0APP", ["U0APP"]],
    ["a deactivated account", "U0GONE", ["U0GONE"]],
    ["one Slack refused to describe", "U0HIDDEN", ["U0HIDDEN"]],
    ["Slackbot", "USLACKBOT", []],
    ["the agent's own bot", BOT, []],
  ])(
    "an invite by %s writes no introduction",
    async (_name, inviter, described) => {
      const h = handler({ home: false });
      await h.handle(
        claim({
          type: "member_joined_channel",
          user: BOT,
          channel: "C3",
          ...(inviter === undefined ? {} : { inviter }),
        }),
      );
      expect(h.recorded).toHaveLength(1);
      expect(h.described).toEqual(described);
      expect(h.introduced).toEqual([]);
    },
  );

  test.each([
    ["rate limited", "U0LIMITED", "ratelimited"],
    ["no answer", "U0SILENT", "timeout"],
  ])(
    "an inviter Slack did not describe (%s) fails the event, so it is tried again, with nothing written",
    async (_name, inviter, message) => {
      const h = handler({ home: false });
      await expect(
        h.handle(
          claim({
            type: "member_joined_channel",
            user: BOT,
            channel: "C3",
            inviter,
          }),
        ),
      ).rejects.toThrow(message);
      expect(h.introduced).toEqual([]);
    },
  );

  test("a join a leave overtook writes no introduction, even a person's", async () => {
    const h = handler(
      { home: false, status: "ready", channelKind: "private_channel" },
      undefined,
      undefined,
      true,
      true,
    );
    await h.handle(
      claim({
        type: "member_joined_channel",
        user: BOT,
        channel: "G1",
        inviter: "U0PERSON",
      }),
    );
    expect(h.described).toEqual([]);
    expect(h.introduced).toEqual([]);
  });

  test("someone else joining at a person's invite writes no introduction", async () => {
    const h = handler({ home: false });
    await h.handle(
      claim({
        type: "member_joined_channel",
        user: "U0OTHER",
        channel: "C3",
        inviter: "U0PERSON",
      }),
    );
    expect(h.described).toEqual([]);
    expect(h.introduced).toEqual([]);
  });
});

describe("the bot's removal", () => {
  function handler(user = BOT, fresh = true) {
    const left: [string, string, number | null][] = [];
    const passed: string[] = [];
    const handle = createSlackMemberLeftHandler({
      agents: {
        resolveSlackEvent: async () => ({
          status: "resolved",
          workspaceId: WORKSPACE,
          agentId: AGENT,
          installationId: INSTALLATION,
          identityId: "identity-1",
          botUserId: user,
        }),
      } as never,
      bindings: {
        botLeft: async (installation, channelId, at) => {
          left.push([installation, channelId, at]);
          return fresh;
        },
      },
      next: async (claim) => {
        passed.push(claim.eventType);
      },
    });
    return { handle, left, passed };
  }

  const claim = (
    event: Record<string, unknown>,
    eventTime: Date | null = null,
  ) =>
    ({
      id: "e1",
      workspaceId: WORKSPACE,
      agentId: AGENT,
      appId: "A1",
      teamId: "T1",
      eventType: String(event.type),
      eventTime,
      payload: { event },
    }) as unknown as SurfaceInboundClaim;

  test("the bot leaving a channel sends the binding back to approval", async () => {
    const h = handler();
    await h.handle(
      claim({
        type: "member_left_channel",
        user: BOT,
        channel: "G1",
        event_ts: "1700000100.000000",
      }),
    );
    expect(h.left).toEqual([[INSTALLATION, "G1", 1_700_000_100_000_000]]);
    expect(h.passed).toEqual([]);
  });

  // Real Slack sent no member_left_channel when the bot was removed; these
  // go to the bot itself and name no user.
  test.each([
    ["channel_left", "C1"],
    ["group_left", "G1"],
  ])("%s is the bot's own removal from that channel", async (type, channel) => {
    const h = handler();
    await h.handle(claim({ type, channel, event_ts: "1700000100.000000" }));
    expect(h.left).toEqual([[INSTALLATION, channel, 1_700_000_100_000_000]]);
    expect(h.passed).toEqual([]);
  });

  test("another member leaving, or an event of another type, is not the bot's removal", async () => {
    const h = handler();
    await h.handle(
      claim({ type: "member_left_channel", user: "U0PERSON", channel: "G1" }),
    );
    await h.handle(claim({ type: "app_mention", user: "U0PERSON" }));
    expect(h.left).toEqual([]);
    expect(h.passed).toEqual(["app_mention"]);
  });

  test("without event_ts the envelope's time orders the leave", async () => {
    const h = handler();
    await h.handle(
      claim(
        { type: "member_left_channel", user: BOT, channel: "G1" },
        new Date(1_700_000_200_000),
      ),
    );
    expect(h.left[0]?.[2]).toBe(1_700_000_200_000_000);
  });
});
