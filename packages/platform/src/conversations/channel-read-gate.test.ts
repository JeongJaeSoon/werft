import { describe, expect, test } from "bun:test";
import {
  type AnswerChannelsRead,
  type AuthorizationRequest,
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  type SlackChannelSharing,
} from "@werft-ai/contracts";
import {
  type ChannelReadGateRefusal,
  type ChannelReadJudgment,
  createChannelReadGate,
  SEARCH_ANSWER_WITHIN_MS,
} from "./channel-read-gate.ts";
import type {
  AgentChannel,
  ChannelReadStore,
  ChannelReadWithheld,
} from "./ports/channel-read-store.ts";
import type { ConversationToolTurn } from "./ports/conversation-read-tool-store.ts";

const IN_CHANNEL = {
  kind: "channel",
  teamId: "T1",
  channelId: "C1",
  private: false,
} as const;

const FOUND_AT = new Date("2026-12-03T04:12:00.000Z");

/** A person's turn in public #C1, asking of #C2, a public one it may read. */
function setup() {
  const userId = crypto.randomUUID();
  const turn: ConversationToolTurn = {
    turnId: conversationTurnIdSchema.parse(crypto.randomUUID()),
    workspaceId: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    conversationId: conversationIdSchema.parse(crypto.randomUUID()),
    topicId: conversationTopicIdSchema.parse(crypto.randomUUID()),
    requester: { kind: "user", id: userId },
    installationId: "install-1",
    place: IN_CHANNEL,
    thread: { teamId: "T1", channelId: "C1", ts: "100.0" },
  };
  const channel: AgentChannel = {
    installationId: "install-1",
    teamId: "T1",
    channelId: "C2",
    conversationId: conversationIdSchema.parse(crypto.randomUUID()),
    private: false,
    joined: true,
    on: true,
    externalShared: false,
    sharingObservedAt: null,
    seen: true,
  };
  const state = {
    turn: turn as ConversationToolTurn | null,
    channel: channel as AgentChannel | null,
    // The policy's word on one channel's conversation.
    mayView: true,
    usable: true,
    guest: false,
    outsiders: "absent" as "absent" | "present" | "unknown",
    here: "internal" as SlackChannelSharing | null | "unbound",
    there: "internal" as SlackChannelSharing | null,
    // A public channel the agent is not in, as Slack shows it.
    unjoined: null as { sharing: SlackChannelSharing } | null,
    team: "T1" as string | null,
    read: [] as string[] | ChannelReadWithheld,
    readable: true,
    // Channels a search found posts of.
    found: [] as string[],
    // What one found for the turn that armed what woke this one.
    foundBefore: null as AnswerChannelsRead | null,
    // The channels the agent's other work it was told of was said in.
    works: null as { channels: string[] | null } | null,
    // Those of the package updates it, or an earlier turn, was told of.
    updates: null as { channels: string[] | null } | null,
    // How long ago each was read, and found.
    ageMs: 0,
  };
  const seen = {
    asked: [] as AuthorizationRequest[],
    withheld: [] as Parameters<ChannelReadStore["withhold"]>[1][],
  };
  const gate = createChannelReadGate({
    store: {
      agentChannel: async () => state.channel,
      teamOf: async () => state.team,
      channelsRead: async () => {
        if (!state.readable) throw new Error("the reads cannot be read");
        const { ageMs } = state;
        return typeof state.read === "string"
          ? state.read
          : [
              ...state.read.map((channelId) => ({
                channelId,
                channelName: null,
                method: "history" as const,
                readAt: FOUND_AT,
                ageMs,
              })),
              // Each a minute before the one listed ahead of it.
              ...state.found.map((channelId, i) => ({
                channelId,
                channelName: `${channelId}-name`,
                method: "search" as const,
                readAt: new Date(FOUND_AT.getTime() - i * 60_000),
                ageMs,
              })),
            ];
      },
      foundBefore: async () => state.foundBefore,
      worksRead: async () => state.works,
      updatesTold: async () => state.updates,
      turnOf: async () => state.turn,
      localeOf: async () => "ko",
      async withhold(_turnId, why) {
        seen.withheld.push(why);
      },
    },
    authorization: {
      async authorize(request) {
        seen.asked.push(request);
        return {
          outcome: state.mayView ? "allow" : "deny",
          reason_code: state.mayView ? "ok" : "not_found",
          effective_scopes: [],
          policy_version: "test",
          decision_id: crypto.randomUUID(),
        };
      },
      conversationViewerOf: async (_subject, _scope, agentIds) => ({
        userId,
        agentIds: state.usable ? agentIds : [],
        presentIn: [],
        ...(state.guest && { guest: { publicIn: [], dms: true } }),
      }),
    },
    audience: {
      outsidersIn: async () => state.outsiders,
      publicChannel: async () => state.unjoined,
    },
    // Being called in a shared channel is not telling it what is said elsewhere.
    sharingNow: async (_channel, use) =>
      use === "call" ? "internal" : state.there,
    sharingOf: async (_turn, use) => (use === "call" ? "internal" : state.here),
  });
  const inDm = () => {
    turn.place = { kind: "dm", personUserId: userId };
  };
  return {
    state,
    seen,
    turn,
    channel,
    inDm,
    gate,
    judge: () => gate.judge(turn, "C2"),
  };
}

