import { describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  type AuthorizationDecision,
  type ConversationInputId,
  type ConversationTurnId,
  conversationInputIdSchema,
  conversationTurnIdSchema,
  INITIATOR_ROOT_KINDS,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { testCaller, userPrincipal } from "@werft-ai/testkit/callers";
import type { AgentRecord } from "../agents/ports/agent-store.ts";
import type { ThreadPostTexts } from "../conversations/ports/thread-post-texts.ts";
import {
  type ConversationTurnListStore,
  createConversationTurnListService,
  type StoredConversationTurn,
  type StoredConversationTurnDetail,
} from "./conversation-turn-list.ts";
import { callerFor, createAuthorizationPolicy } from "./policy.ts";
import type { ConversationPlaceFacts } from "./ports/conversation-access.ts";
import { SessionServiceError } from "./service-errors.ts";

const WORKSPACE = "019a0000-0000-7000-8000-000000000021";
const AGENT = "019a0000-0000-7000-8000-000000000022";

function service(allow = true, exists = true) {
  const authorized: unknown[] = [];
  const paged: Parameters<ConversationTurnListStore["page"]>[0][] = [];
  const list = createConversationTurnListService({
    authorization: {
      authorize: async (request: unknown) => {
        authorized.push(request);
        return (allow
          ? { outcome: "allow", reason_code: "ok" }
          : {
              outcome: "deny",
              reason_code: "role",
              effective_scopes: [],
            }) as unknown as AuthorizationDecision;
      },
    },
    agents: {
      get: async (workspaceId, agentId) =>
        exists && workspaceId === WORKSPACE && agentId === AGENT
          ? ({ id: AGENT } as unknown as AgentRecord)
          : null,
    },
    store: {
      page: async (input) => {
        paged.push(input);
        return { items: [], nextCursor: "next" };
      },
      turn: async () => null,
      conversationPage: async () => null,
      texts: async () => ({ inputs: new Map(), answer: null }),
      repositoryReads: async () => [],
    },
    postTexts: { texts: async () => new Map() },
  });
  return { list, authorized, paged };
}

describe("who reads an agent's conversation turns", () => {
  test("one refused conversation_turn.read on the agent reads nothing", async () => {
    const { list, authorized, paged } = service(false);
    await expect(
      list.listConversationTurns(testCaller(WORKSPACE), AGENT, { limit: 50 }),
    ).rejects.toBeInstanceOf(SessionServiceError);
    expect(JSON.stringify(authorized)).toContain("conversation_turn.read");
    expect(JSON.stringify(authorized)).toContain(AGENT);
    expect(paged).toEqual([]);
  });

  test("one allowed reads the page of the workspace's agent as asked", async () => {
    const { list, paged } = service();
    const page = await list.listConversationTurns(
      testCaller(WORKSPACE),
      AGENT,
      {
        limit: 20,
        cursor: "abc",
      },
    );
    expect(page).toEqual({ items: [], next_cursor: "next" });
    expect(paged).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        rootKinds: null,
        cursor: "abc",
        limit: 20,
      },
    ]);
  });

  test("an agent the workspace does not hold, or no longer, is 404 and reads nothing", async () => {
    const { list, paged } = service(true, false);
    const refused = await list
      .listConversationTurns(testCaller(WORKSPACE), AGENT, { limit: 50 })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect((refused as SessionServiceError).code).toBe("NOT_FOUND");
    expect(paged).toEqual([]);
  });

  test("initiator reads the shared split of root kinds", async () => {
    const { list, paged } = service();
    for (const initiator of ["person", "agent"] as const) {
      await list.listConversationTurns(testCaller(WORKSPACE), AGENT, {
        limit: 50,
        initiator,
      });
    }
    expect(paged.map((input) => input.rootKinds)).toEqual([
      INITIATOR_ROOT_KINDS.person,
      INITIATOR_ROOT_KINDS.agent,
    ]);
  });
});

