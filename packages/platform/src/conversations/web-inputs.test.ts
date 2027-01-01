import { describe, expect, test } from "bun:test";
import {
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationId,
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnId,
  parseUserId,
} from "@werft-ai/contracts";
import type { AgentRecord } from "../agents/ports/agent-store.ts";
import type {
  ConversationInputStore,
  ResendMirrorRequest,
  TakeWebInputRequest,
  TakeWebInputResult,
} from "./ports/conversation-input-store.ts";
import type { ConversationKey } from "./ports/conversation-store.ts";
import {
  type ConversationPostGrant,
  createWebInputService,
  type ReceiveWebInput,
  WEB_INPUT_TURN_REFUSAL_ORDER,
  type WebInputTurnRequest,
  type WebInputTurnStanding,
  type WebInputTurnStart,
  webInputTurnRefusal,
  webInputTurnRefused,
} from "./web-inputs.ts";

const allowed: WebInputTurnStanding = {
  agent: { status: "active", rollout: "on", dmEnabled: true },
  release: true,
  connection: true,
  tooLong: false,
};

describe("why a web input's turn does not start", () => {
  test("overlapping refusals give the first in the order: archived before the switch and the release, paused before the connection, paused before one-to-one off, one-to-one off before the switch and the release, the switch before the release, paused before the text", () => {
    const cells: [WebInputTurnStanding, string, string][] = [
      [
        {
          ...allowed,
          agent: { status: "archived", rollout: "off", dmEnabled: true },
          release: false,
        },
        "archived",
        "agent_inactive",
      ],
      [
        {
          ...allowed,
          agent: { status: "paused", rollout: "on", dmEnabled: true },
          connection: false,
        },
        "paused",
        "agent_inactive",
      ],
      [
        {
          ...allowed,
          agent: { status: "paused", rollout: "on", dmEnabled: false },
        },
        "paused",
        "agent_inactive",
      ],
      [
        {
          ...allowed,
          agent: { status: "active", rollout: "shadow", dmEnabled: false },
          release: false,
        },
        "dm_off",
        "dm_off",
      ],
      [
        {
          ...allowed,
          agent: { status: "active", rollout: "on", dmEnabled: false },
          connection: false,
          tooLong: true,
        },
        "dm_off",
        "dm_off",
      ],
      [
        {
          ...allowed,
          agent: { status: "active", rollout: "shadow", dmEnabled: true },
          release: false,
        },
        "rollout_off",
        "rollout_off",
      ],
      [
        {
          ...allowed,
          agent: { status: "paused", rollout: "on", dmEnabled: true },
          tooLong: true,
        },
        "paused",
        "agent_inactive",
      ],
      // Deleted, the rest unread.
      [
        { agent: null, release: false, connection: false, tooLong: true },
        "unknown_agent",
        "unknown_agent",
      ],
    ];
    for (const [standing, refusal, outcome] of cells) {
      expect(webInputTurnRefusal(standing), refusal).toBe(refusal as never);
      expect(webInputTurnRefused(refusal as never)).toEqual({
        outcome,
      } as never);
    }
    expect(webInputTurnRefusal(allowed)).toBeNull();
  });

  test("every set of refusals that hold gives the earliest of them in the order", () => {
    // The order as decided, written out: the constant is held to it, and
    // every set's answer is read from it, not from the constant.
    const ORDER = [
      "unknown_agent",
      "archived",
      "paused",
      "dm_off",
      "rollout_off",
      "no_active_release",
      "connection_unavailable",
      "too_long",
    ] as const;
    expect(WEB_INPUT_TURN_REFUSAL_ORDER).toEqual(ORDER);
    const standingOf = (held: ReadonlySet<string>): WebInputTurnStanding => ({
      agent: held.has("unknown_agent")
        ? null
        : {
            status: held.has("archived")
              ? "archived"
              : held.has("paused")
                ? "paused"
                : "active",
            rollout: held.has("rollout_off") ? "off" : "on",
            dmEnabled: !held.has("dm_off"),
          },
      release: !held.has("no_active_release"),
      connection: !held.has("connection_unavailable"),
      tooLong: held.has("too_long"),
    });
    let sets = 0;
    for (let mask = 0; mask < 2 ** ORDER.length; mask++) {
      const held = new Set(ORDER.filter((_, i) => (mask >> i) & 1));
      // One status at a time: archived stands for both.
      if (held.has("archived") && held.has("paused")) continue;
      sets += 1;
      expect(webInputTurnRefusal(standingOf(held)), [...held].join("+")).toBe(
        ORDER.find((cause) => held.has(cause)) ?? null,
      );
    }
    // All sets but the quarter holding both statuses.
    expect(sets).toBe(192);
  });
});