const refused = (
  reason: ChannelReadGateRefusal,
  channelId: string | null = null,
): ChannelReadJudgment => ({
  outcome: "refused",
  reason,
  channel: channelId === null ? null : { teamId: "T1", channelId },
});

describe("a turn asking to read another channel", () => {
  test("reads a public one it is in, for its person and for its own turn", async () => {
    const s = setup();
    expect(await s.judge()).toEqual({ outcome: "open", channel: s.channel });
    s.channel.seen = false;
    s.turn.requester = { kind: "agent", id: s.turn.agentId };
    expect(await s.judge()).toMatchObject({ outcome: "open" });
  });

  // One case per cell of "where what was read may go", by what was read.
  test.each([
    ["public", "the same channel", "open"],
    ["public", "the same channel with a guest in it", "open"],
    ["public", "another channel", "open"],
    ["public", "another channel with a guest in it", "outsiders_here"],
    ["public", "the asker's DM", "open"],
    ["private", "the same channel", "open"],
    ["private", "the same channel with a guest in it", "open"],
    ["private", "another channel", "private_elsewhere"],
    ["private", "the asker's DM", "open"],
  ] as const)(
    "[보안] a %s one, answered in %s: %s",
    async (kind, where, want) => {
      const s = setup();
      s.channel.private = kind === "private";
      if (where.startsWith("the same")) s.channel.channelId = "C1";
      if (where.endsWith("a guest in it")) s.state.outsiders = "present";
      if (where.endsWith("DM")) s.inDm();
      const judged = await s.gate.judge(s.turn, s.channel.channelId);
      expect(judged.outcome === "open" ? "open" : judged.reason).toBe(want);
    },
  );

  test("[보안] the channel it answers in is not read either once another organization shares it, or may", async () => {
    const s = setup();
    s.channel.channelId = "C1";
    s.state.there = "external";
    expect(await s.gate.judge(s.turn, "C1")).toEqual(
      refused("external_shared", "C1"),
    );
    s.state.there = null;
    expect(await s.gate.judge(s.turn, "C1")).toEqual(
      refused("sharing_unconfirmed", "C1"),
    );
  });

  test("the agent's own turn is told of no private one but its own", async () => {
    const s = setup();
    s.turn.requester = { kind: "agent", id: s.turn.agentId };
    s.channel.private = true;
    expect(await s.gate.judge(s.turn, "C1")).toMatchObject({ outcome: "open" });
    s.inDm();
    expect(await s.judge()).toEqual(refused("not_found"));
  });

  test("a person who may not use the agent reads nothing through it", async () => {
    const s = setup();
    s.channel.seen = false;
    expect(await s.judge()).toEqual(refused("private_elsewhere"));
    s.inDm();
    expect(await s.judge()).toEqual(refused("not_found"));
  });

  test("a requester who is neither a person of Werft nor the agent reads nothing", async () => {
    const s = setup();
    s.turn.requester = { kind: "slack_user", id: "U1" };
    expect(await s.judge()).toEqual(refused("private_elsewhere"));
  });

  test("in a channel, a private one and one that is not there read the same, member or not", async () => {
    const s = setup();
    s.channel.private = true;
    for (const mayView of [true, false]) {
      s.state.mayView = mayView;
      expect(await s.judge()).toEqual(refused("private_elsewhere"));
    }
    // Nobody was looked up, so nothing of it shows in the decisions either.
    expect(s.seen.asked).toEqual([]);
    s.state.channel = null;
    expect(await s.judge()).toEqual(refused("private_elsewhere"));
  });

  test("in their DM a person reads a private one as the policy lets them see it", async () => {
    const s = setup();
    s.inDm();
    s.channel.private = true;
    expect(await s.judge()).toMatchObject({ outcome: "open" });
    expect(s.seen.asked).toEqual([
      expect.objectContaining({
        action: "conversation.view",
        resource: {
          kind: "conversation",
          id: s.channel.conversationId,
          owner_scope: s.turn.workspaceId,
        },
        subject: expect.objectContaining({
          actor_user_id: s.turn.requester.id,
        }),
      }),
    ]);
    s.state.mayView = false;
    expect(await s.judge()).toEqual(refused("not_found"));
  });

  test("a private one with no conversation, or that no one approved, reads as one that is not there", async () => {
    const s = setup();
    s.inDm();
    s.channel.private = true;
    s.channel.conversationId = null;
    expect(await s.judge()).toEqual(refused("not_found"));
    s.channel.conversationId = s.turn.conversationId;
    s.channel.joined = false;
    expect(await s.judge()).toEqual(refused("not_found"));
  });

  test("a guest reads a public one only as the policy lets them see it", async () => {
    const s = setup();
    s.inDm();
    s.state.guest = true;
    // The member list is not cached yet: Slack is asked for this one channel.
    s.channel.seen = false;
    expect(await s.judge()).toMatchObject({ outcome: "open" });
    expect(s.seen.asked).toHaveLength(1);
    s.channel.seen = true;
    s.state.mayView = false;
    expect(await s.judge()).toEqual(refused("not_found"));
    s.state.mayView = true;
    s.channel.conversationId = null;
    expect(await s.judge()).toEqual(refused("not_found"));
  });

  test("nothing is read for a place a guest or another organization reads, or may", async () => {
    const s = setup();
    for (const outsiders of ["present", "unknown"] as const) {
      s.state.outsiders = outsiders;
      expect(await s.judge()).toEqual(refused("outsiders_here", "C2"));
    }
    s.state.outsiders = "absent";
    for (const here of ["external", null, "unbound"] as const) {
      s.state.here = here;
      expect(await s.judge()).toEqual(refused("outsiders_here", "C2"));
    }
  });

  test("one the agent is not in, turned off, shared, or not known to be shared says which", async () => {
    const s = setup();
    s.state.there = "external";
    expect(await s.judge()).toEqual(refused("external_shared", "C2"));
    s.state.there = null;
    expect(await s.judge()).toEqual(refused("sharing_unconfirmed", "C2"));
    s.channel.on = false;
    expect(await s.judge()).toEqual(refused("channel_off", "C2"));
    s.channel.joined = false;
    expect(await s.judge()).toEqual(refused("not_in_channel", "C2"));
  });

  test("one the agent never joined is told of only when it is public and the organization's own", async () => {
    const s = setup();
    s.state.channel = null;
    s.state.unjoined = { sharing: "internal" };
    expect(await s.judge()).toEqual(refused("not_in_channel", "C2"));
    s.state.unjoined = { sharing: "external" };
    expect(await s.judge()).toEqual(refused("private_elsewhere"));
  });

  test("a guest, or one who may not use the agent, is not told of a public one it never joined", async () => {
    const s = setup();
    s.inDm();
    s.state.channel = null;
    s.state.unjoined = { sharing: "internal" };
    s.state.guest = true;
    expect(await s.judge()).toEqual(refused("not_found"));
    s.state.guest = false;
    s.state.usable = false;
    expect(await s.judge()).toEqual(refused("not_found"));
    s.state.usable = true;
    s.state.team = null;
    expect(await s.judge()).toEqual(refused("not_found"));
  });

  test("a name no channel has reads as a private one does", async () => {
    const s = setup();
    expect(await s.gate.judge(s.turn, null)).toEqual(
      refused("private_elsewhere"),
    );
    s.inDm();
    expect(await s.gate.judge(s.turn, null)).toEqual(refused("not_found"));
  });
});