// Who sees what of a turn, under the real policy: the tab is its admins'
// and the agent's admins'; the text is the conversation's own view.
const USERS = {
  // A workspace admin in no private channel, and no DM's person.
  admin: randomUUID(),
  // A member who administers the agent, in no private channel.
  agentAdmin: randomUUID(),
  // A member who administers the agent and is in the private channel now.
  channelMember: randomUUID(),
  // A workspace admin whose own DM it is.
  self: randomUUID(),
  // A member with no hand in the agent.
  other: randomUUID(),
} as const;
type Who = keyof typeof USERS;
const ROLES: Record<Who, WorkspaceRole> = {
  admin: "admin",
  agentAdmin: "member",
  channelMember: "member",
  self: "admin",
  other: "member",
};

const PUBLIC = randomUUID();
const PRIVATE = randomUUID();
const DM = randomUUID();
const PLACES: Record<string, ConversationPlaceFacts> = {
  [PUBLIC]: {
    agentId: AGENT,
    kind: "channel",
    channelId: "C0PUBLIC",
    private: false,
  },
  [PRIVATE]: {
    agentId: AGENT,
    kind: "channel",
    channelId: "G0PRIVATE",
    private: true,
  },
  [DM]: { agentId: AGENT, kind: "dm", personUserId: USERS.self },
};

const caller = (who: Who) =>
  callerFor(
    userPrincipal(USERS[who], WORKSPACE, ROLES[who]),
    { kind: "web" },
    "r",
  );

type Turn = { id: ConversationTurnId; conversationId: string };
function turnRow(conversationId: string): StoredConversationTurnDetail {
  const id = conversationTurnIdSchema.parse(randomUUID());
  const closed = conversationId !== PUBLIC;
  const channelId = conversationId === DM ? "D0DIRECT" : "C0PUBLIC";
  return {
    conversationId,
    closed,
    item: {
      id,
      started_at: "2026-12-07T05:00:00.000Z",
      ended_at: "2026-12-07T05:00:09.000Z",
      state: "decided",
      limit: null,
      refusal: null,
      end_reason: null,
      end_detail: null,
      requester: { kind: "user", user_id: USERS.self },
      decision: "reply",
      models: ["claude-haiku-4-5"],
      input_tokens: 10,
      output_tokens: 5,
      cost_usd: "0.000100",
      unpriced_calls: 0,
      slack_thread: null,
      thread_task_session_id: null,
      place: conversationId === DM ? "dm" : "channel",
      decision_reason: "배포 절차를 물어 답함",
      read_tools: ["read_thread"],
    },
    thread: { teamId: "T0TEAM", channelId, ts: "1764000000.000100" },
    message: {
      id: conversationInputIdSchema.parse(randomUUID()),
      source: "slack",
      sentAt: "2026-12-07T05:00:00.000Z",
      post: { channelId, ts: "1764000000.000100" },
    },
    slackOnly: null,
    proposal: null,
  };
}