const allow: ConversationPostGrant = {
  action: "conversation.post",
  conversationId: "c1" as ConversationId,
  decision: { outcome: "allow", reason_code: "ok" },
};

const person = parseUserId(crypto.randomUUID());
const inputOf = crypto.randomUUID() as ConversationInputId;
const topicOf = crypto.randomUUID() as ConversationTopicId;

function harness(options: {
  member?: boolean;
  taken?: TakeWebInputResult["outcome"];
  resent?: Awaited<ReturnType<ConversationInputStore["resendMirror"]>>;
  started?: WebInputTurnStart;
  /** The agent's one-to-one setting; null for an agent gone. */
  dmEnabled?: boolean | null;
}) {
  const agentReads: string[] = [];
  const keys: ConversationKey[] = [];
  const takes: TakeWebInputRequest[] = [];
  const resends: ResendMirrorRequest[] = [];
  const starts: WebInputTurnRequest[] = [];
  const inputs: ConversationInputStore = {
    isMember: async () => options.member ?? true,
    resendMirror: async (request) => {
      resends.push(request);
      return options.resent ?? "enqueued";
    },
    keepNotStarted: async () => {},
    takeWebInput: async (request) => {
      takes.push(request);
      const outcome = options.taken ?? "taken";
      if (outcome !== "taken" && outcome !== "replayed") return { outcome };
      return {
        outcome,
        receipt: {
          inputId: inputOf,
          topicId: topicOf,
          seq: 1,
          requester: { kind: "user", id: request.requesterUserId },
          slackMirror: "not_target",
        },
      };
    },
  };
  const service = createWebInputService({
    conversations: {
      findOrCreateConversation: async (key) => {
        keys.push(key);
        return { ...key, id: "c1" as ConversationId };
      },
    },
    inputs,
    turns: {
      start: async (request) => {
        starts.push(request);
        return options.started ?? { outcome: "duplicate" };
      },
    },
    agents: {
      get: async (_workspaceId, agentId) => {
        agentReads.push(agentId);
        const dmEnabled =
          options.dmEnabled === undefined ? true : options.dmEnabled;
        return dmEnabled === null
          ? null
          : ({ agent: { dm_enabled: dmEnabled } } as AgentRecord);
      },
    },
  });
  return { service, keys, takes, resends, starts, agentReads };
}

const dmInput = (
  overrides: Partial<ReceiveWebInput> = {},
): ReceiveWebInput => ({
  grant: allow,
  workspaceId: "ws",
  agentId: "a1",
  requesterUserId: person,
  webSessionId: null,
  place: { kind: "dm" },
  topicId: null,
  clientMessageId: "msg-1",
  body: "hello",
  ...overrides,
});