describe("[보안] a turn searching the public channels", () => {
  test("may, for a person's own turn, where only the organization's own read", async () => {
    const s = setup();
    expect(await s.gate.searchRefusal(s.turn)).toBeNull();
    s.inDm();
    s.state.outsiders = "present";
    expect(await s.gate.searchRefusal(s.turn)).toBeNull();
  });

  test("may not for a guest, one who may not use the agent, or no person at all", async () => {
    const s = setup();
    s.state.guest = true;
    expect(await s.gate.searchRefusal(s.turn)).toBe("search_off");
    s.state.guest = false;
    s.state.usable = false;
    expect(await s.gate.searchRefusal(s.turn)).toBe("search_off");
    s.state.usable = true;
    for (const kind of ["agent", "slack_user"] as const) {
      s.turn.requester = { kind, id: s.turn.requester.id };
      expect(await s.gate.searchRefusal(s.turn)).toBe("search_off");
    }
  });

  test("may not where a guest or another organization reads, or may", async () => {
    const s = setup();
    for (const outsiders of ["present", "unknown"] as const) {
      s.state.outsiders = outsiders;
      expect(await s.gate.searchRefusal(s.turn)).toBe("outsiders_here");
    }
    s.state.outsiders = "absent";
    s.state.here = "external";
    expect(await s.gate.searchRefusal(s.turn)).toBe("outsiders_here");
  });

  test("takes posts of a public channel, the agent in it or not, and of no other", async () => {
    const s = setup();
    s.state.unjoined = { sharing: "internal" };
    expect(await s.gate.foundRefusal(s.turn, "C2")).toBeNull();
    s.state.channel = null;
    expect(await s.gate.foundRefusal(s.turn, "C2")).toBeNull();
    s.state.unjoined = { sharing: "external" };
    expect(await s.gate.foundRefusal(s.turn, "C2")).toBe("external_shared");
    // Slack did not say it is public.
    s.state.unjoined = null;
    expect(await s.gate.foundRefusal(s.turn, "C2")).toBe("private_elsewhere");
    s.inDm();
    expect(await s.gate.foundRefusal(s.turn, "C2")).toBe("not_found");
    expect(await s.gate.foundRefusal(s.turn, null)).toBe("not_found");
  });

  test("takes none of a channel the agent is off in, or held private here", async () => {
    const s = setup();
    s.state.unjoined = { sharing: "internal" };
    s.channel.on = false;
    expect(await s.gate.foundRefusal(s.turn, "C2")).toBe("channel_off");
    s.channel.private = true;
    expect(await s.gate.foundRefusal(s.turn, "C2")).toBe("private_elsewhere");
  });

  test("what it found is judged again as a search is before it goes out", async () => {
    const s = setup();
    s.state.found = ["C9"];
    // The agent is not in it: no read of its history would be open.
    s.state.channel = null;
    s.state.unjoined = { sharing: "internal" };
    expect(await s.gate.recheck(s.turn.turnId)).toBeNull();
    s.state.unjoined = { sharing: "external" };
    expect(await s.gate.recheck(s.turn.turnId)).not.toBeNull();
    s.state.unjoined = { sharing: "internal" };
    s.state.outsiders = "present";
    expect(await s.gate.recheck(s.turn.turnId)).not.toBeNull();
  });
});