function world() {
  const rows = new Map<string, StoredConversationTurnDetail>();
  for (const conversationId of [PUBLIC, PRIVATE, DM]) {
    const row = turnRow(conversationId);
    rows.set(conversationId, row);
  }
  const textReads: unknown[] = [];
  const slackAsked: unknown[] = [];
  const placeReads: ConversationTurnId[] = [];
  const recorded: { action: string; outcome: string }[] = [];
  const store: ConversationTurnListStore = {
    conversationPage: async () => null,
    page: async () => ({
      items: [...rows.values()].map(
        ({ item, conversationId, closed }): StoredConversationTurn => ({
          item,
          conversationId,
          closed,
        }),
      ),
      nextCursor: null,
    }),
    turn: async ({ turnId }) =>
      [...rows.values()].find((row) => row.item.id === turnId) ?? null,
    texts: async (input) => {
      textReads.push(input);
      return { inputs: new Map(), answer: "SECRET ANSWER" };
    },
    repositoryReads: async (turnId) => {
      placeReads.push(turnId);
      return [READ_PLACE];
    },
  };
  const postTexts: ThreadPostTexts = {
    texts: async (input) => {
      slackAsked.push(input);
      return new Map(
        input.posts.map((post) => [
          post.ts,
          { state: "read" as const, text: "SECRET MESSAGE" },
        ]),
      );
    },
  };
  const authorization = createAuthorizationPolicy({
    identity: {
      reread: async (s) => ({ status: "ok", principal: s.principal }),
    },
    agents: {
      agentOf: async () => AGENT,
      isAdmin: async (_workspaceId, _agentId, userId) =>
        userId === USERS.agentAdmin || userId === USERS.channelMember,
      isInside: async (_workspaceId, _agentId, userId) =>
        userId !== USERS.other,
      usageOf: async () => ({ allowed: true, basis: "public", teamId: null }),
    },
    conversations: {
      placeOf: async (_workspaceId, id) => PLACES[id] ?? null,
      slackLinked: async () => true,
      isMember: async ({ userId }) => userId === USERS.channelMember,
      archived: async () => false,
      listening: async () => "free",
    },
    decisions: {
      record: async (entry) => {
        recorded.push({
          action: entry.request.action,
          outcome: entry.decision.outcome,
        });
      },
    },
  });
  const list = createConversationTurnListService({
    authorization,
    agents: {
      get: async () => ({ id: AGENT }) as unknown as AgentRecord,
    },
    store,
    postTexts,
  });
  const turn = (conversationId: string): Turn => {
    const row = rows.get(conversationId);
    if (!row) throw new Error("no row");
    return { id: row.item.id, conversationId };
  };
  return { list, turn, rows, textReads, slackAsked, placeReads, recorded };
}

const READ_PLACE = {
  kind: "file",
  repository: "web",
  path: "src/retry.ts",
  number: null,
  commit: randomBytes(20).toString("hex"),
  read_at: "2026-12-07T05:00:04.000Z",
};

async function code(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  return error instanceof SessionServiceError ? error.code : error;
}