describe("web input receipt", () => {
  test("takes nothing without an allowing conversation.post decision", async () => {
    for (const grant of [
      null,
      { ...allow, decision: { outcome: "deny", reason_code: "role" } },
      { ...allow, action: "session.submit" },
    ] as (ConversationPostGrant | null)[]) {
      const { service, takes, keys } = harness({});
      expect(await service.receive(dmInput({ grant }))).toEqual({
        outcome: "refused",
        reason: "not_allowed",
      });
      expect(takes).toEqual([]);
      expect(keys).toEqual([]);
    }
  });

  test("a decision on another conversation allows nothing here", async () => {
    const { service, takes } = harness({});
    expect(
      await service.receive(
        dmInput({
          grant: { ...allow, conversationId: "c2" as ConversationId },
        }),
      ),
    ).toEqual({ outcome: "refused", reason: "not_allowed" });
    expect(takes).toEqual([]);
  });

  test("refuses a malformed key or an empty text before anything else", async () => {
    const { service, takes } = harness({});
    for (const clientMessageId of ["", "a b", "x".repeat(129), "msg/1"]) {
      expect(await service.receive(dmInput({ clientMessageId }))).toEqual({
        outcome: "invalid",
        field: "client_message_id",
      });
    }
    expect(await service.receive(dmInput({ body: "" }))).toEqual({
      outcome: "invalid",
      field: "body",
    });
    expect(takes).toEqual([]);
  });

  test("a body the database would not keep as sent, a NUL or a lone surrogate in it, is refused before a conversation is found", async () => {
    const { service, keys, takes } = harness({});
    for (const body of ["a\u0000b", "a\ud800", "\udc00b", "\udc00\ud800"]) {
      expect(await service.receive(dmInput({ body }))).toEqual({
        outcome: "invalid",
        field: "body",
      });
    }
    expect([keys, takes]).toEqual([[], []]);
    expect(await service.receive(dmInput({ body: "a😀" }))).toMatchObject({
      outcome: "taken",
    });
  });

  test("a body longer than a turn's input is refused before it is taken", async () => {
    const { service, takes, keys, starts } = harness({});
    expect(
      await service.receive(
        dmInput({ body: "x".repeat(CONVERSATION_TURN_TEXT_MAX + 1) }),
      ),
    ).toEqual({ outcome: "invalid", field: "body" });
    expect(takes).toEqual([]);
    expect(keys).toEqual([]);
    expect(starts).toEqual([]);
    expect(
      await service.receive(
        dmInput({ body: "x".repeat(CONVERSATION_TURN_TEXT_MAX) }),
      ),
    ).toMatchObject({ outcome: "taken" });
  });

  test("a taken input, and a replay of it, each ask for its turn, whose start the result carries", async () => {
    const turnId = crypto.randomUUID() as ConversationTurnId;
    for (const [taken, started] of [
      ["taken", { outcome: "queued", turnId }],
      // A replay after a start that was lost: the store makes it once.
      ["replayed", { outcome: "queued", turnId }],
      // A replay after a start that went: one turn, the input's.
      ["replayed", { outcome: "duplicate" }],
      // Refused, the input is kept and says why.
      ["taken", { outcome: "rollout_off" }],
      ["taken", { outcome: "agent_inactive" }],
      // Turned off after the receive read it on: the turn start refuses.
      ["taken", { outcome: "dm_off" }],
    ] as const) {
      const { service, starts } = harness({ taken, started });
      expect(await service.receive(dmInput())).toMatchObject({
        outcome: taken,
        receipt: { inputId: inputOf, topicId: topicOf },
        turn: started,
      });
      expect(starts).toEqual([
        {
          workspaceId: "ws",
          agentId: "a1",
          conversationId: "c1" as ConversationId,
          conversationKind: "dm",
          topicId: topicOf,
          inputId: inputOf,
          requesterUserId: person,
          text: "hello",
        },
      ]);
    }
  });

  test("nothing the store refuses asks for a turn", async () => {
    for (const taken of [
      "body_mismatch",
      "topic_mismatch",
      "not_member",
      "unlinked",
      "topic_not_found",
    ] as const) {
      const { service, starts } = harness({ taken });
      await service.receive(dmInput());
      expect(starts).toEqual([]);
    }
  });

  test("a DM is the person's conversation; the request carries the server's requester", async () => {
    const { service, keys, takes } = harness({});
    expect(await service.receive(dmInput())).toMatchObject({
      outcome: "taken",
      receipt: { requester: { kind: "user", id: person } },
    });
    expect(keys).toEqual([
      { kind: "dm", workspaceId: "ws", agentId: "a1", personUserId: person },
    ]);
    expect(takes).toEqual([
      {
        workspaceId: "ws",
        agentId: "a1",
        requesterUserId: person,
        webSessionId: null,
        conversationId: "c1" as ConversationId,
        topicId: null,
        clientMessageId: "msg-1" as never,
        body: "hello",
      },
    ]);
  });

  test("a channel input is the channel's conversation", async () => {
    const { service, keys } = harness({});
    await service.receive(
      dmInput({ place: { kind: "channel", teamId: "T1", channelId: "C1" } }),
    );
    expect(keys).toEqual([
      {
        kind: "channel",
        workspaceId: "ws",
        agentId: "a1",
        teamId: "T1",
        channelId: "C1",
      },
    ]);
  });

  test("a non-member is refused before a conversation is made", async () => {
    const { service, keys, takes } = harness({ member: false });
    expect(await service.receive(dmInput())).toEqual({
      outcome: "refused",
      reason: "not_member",
    });
    expect(keys).toEqual([]);
    expect(takes).toEqual([]);
  });

  test("a DM to an agent whose one-to-one conversations are off is refused before it is kept: only the granted conversation found, no input, no turn", async () => {
    const { service, keys, takes, starts, agentReads } = harness({
      dmEnabled: false,
    });
    expect(await service.receive(dmInput())).toEqual({
      outcome: "refused",
      reason: "dm_off",
    });
    expect(agentReads).toEqual(["a1"]);
    expect(keys).toEqual([
      { kind: "dm", workspaceId: "ws", agentId: "a1", personUserId: person },
    ]);
    expect(takes).toEqual([]);
    expect(starts).toEqual([]);
  });

  test("one-to-one off refuses no channel input, and an agent gone is left to the turn start", async () => {
    const channel = harness({ dmEnabled: false });
    expect(
      await channel.service.receive(
        dmInput({ place: { kind: "channel", teamId: "T1", channelId: "C1" } }),
      ),
    ).toMatchObject({ outcome: "taken" });
    expect(channel.agentReads).toEqual([]);
    const gone = harness({
      dmEnabled: null,
      started: { outcome: "unknown_agent" },
    });
    expect(await gone.service.receive(dmInput())).toMatchObject({
      outcome: "taken",
      turn: { outcome: "unknown_agent" },
    });
    expect(gone.takes).toHaveLength(1);
  });

  test("the one-to-one setting is read after the decision, membership and the grant's conversation, a refusal of any reading no agent", async () => {
    const elsewhere = harness({ dmEnabled: false });
    expect(
      await elsewhere.service.receive(
        dmInput({
          grant: { ...allow, conversationId: "c2" as ConversationId },
        }),
      ),
    ).toEqual({ outcome: "refused", reason: "not_allowed" });
    expect(elsewhere.agentReads).toEqual([]);
    const notMember = harness({ dmEnabled: false, member: false });
    expect(await notMember.service.receive(dmInput())).toEqual({
      outcome: "refused",
      reason: "not_member",
    });
    expect(notMember.agentReads).toEqual([]);
    const notAllowed = harness({ dmEnabled: false });
    expect(await notAllowed.service.receive(dmInput({ grant: null }))).toEqual({
      outcome: "refused",
      reason: "not_allowed",
    });
    expect(notAllowed.agentReads).toEqual([]);
  });

  test("maps the store's outcomes", async () => {
    expect(
      await harness({ taken: "body_mismatch" }).service.receive(dmInput()),
    ).toEqual({ outcome: "conflict" });
    expect(
      await harness({ taken: "topic_mismatch" }).service.receive(dmInput()),
    ).toEqual({ outcome: "conflict" });
    expect(
      await harness({ taken: "replayed" }).service.receive(dmInput()),
    ).toMatchObject({ outcome: "replayed" });
    for (const reason of [
      "not_member",
      "unlinked",
      "topic_not_found",
    ] as const) {
      expect(
        await harness({ taken: reason }).service.receive(dmInput()),
      ).toEqual({ outcome: "refused", reason });
    }
  });
});