describe("what a turn read, judged again before it goes out", () => {
  test("goes when every channel may still be read", async () => {
    const s = setup();
    expect(await s.gate.recheck(s.turn.turnId)).toBeNull();
    s.state.read = ["C2", "C3"];
    expect(await s.gate.recheck(s.turn.turnId)).toBeNull();
    expect(s.seen.withheld).toEqual([]);
  });

  test("is withheld once any may not, with words that name no channel", async () => {
    const s = setup();
    s.state.read = ["C2"];
    s.state.outsiders = "present";
    const said = await s.gate.recheck(s.turn.turnId);
    expect(said).toEqual({
      locale: "ko",
      text: expect.any(String),
      reason: "channel_read_withheld",
    });
    expect(said?.text).not.toContain("C2");
    expect(s.seen.withheld).toEqual(["withheld"]);
  });

  test("ten minutes after a search found posts it is not said, for good, and Slack is not asked", async () => {
    const s = setup();
    s.state.found = ["C2"];
    s.state.unjoined = { sharing: "internal" };
    s.state.ageMs = SEARCH_ANSWER_WITHIN_MS - 1;
    expect(await s.gate.recheck(s.turn.turnId)).toBeNull();
    s.state.ageMs = SEARCH_ANSWER_WITHIN_MS;
    // Were it judged again, this would be the reason instead.
    s.state.outsiders = "present";
    const late = {
      locale: "ko",
      text: "답이 늦어져 올리지 않았습니다. 다시 물어봐 주세요.",
      reason: "channel_search_answer_late",
    } as const;
    expect(await s.gate.recheck(s.turn.turnId)).toEqual(late);
    // Kept so, a row of the same turn that comes after is told the same.
    s.state.read = "answer_late";
    expect(await s.gate.recheck(s.turn.turnId)).toEqual(late);
    expect(s.seen.withheld).toEqual(["answer_late", "answer_late"]);
  });

  test("a channel read by its history has no such time", async () => {
    const s = setup();
    s.state.read = ["C2"];
    s.state.ageMs = SEARCH_ANSWER_WITHIN_MS * 2;
    expect(await s.gate.recheck(s.turn.turnId)).toBeNull();
  });

  test("[보안] a private channel read in a DM is withheld once the person left it, or the agent did", async () => {
    const s = setup();
    s.inDm();
    s.channel.private = true;
    s.state.read = ["C2"];
    expect(await s.gate.recheck(s.turn.turnId)).toBeNull();
    s.state.mayView = false;
    expect(await s.gate.recheck(s.turn.turnId)).not.toBeNull();
    s.state.mayView = true;
    s.channel.joined = false;
    expect(await s.gate.recheck(s.turn.turnId)).not.toBeNull();
  });

  test("[보안] what a turn was told of the agent's other work is withheld once someone from outside reads there", async () => {
    // Told of its own channel's work, of another's, and of one not known.
    for (const channels of [["C1"], ["C9"], null]) {
      const s = setup();
      s.state.works = { channels };
      const elsewhere = channels?.[0] !== "C1";
      expect(await s.gate.recheck(s.turn.turnId)).toBeNull();
      expect(await s.gate.standing(s.turn.turnId)).toEqual({
        elsewhere,
        open: true,
        channels,
        found: null,
      });
      expect(await s.gate.outsidersRead(s.turn.turnId)).toBe(false);
      for (const held of [
        { outsiders: "present" },
        { outsiders: "unknown" },
        { here: "external_shared" },
        { turn: null },
      ] as const) {
        const now = setup();
        now.state.works = { channels };
        Object.assign(now.state, held);
        expect(await now.gate.recheck(now.turn.turnId)).toMatchObject({
          reason: "channel_read_withheld",
        });
        expect(await now.gate.outsidersRead(now.turn.turnId)).toBe(true);
      }
    }
  });

  test("the channels of other work it was told of count as read, each once", async () => {
    const s = setup();
    s.state.read = ["C2"];
    s.state.works = { channels: ["C2", "C3"] };
    expect(await s.gate.standing(s.turn.turnId)).toMatchObject({
      elsewhere: true,
      channels: ["C2", "C3"],
    });
    s.state.works = { channels: null };
    expect(await s.gate.standing(s.turn.turnId)).toMatchObject({
      elsewhere: true,
      channels: null,
    });
  });

  test.each([
    ["no channel", [], ["C2"]],
    ["its own channel", ["C1"], ["C2", "C1"]],
    ["channels not all known", null, null],
  ])(
    "[보안] a turn that holds what a package update said in %s hands on what is closed to guests",
    async (_, channels, withRead) => {
      for (const where of ["channel", "dm"] as const) {
        const s = setup();
        if (where === "dm") s.inDm();
        s.state.updates = { channels };
        const standing = () => s.gate.standing(s.turn.turnId);
        const held = { elsewhere: true, open: true, found: null };
        expect(await standing()).toEqual({ ...held, channels });
        // Its own answer goes where it was asked all the same.
        expect(await s.gate.recheck(s.turn.turnId)).toBeNull();
        // Beside what it read itself.
        s.state.read = ["C2"];
        expect(await standing()).toEqual({ ...held, channels: withRead });
      }
    },
  );

  test("stays withheld though the channel may be read again, and when its turn is gone", async () => {
    const s = setup();
    s.state.read = "withheld";
    expect(await s.gate.recheck(s.turn.turnId)).not.toBeNull();
    s.state.read = ["C2"];
    s.state.turn = null;
    expect(await s.gate.recheck(s.turn.turnId)).not.toBeNull();
  });
});