describe("a turn's text, by who reads it", () => {
  const OPEN_LINE = {
    decision_reason: "배포 절차를 물어 답함",
    withheld: false,
  };
  const SHUT_LINE = { decision_reason: null, withheld: true };

  test("the list: a public channel's reason for every reader of the tab; a private channel's for its members now; a DM's for its person", async () => {
    const want: Record<Exclude<Who, "other">, unknown[]> = {
      admin: [OPEN_LINE, SHUT_LINE, SHUT_LINE],
      agentAdmin: [OPEN_LINE, SHUT_LINE, SHUT_LINE],
      channelMember: [OPEN_LINE, OPEN_LINE, SHUT_LINE],
      self: [OPEN_LINE, SHUT_LINE, OPEN_LINE],
    };
    for (const [who, lines] of Object.entries(want)) {
      const { list } = world();
      const page = await list.listConversationTurns(caller(who as Who), AGENT, {
        limit: 50,
      });
      expect<unknown>({
        who,
        lines: page.items.map((item) => ({
          decision_reason: item.decision_reason,
          withheld: item.withheld,
        })),
      }).toEqual({ who, lines });
      // Metadata stays every tab reader's: the tools a turn used included.
      expect(page.items.map((item) => item.read_tools)).toEqual([
        ["read_thread"],
        ["read_thread"],
        ["read_thread"],
      ]);
    }
  });

  test("the list and a turn are refused to a member with no hand in the agent", async () => {
    const { list, turn, textReads, slackAsked } = world();
    expect(
      await code(
        list.listConversationTurns(caller("other"), AGENT, { limit: 50 }),
      ),
    ).toBe("FORBIDDEN");
    expect(
      await code(
        list.readConversationTurn(caller("other"), AGENT, turn(DM).id),
      ),
    ).toBe("FORBIDDEN");
    expect(textReads).toEqual([]);
    expect(slackAsked).toEqual([]);
  });

  test("a turn: who reads its message, answer and reason", async () => {
    const OPEN = {
      reason: "배포 절차를 물어 답함",
      withheld: false,
      message: { body: "SECRET MESSAGE", body_state: null },
      answer: { body: "SECRET ANSWER", body_state: null },
    };
    const SHUT = {
      reason: null,
      withheld: true,
      message: { body: null, body_state: "withheld" },
      answer: { body: null, body_state: "withheld" },
    };
    const want: Record<
      Exclude<Who, "other">,
      Record<"public" | "private" | "dm", unknown>
    > = {
      admin: { public: OPEN, private: SHUT, dm: SHUT },
      agentAdmin: { public: OPEN, private: SHUT, dm: SHUT },
      channelMember: { public: OPEN, private: OPEN, dm: SHUT },
      self: { public: OPEN, private: SHUT, dm: OPEN },
    };
    for (const [who, places] of Object.entries(want)) {
      for (const [place, expected] of Object.entries(places)) {
        const { list, turn } = world();
        const id =
          place === "public" ? PUBLIC : place === "private" ? PRIVATE : DM;
        const read = await list.readConversationTurn(
          caller(who as Who),
          AGENT,
          turn(id).id,
        );
        expect<unknown>({
          who,
          place,
          got: {
            reason: read.turn.decision_reason,
            withheld: read.turn.withheld,
            message: {
              body: read.messages[0]?.body,
              body_state: read.messages[0]?.body_state,
            },
            answer: read.answer,
          },
        }).toEqual({ who, place, got: expected });
      }
    }
  });

  test("a turn's repository places as its text: another's DM and a private channel the admin is not in withhold them, unread", async () => {
    const want: Record<
      Exclude<Who, "other">,
      Record<"public" | "private" | "dm", "shown" | "withheld">
    > = {
      admin: { public: "shown", private: "withheld", dm: "withheld" },
      agentAdmin: { public: "shown", private: "withheld", dm: "withheld" },
      channelMember: { public: "shown", private: "shown", dm: "withheld" },
      self: { public: "shown", private: "withheld", dm: "shown" },
    };
    for (const [who, places] of Object.entries(want)) {
      for (const [place, expected] of Object.entries(places)) {
        const { list, turn, placeReads } = world();
        const id =
          place === "public" ? PUBLIC : place === "private" ? PRIVATE : DM;
        const read = await list.readConversationTurn(
          caller(who as Who),
          AGENT,
          turn(id).id,
        );
        expect<unknown>({
          who,
          place,
          places: read.repository_reads,
          asked: placeReads,
        }).toEqual({
          who,
          place,
          places: expected === "shown" ? [READ_PLACE] : null,
          asked: expected === "shown" ? [turn(id).id] : [],
        });
      }
    }
  });

  test("an API key reads no turn and so no repository place, whatever it holds", async () => {
    const { list, turn, placeReads } = world();
    const key = testCaller(WORKSPACE);
    for (const id of [PUBLIC, PRIVATE, DM]) {
      expect(
        await code(list.readConversationTurn(key, AGENT, turn(id).id)),
      ).toBe("FORBIDDEN");
    }
    expect(placeReads).toEqual([]);
  });

  test("another's DM: neither Werft's text nor Slack is read, and the refusal is recorded", async () => {
    const { list, turn, textReads, slackAsked, recorded } = world();
    const read = await list.readConversationTurn(
      caller("admin"),
      AGENT,
      turn(DM).id,
    );
    expect(read.messages[0]?.slack).toEqual({
      ts: "1764000000.000100",
      url: "https://slack.com/archives/D0DIRECT/p1764000000000100",
    });
    expect(JSON.stringify(read)).not.toContain("SECRET");
    expect(textReads).toEqual([]);
    expect(slackAsked).toEqual([]);
    expect(recorded).toContainEqual({
      action: "conversation.view",
      outcome: "deny",
    });
  });

  test("one's own DM: Slack is asked for that one post in the turn's thread, and the view is recorded", async () => {
    const { list, turn, slackAsked, recorded } = world();
    await list.readConversationTurn(caller("self"), AGENT, turn(DM).id);
    expect(slackAsked).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        thread: {
          teamId: "T0TEAM",
          channelId: "D0DIRECT",
          ts: "1764000000.000100",
        },
        dm: true,
        posts: [
          { ts: "1764000000.000100", sentAt: "2026-12-07T05:00:00.000Z" },
        ],
      },
    ]);
    expect(recorded).toContainEqual({
      action: "conversation.view",
      outcome: "allow",
    });
  });

  test("a channel turn's post is read from Slack as no DM's", async () => {
    const { list, turn, slackAsked } = world();
    await list.readConversationTurn(caller("self"), AGENT, turn(PUBLIC).id);
    expect(slackAsked.map((asked) => (asked as { dm: boolean }).dm)).toEqual([
      false,
    ]);
  });

  test("a proposing turn: its proposal and result for every reader of the tab, its words as the answer's are", async () => {
    const proposing = (row: StoredConversationTurnDetail) => ({
      ...row,
      item: { ...row.item, decision: "propose_task" as const },
      proposal: {
        effect: "proposed" as const,
        state: "started" as const,
        result: "completed" as const,
      },
    });
    const PROPOSAL = {
      effect: "proposed",
      state: "started",
      result: "completed",
    };
    for (const [who, place, answer] of [
      ["admin", PUBLIC, { body: "SECRET ANSWER", body_state: null }],
      ["admin", PRIVATE, { body: null, body_state: "withheld" }],
      ["channelMember", PRIVATE, { body: "SECRET ANSWER", body_state: null }],
    ] as const) {
      const { list, turn, rows } = world();
      const row = rows.get(place);
      if (!row) throw new Error("no row");
      rows.set(place, proposing(row));
      const read = await list.readConversationTurn(
        caller(who),
        AGENT,
        turn(place).id,
      );
      expect<unknown>({
        who,
        answer: read.answer,
        proposal: read.proposal,
      }).toEqual({ who, answer, proposal: PROPOSAL });
    }
  });

  test("a routine draft's turn: its words are the answer as a reply's are, withheld from whoever may not read the place", async () => {
    for (const [who, place, answer] of [
      ["admin", PUBLIC, { body: "SECRET ANSWER", body_state: null }],
      ["admin", PRIVATE, { body: null, body_state: "withheld" }],
      ["channelMember", PRIVATE, { body: "SECRET ANSWER", body_state: null }],
    ] as const) {
      const { list, turn, rows } = world();
      const row = rows.get(place);
      if (!row) throw new Error("no row");
      rows.set(place, {
        ...row,
        item: { ...row.item, decision: "propose_routine" as const },
      });
      const read = await list.readConversationTurn(
        caller(who),
        AGENT,
        turn(place).id,
      );
      expect<unknown>({ who, answer: read.answer }).toEqual({ who, answer });
    }
  });

  test("a turn with no proposal answers none", async () => {
    const { list, turn } = world();
    const read = await list.readConversationTurn(
      caller("admin"),
      AGENT,
      turn(PUBLIC).id,
    );
    expect(read.proposal).toBeNull();
  });

  test("a turn no list would show is 404", async () => {
    const { list } = world();
    expect(
      await code(
        list.readConversationTurn(
          caller("admin"),
          AGENT,
          conversationTurnIdSchema.parse(randomUUID()),
        ),
      ),
    ).toBe("NOT_FOUND");
  });
});