describe("sending a web input's Slack mirror again", () => {
  const inputId = "00000000-0000-4000-8000-0000000000aa" as ConversationInputId;
  const resend = (grant: ConversationPostGrant | null) => ({
    grant,
    workspaceId: "ws",
    agentId: "a1",
    requesterUserId: "u1",
    inputId,
  });

  test("asks the store for the person's own input, in the conversation the grant was for", async () => {
    const { service, resends } = harness({});
    expect(await service.resendMirror(resend(allow))).toEqual({
      outcome: "enqueued",
    });
    expect(resends).toEqual([
      {
        workspaceId: "ws",
        agentId: "a1",
        requesterUserId: "u1",
        conversationId: "c1" as ConversationId,
        inputId,
      },
    ]);
  });

  test("sends nothing without an allowing conversation.post decision", async () => {
    for (const grant of [
      null,
      { ...allow, decision: { outcome: "deny", reason_code: "role" } },
      { ...allow, action: "session.submit" },
    ] as (ConversationPostGrant | null)[]) {
      const { service, resends } = harness({});
      expect(await service.resendMirror(resend(grant))).toEqual({
        outcome: "refused",
        reason: "not_allowed",
      });
      expect(resends).toEqual([]);
    }
  });

  test("an input not found, or not unconfirmed, says so", async () => {
    expect(
      await harness({ resent: "not_found" }).service.resendMirror(
        resend(allow),
      ),
    ).toEqual({ outcome: "refused", reason: "not_found" });
    expect(
      await harness({ resent: "not_unconfirmed" }).service.resendMirror(
        resend(allow),
      ),
    ).toEqual({ outcome: "not_unconfirmed" });
  });
});