describe("[보안] how what a turn read stands for what it left", () => {
  const none = {
    elsewhere: false,
    open: true,
    channels: [] as string[],
    found: null as AnswerChannelsRead | null,
  };
  const open = { ...none, elsewhere: true, channels: ["C2"] };
  const closed = { ...open, open: false };
  // Which channels it was told of is not known either.
  const untold = { ...closed, channels: null };

  test("is said without letting go of the turn's words", async () => {
    const s = setup();
    const standing = () => s.gate.standing(s.turn.turnId);
    expect(await standing()).toEqual(none);
    s.state.read = ["C1"];
    expect(await standing()).toEqual({ ...none, channels: ["C1"] });
    const channels = ["C1", "C2", "C3"];
    s.state.read = ["C1", "C2"];
    s.state.found = ["C2", "C3"];
    s.state.unjoined = { sharing: "internal" };
    // What a search found, the first found first, with when that was.
    const found = {
      history: [],
      search: [
        { id: "C3", name: "C3-name" },
        { id: "C2", name: "C2-name" },
      ],
      found_at: "2026-12-03T04:11:00.000Z",
    };
    expect(await standing()).toEqual({ ...open, channels, found });
    for (const outsiders of ["present", "unknown"] as const) {
      s.state.outsiders = outsiders;
      expect(await standing()).toEqual({ ...closed, channels, found });
    }
    expect(s.seen.withheld).toEqual([]);
  });

  test("a woken turn's says what a search found before it, each channel once, from the first day", async () => {
    const s = setup();
    const before = {
      history: [],
      search: [
        { id: "C2", name: "C2-name" },
        { id: "C9", name: "product" },
      ],
      found_at: "2026-12-01T00:00:00.000Z",
    };
    s.state.foundBefore = before;
    const standing = () => s.gate.standing(s.turn.turnId);
    expect(await standing()).toEqual({ ...none, found: before });
    s.state.found = ["C2"];
    expect((await standing()).found).toEqual(before);
  });

  test("a channel shared since, or not known to be shared, closes it, on either side", async () => {
    const s = setup();
    s.state.read = ["C2"];
    for (const shared of ["external", null] as const) {
      s.state.there = shared;
      expect(await s.gate.standing(s.turn.turnId)).toEqual(closed);
      s.state.there = "internal";
      s.state.here = shared;
      expect(await s.gate.standing(s.turn.turnId)).toEqual(closed);
      s.state.here = "internal";
    }
  });

  test("in a DM any channel is another, and one withheld, of a turn gone, or whose reads cannot be read is closed", async () => {
    const s = setup();
    s.inDm();
    s.state.read = ["C2"];
    expect(await s.gate.standing(s.turn.turnId)).toEqual(open);
    s.state.turn = null;
    expect(await s.gate.standing(s.turn.turnId)).toEqual(untold);
    s.state.read = "withheld";
    expect(await s.gate.standing(s.turn.turnId)).toEqual(untold);
    s.state.readable = false;
    s.state.read = [];
    expect(await s.gate.standing(s.turn.turnId)).toEqual(untold);
    // A post waits for its next try instead: its words are not let go of.
    await expect(s.gate.recheck(s.turn.turnId)).rejects.toThrow();
    expect(s.seen.withheld).toEqual([]);
  });
});