describe("a turn's message as Slack or Werft gives it", () => {
  function one(
    detail: Partial<StoredConversationTurnDetail>,
    slack: Map<
      string,
      | { state: "read"; text: string }
      | { state: "loading" | "unavailable" | "deleted" | "not_loaded" }
    >,
    texts: {
      inputs?: Map<ConversationInputId, string>;
      answer?: string | null;
    } = {},
  ) {
    const row = { ...turnRow(PUBLIC), ...detail };
    return createConversationTurnListService({
      authorization: {
        authorize: async () =>
          ({ outcome: "allow", reason_code: "ok" }) as AuthorizationDecision,
      },
      agents: { get: async () => ({ id: AGENT }) as unknown as AgentRecord },
      store: {
        page: async () => ({ items: [], nextCursor: null }),
        conversationPage: async () => null,
        turn: async () => row,
        texts: async () => ({
          inputs: texts.inputs ?? new Map(),
          answer: texts.answer ?? null,
        }),
        repositoryReads: async () => [],
      },
      postTexts: { texts: async () => slack },
    }).readConversationTurn(caller("admin"), AGENT, row.item.id);
  }

  test("Slack's word on a post is its body state", async () => {
    for (const state of [
      "loading",
      "unavailable",
      "deleted",
      "not_loaded",
    ] as const) {
      const read = await one({}, new Map([["1764000000.000100", { state }]]), {
        answer: "답",
      });
      expect(read.messages[0]).toMatchObject({ body: null, body_state: state });
    }
    // Slack said nothing of it: unavailable, and the link stays.
    const silent = await one({}, new Map());
    expect(silent.messages[0]).toMatchObject({
      body: null,
      body_state: "unavailable",
      slack: { ts: "1764000000.000100" },
    });
  });

  test("a web message's kept text as written, and unavailable once it is gone", async () => {
    const inputId = conversationInputIdSchema.parse(randomUUID());
    const web = {
      message: {
        id: inputId,
        source: "web" as const,
        sentAt: "2026-12-07T05:00:00.000Z",
        post: null,
      },
    };
    const kept = await one(web, new Map(), {
      inputs: new Map([[inputId, "<b>배포</b> & 설정"]]),
      answer: "답",
    });
    expect(kept.messages[0]).toMatchObject({
      body: "<b>배포</b> & 설정",
      body_state: null,
    });
    expect(kept.answer).toEqual({ body: "답", body_state: null });
    const gone = await one(web, new Map());
    expect(gone.messages[0]).toMatchObject({
      body: null,
      body_state: "unavailable",
    });
    expect(gone.answer).toEqual({ body: null, body_state: "unavailable" });
  });

  test("a turn with no reply has no answer, and one with no message input none", async () => {
    const read = await one(
      {
        item: { ...turnRow(PUBLIC).item, decision: "no_reply" },
        message: null,
      },
      new Map(),
    );
    expect(read.answer).toBeNull();
    expect(read.messages).toEqual([]);
    expect(read.slack_only).toBeNull();
  });

  test("a Slack message whose input row is gone is Slack's alone: its link, never a read of it", async () => {
    let asked = 0;
    const row: StoredConversationTurnDetail = {
      ...turnRow(PUBLIC),
      message: null,
      slackOnly: { post: { channelId: "C0PUBLIC", ts: "1764000000.000300" } },
    };
    const service = (allow: boolean) =>
      createConversationTurnListService({
        authorization: {
          authorize: async (request) =>
            (allow || request.action !== "conversation.view"
              ? { outcome: "allow", reason_code: "ok" }
              : { outcome: "deny", reason_code: "x" }) as AuthorizationDecision,
        },
        agents: { get: async () => ({ id: AGENT }) as unknown as AgentRecord },
        store: {
          page: async () => ({ items: [], nextCursor: null }),
          conversationPage: async () => null,
          turn: async () => ({ ...row, closed: !allow }),
          texts: async () => ({ inputs: new Map(), answer: "답" }),
          repositoryReads: async () => [],
        },
        postTexts: {
          texts: async () => {
            asked += 1;
            return new Map();
          },
        },
      }).readConversationTurn(caller("admin"), AGENT, row.item.id);
    const link = {
      slack: {
        ts: "1764000000.000300",
        url: "https://slack.com/archives/C0PUBLIC/p1764000000000300",
      },
    };
    const open = await service(true);
    expect(open.messages).toEqual([]);
    expect(open.slack_only).toEqual(link);
    expect(open.answer).toEqual({ body: "답", body_state: null });
    // Withheld, the place is metadata as a message's link is.
    const shut = await service(false);
    expect(shut.turn.withheld).toBe(true);
    expect(shut.messages).toEqual([]);
    expect(shut.slack_only).toEqual(link);
    expect(asked).toBe(0);
    // Its sources named no place: still Slack's, with no link.
    row.slackOnly = { post: null };
    expect((await service(true)).slack_only).toEqual({ slack: null });
  });
});