describe("[보안] whether what was read in a channel may be told in a place now", () => {
  type Membership = "member" | "not_member" | "unconfirmed";
  // One case per cell of "where what was read may go", in a channel only
  // members read and in a DM, by who is in the channel it was read in.
  test.each([
    ["public", "there", null, "yes"],
    ["public", "in another channel", null, "yes"],
    ["public", "in a DM", null, "yes"],
    ["private", "there", null, "yes"],
    ["private", "in another channel", null, "no"],
    ["private", "in a DM", "member", "yes"],
    ["private", "in a DM", "not_member", "no"],
    ["private", "in a DM", "unconfirmed", "unknown"],
    ["not joined now and public", "in another channel", null, "yes"],
    ["not joined now and public", "in a DM", null, "yes"],
    ["not joined now, kept as public", "in another channel", null, "unknown"],
    ["not joined now, kept as public", "in a DM", null, "unknown"],
    ["not joined now, kept as private", "in another channel", null, "unknown"],
    ["not joined now, kept as private", "in a DM", null, "unknown"],
    ["not connected and public", "in another channel", null, "yes"],
    ["not connected and public", "in a DM", null, "yes"],
    ["not connected and not shown as public", "in a DM", null, "unknown"],
    [
      "not connected and not shown as public",
      "in another channel",
      null,
      "unknown",
    ],
  ] as const)("one %s, told %s (%p): %s", async (kind, where, isIn, want) => {
    const s = setup();
    s.channel.private = kind.endsWith("private");
    s.channel.joined = !kind.startsWith("not joined");
    if (kind.startsWith("not connected")) s.state.channel = null;
    if (kind.startsWith("not") && kind.endsWith(" and public")) {
      s.state.unjoined = { sharing: "external" };
    }
    const asked: string[] = [];
    const told = await s.gate.mayTell(
      {
        ...s.turn,
        channelId: where === "there" ? "C2" : "C9",
        person:
          where === "in a DM"
            ? {
                userId: s.turn.requester.id,
                isIn: async (channelId): Promise<Membership> => {
                  asked.push(channelId);
                  return isIn ?? "member";
                },
              }
            : null,
      },
      ["C2"],
    );
    expect(told).toBe(want);
    expect(asked).toEqual(isIn === null ? [] : ["C2"]);
  });

  test("of several channels every one must hold, and one that does not outweighs one not known", async () => {
    const s = setup();
    s.channel.private = true;
    const told = (answers: Membership[]) =>
      s.gate.mayTell(
        {
          ...s.turn,
          channelId: "D1",
          person: {
            userId: s.turn.requester.id,
            isIn: async (channelId) =>
              answers[Number(channelId)] ?? "unconfirmed",
          },
        },
        answers.map((_, i) => `${i}`),
      );
    expect(await told(["member", "member"])).toBe("yes");
    expect(await told(["member", "unconfirmed"])).toBe("unknown");
    expect(await told(["unconfirmed", "not_member", "member"])).toBe("no");
  });

  test("a person who is a guest now, or may not use the agent, is told none, asked of no channel", async () => {
    for (const held of [{ guest: true }, { usable: false }]) {
      const s = setup();
      Object.assign(s.state, held);
      expect(
        await s.gate.mayTell(
          {
            ...s.turn,
            channelId: "D1",
            person: { userId: s.turn.requester.id, isIn: async () => "member" },
          },
          ["C2"],
        ),
      ).toBe("no");
    }
  });
});
