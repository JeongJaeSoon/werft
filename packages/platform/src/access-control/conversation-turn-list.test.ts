import { describe, expect, spyOn, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  type AuthorizationDecision,
  type ConversationInputId,
  type ConversationTurnId,
  conversationInputIdSchema,
  conversationTurnIdSchema,
  INITIATOR_ROOT_KINDS,
  slackMessageUrl,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { testCaller, userPrincipal } from "@werft-ai/testkit/callers";
import type { AgentRecord } from "../agents/ports/agent-store.ts";
import type { ThreadPostTexts } from "../conversations/ports/thread-post-texts.ts";
import type { SessionStartChannels } from "../sessions/ports/session-start-channels.ts";
import { conversationChannels } from "../sessions/session-start-channel-reads.ts";
import type { ConversationChannels } from "./channel-names.ts";
import {
  type ConversationTurnListStore,
  createConversationTurnListService,
  type StoredConversationTurnAsked,
  type StoredConversationTurnDetail,
} from "./conversation-turn-list.ts";
import { callerFor, createAuthorizationPolicy } from "./policy.ts";
import type { ConversationPlaceFacts } from "./ports/conversation-access.ts";
import { SessionServiceError } from "./service-errors.ts";

const WORKSPACE = "019a0000-0000-7000-8000-000000000021";
const AGENT = "019a0000-0000-7000-8000-000000000022";
const MINA = {
  user_id: "019a0000-0000-7000-8000-000000000023",
  display_name: "Mina",
  active: true,
};

/** It leaves no author out: none of these reads may ask it. */
const auditPostTexts: ThreadPostTexts = {
  texts: () => Promise.reject(new Error("only an audit read asks this")),
};

/** Slack could say nothing of any channel. */
const unnamed: ConversationChannels = async (_caller, places) =>
  places.map(() => null);
const allOpen: ConversationChannels = async (_caller, places) =>
  places.map(() => ({ name: "deploys", is_private: false }));

function service(allow = true, exists = true, guest = false) {
  const authorized: unknown[] = [];
  const paged: Parameters<ConversationTurnListStore["page"]>[0][] = [];
  const list = createConversationTurnListService({
    authorization: {
      ...(guest
        ? {
            conversationViewerOf: async () => ({
              userId: MINA.user_id,
              agentIds: [AGENT],
              presentIn: [],
              guest: { dms: true, publicIn: [] },
            }),
          }
        : {}),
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
        return { items: [], nextCursor: "next", people: [MINA] };
      },
      turn: async () => null,
      conversationPage: async () => null,
      texts: async () => ({ inputs: new Map(), answer: null }),
      repositoryReads: async () => [],
      channelReads: async () => NO_CHANNEL_READS,
    },
    postTexts: { texts: async () => new Map() },
    auditPostTexts,
    channels: unnamed,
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
    expect(page).toEqual({ items: [], next_cursor: "next", people: [MINA] });
    expect(paged).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        // A policy that answers no viewer lets no conversation be seen.
        viewer: { userId: null, agentIds: [], presentIn: [] },
        rootKinds: null,
        cursor: "abc",
        limit: 20,
      },
    ]);
  });

  test("[보안] a guest is told no one's name", async () => {
    const { list } = service(true, true, true);
    const page = await list.listConversationTurns(
      testCaller(WORKSPACE),
      AGENT,
      { limit: 20 },
    );
    expect(page).toEqual({ items: [], next_cursor: "next", people: [] });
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

// Who sees which turn, under the real policy: the tab is the agent's people's;
// a turn in it is the conversation's own view.
const USERS = {
  // A workspace owner in no private channel, and no DM's person.
  admin: randomUUID(),
  // A member who administers the agent, in no private channel.
  agentAdmin: randomUUID(),
  // A member of the managing team who administers nothing, in no private one.
  team: randomUUID(),
  // A member who administers the agent and is in the private channel now.
  channelMember: randomUUID(),
  // A workspace owner whose own DM it is.
  self: randomUUID(),
  // A member with no hand in the agent.
  other: randomUUID(),
} as const;
type Who = keyof typeof USERS;
const ROLES: Record<Who, WorkspaceRole> = {
  admin: "owner",
  agentAdmin: "member",
  team: "member",
  channelMember: "member",
  self: "owner",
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

const CHANNEL_IDS: Record<string, string> = {
  [PRIVATE]: "G0PRIVATE",
  [DM]: "D0DIRECT",
};

type Turn = { id: ConversationTurnId; conversationId: string };
function turnRow(conversationId: string): StoredConversationTurnDetail {
  const id = conversationTurnIdSchema.parse(randomUUID());
  const channelId = CHANNEL_IDS[conversationId] ?? "C0PUBLIC";
  const thread = {
    team_id: "T0TEAM",
    channel_id: channelId,
    thread_ts: "1764000000.000100",
  };
  return {
    conversationId,
    channelId: conversationId === DM ? null : channelId,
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
      slack_thread: {
        ...thread,
        url: slackMessageUrl(channelId, thread.thread_ts),
      },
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

/** Named as Slack tells of them now, to who is asked for. */
type Named = SessionStartChannels["named"];
const namedByKind: Named = async ({ channelId, viewerUserId }) =>
  channelId === "C0PUBLIC"
    ? { name: "deploys", is_private: false }
    : {
        name: viewerUserId === USERS.channelMember ? "secret-ops" : null,
        is_private: true,
      };

function world(named = namedByKind) {
  const rows = new Map<string, StoredConversationTurnDetail>();
  for (const conversationId of [PUBLIC, PRIVATE, DM]) {
    const row = turnRow(conversationId);
    rows.set(conversationId, row);
  }
  const textReads: unknown[] = [];
  const webTexts = new Map<ConversationInputId, string>();
  const slackAsked: unknown[] = [];
  const whenAsked: (() => void)[] = [];
  const placeReads: ConversationTurnId[] = [];
  const recorded: { action: string; outcome: string }[] = [];
  const store: ConversationTurnListStore = {
    conversationPage: async () => null,
    page: async ({ viewer }) => ({
      items: [...rows.values()]
        .filter(({ conversationId }) => {
          const place = PLACES[conversationId];
          if (place?.kind === "dm") return place.personUserId === viewer.userId;
          return place?.kind === "channel" && place.private
            ? viewer.presentIn.includes(conversationId)
            : viewer.agentIds.includes(AGENT);
        })
        .map(
          ({ proposal: _proposal, ...row }): StoredConversationTurnAsked => row,
        ),
      nextCursor: null,
      people: [],
    }),
    turn: async ({ turnId }) => {
      const row = [...rows.values()].find(({ item }) => item.id === turnId);
      return row === undefined ? null : { ...row, toldOfUpdate: false };
    },
    texts: async (input) => {
      textReads.push(input);
      return { inputs: webTexts, answer: "SECRET ANSWER" };
    },
    repositoryReads: async (turnId) => {
      placeReads.push(turnId);
      return [READ_PLACE];
    },
    // Told of as the same viewer the list is narrowed by.
    channelReads: async (_turnId, viewer) => ({
      items: [],
      hidden: viewer.agentIds.includes(AGENT) ? 1 : 0,
    }),
  };
  const postTexts: ThreadPostTexts = {
    texts: async (input) => {
      slackAsked.push(input);
      for (const then of whenAsked) then();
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
      relationTo: async (_workspaceId, _agentId, userId) =>
        userId === USERS.agentAdmin || userId === USERS.channelMember
          ? "manager"
          : userId !== USERS.other
            ? "team_member"
            : null,
      usageOf: async () => ({ allowed: true, basis: "public", teamId: null }),
    },
    channelMembers: {
      isMember: async ({ userId }) => userId === USERS.channelMember,
      membership: async () => "unconfirmed",
      cachedMembership: async ({ userId }) =>
        userId === USERS.channelMember ? "member" : "not_member",
      answerMembership: async () => "unconfirmed",
    },
    conversations: {
      placeOf: async (_workspaceId, id) => PLACES[id] ?? null,
      privatePlaces: async () => [
        { conversationId: PRIVATE, agentId: AGENT, channelId: "G0PRIVATE" },
      ],
      publicPlaces: async () => [],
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
    auditPostTexts,
    channels: conversationChannels({ named, botName: async () => null }),
  });
  const turn = (conversationId: string): Turn => {
    const row = rows.get(conversationId);
    if (!row) throw new Error("no row");
    return { id: row.item.id, conversationId };
  };
  return {
    list,
    turn,
    rows,
    textReads,
    webTexts,
    slackAsked,
    whenAsked,
    placeReads,
    recorded,
  };
}

const NO_CHANNEL_READS = { items: [], hidden: 0 };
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

describe("which turns are there, by who reads them", () => {
  // The conversations whose turns each reader of the tab has.
  const SEES: Record<Exclude<Who, "other">, readonly string[]> = {
    admin: [PUBLIC],
    agentAdmin: [PUBLIC],
    team: [PUBLIC],
    channelMember: [PUBLIC, PRIVATE],
    self: [PUBLIC, DM],
  };

  test("the list gives a public channel's turns to every reader of the tab, and any other as conversation.view does", async () => {
    for (const [who, conversations] of Object.entries(SEES)) {
      const { list, turn } = world();
      const page = await list.listConversationTurns(caller(who as Who), AGENT, {
        limit: 50,
      });
      expect<unknown>({
        who,
        lines: page.items.map((item) => [
          item.id,
          item.asked,
          // Told by the turn's own read alone.
          item.decision_reason,
          item.withheld,
        ]),
      }).toEqual({
        who,
        lines: conversations.map((id) => [
          turn(id).id,
          { body: "SECRET MESSAGE", body_state: null },
          null,
          false,
        ]),
      });
    }
  });

  const askedOf = async (
    { list }: ReturnType<typeof world>,
    who: Who = "admin",
  ) =>
    (
      await list.listConversationTurns(caller(who), AGENT, { limit: 50 })
    ).items.map((item) => item.asked);

  test("what was asked is one line of its first part; none for a turn no message asked for, nor one whose record is gone", async () => {
    const held = world();
    const row = held.rows.get(PUBLIC) as StoredConversationTurnDetail;
    const { message } = row;
    if (message === null) throw new Error("no message");
    const web = { ...message, source: "web" as const, post: null };
    held.rows.set(PUBLIC, { ...row, message: web });
    const said = async (text: string) => {
      held.webTexts.set(web.id, text);
      return askedOf(held);
    };
    expect(await said("  배포를\n\n  다시 \t해 줘 ")).toEqual([
      { body: "배포를 다시 해 줘", body_state: null },
    ]);
    expect(await said("가".repeat(120))).toEqual([
      { body: "가".repeat(120), body_state: null },
    ]);
    expect(await said("👍".repeat(121))).toEqual([
      { body: `${"👍".repeat(120)}…`, body_state: null },
    ]);
    held.webTexts.clear();
    expect(await askedOf(held)).toEqual([
      { body: null, body_state: "unavailable" },
    ]);
    held.rows.set(PUBLIC, { ...row, message: null });
    expect(await askedOf(held)).toEqual([null]);
    held.rows.set(PUBLIC, {
      ...row,
      message: null,
      slackOnly: { post: message.post },
    });
    expect(await askedOf(held)).toEqual([null]);
    expect(held.slackAsked).toEqual([]);
  });

  test("a page asks Slack once a thread, of its 24 newest threads, and says it read no further", async () => {
    const held = world();
    const row = held.rows.get(PUBLIC) as StoredConversationTurnDetail;
    held.rows.clear();
    for (let index = 0; index < 30; index += 1) {
      for (const turn of ["a", "b"]) {
        const next = turnRow(PUBLIC);
        held.rows.set(`${index}${turn}`, {
          ...next,
          thread: row.thread && { ...row.thread, ts: `${index + 1}.000100` },
        });
      }
    }
    const asked = await askedOf(held);
    expect(held.slackAsked).toHaveLength(24);
    expect(asked.map((one) => one?.body_state ?? "read")).toEqual([
      ...Array(48).fill("read"),
      ...Array(12).fill("not_loaded"),
    ]);
  });

  test("a page begins no more thread reads once Slack has been slow", async () => {
    const held = world();
    const row = held.rows.get(PUBLIC) as StoredConversationTurnDetail;
    held.rows.clear();
    for (let index = 0; index < 10; index += 1) {
      held.rows.set(`${index}`, {
        ...turnRow(PUBLIC),
        thread: row.thread && { ...row.thread, ts: `${index + 1}.000100` },
      });
    }
    const clock = spyOn(performance, "now");
    let at = 0;
    clock.mockImplementation(() => at);
    held.whenAsked.push(() => {
      at = 1_500;
    });
    try {
      const asked = await askedOf(held);
      expect(held.slackAsked).toHaveLength(8);
      expect(asked.slice(8)).toEqual(
        Array(2).fill({ body: null, body_state: "not_loaded" }),
      );
    } finally {
      clock.mockRestore();
    }
  });

  test("a turn names its channel as a session does, and a DM's names none", async () => {
    const { list, rows } = world();
    const placesOf = async (who: Who) =>
      (
        await list.listConversationTurns(caller(who), AGENT, { limit: 50 })
      ).items.map((item) => [item.slack_channel, item.slack_thread !== null]);
    const open = [{ name: "deploys", is_private: false }, true];
    expect(await placesOf("admin")).toEqual([open]);
    expect(await placesOf("channelMember")).toEqual([
      open,
      [{ name: "secret-ops", is_private: true }, true],
    ]);
    expect(await placesOf("self")).toEqual([open, [null, true]]);
    // One in no thread yet is in its channel all the same.
    const row = rows.get(PUBLIC) as StoredConversationTurnDetail;
    rows.set(PUBLIC, { ...row, item: { ...row.item, slack_thread: null } });
    expect(await placesOf("admin")).toEqual([[open[0], false]]);
  });

  test("[보안] of a private channel the reader is not in, neither its name, its id nor what was said is told, in the list or by id", async () => {
    // Slack made it private since; no binding says so yet.
    const { list, turn, textReads, slackAsked } = world(
      async ({ viewerUserId }) => ({
        name: viewerUserId === USERS.channelMember ? "secret-ops" : null,
        is_private: true,
      }),
    );
    const read = async (who: Who) => [
      (await list.listConversationTurns(caller(who), AGENT, { limit: 50 }))
        .items[0],
      await list.readConversationTurn(caller(who), AGENT, turn(PUBLIC).id),
    ];
    for (const who of ["admin", "agentAdmin"] as const) {
      const [listed, opened] = await read(who);
      const told = JSON.stringify([listed, opened]);
      expect(told).not.toContain("C0PUBLIC");
      expect(told).not.toContain("secret-ops");
      const place = {
        slack_channel: { name: null, is_private: true },
        slack_thread: null,
      };
      expect(listed).toMatchObject({
        ...place,
        asked: { body: null, body_state: "withheld" },
      });
      const said = { body: null, body_state: "withheld" };
      expect(opened).toMatchObject({
        turn: { ...place, decision_reason: null, withheld: true },
        messages: [{ ...said, slack: null }],
        answer: said,
        proposal: null,
        repository_reads: null,
      });
      expect(opened).not.toHaveProperty("channel_reads");
    }
    expect(slackAsked).toEqual([]);
    expect(textReads).toEqual([
      { inputIds: [], turnId: null },
      { inputIds: [], turnId: null },
    ]);
    const [listed, opened] = await read("channelMember");
    for (const seen of [listed, opened]) {
      expect(JSON.stringify(seen)).toContain("secret-ops");
      expect(JSON.stringify(seen)).toContain("C0PUBLIC");
      expect(JSON.stringify(seen)).toContain("SECRET MESSAGE");
    }
    expect(opened).toMatchObject({
      turn: { decision_reason: "배포 절차를 물어 답함", withheld: false },
      answer: { body: "SECRET ANSWER", body_state: null },
    });
  });

  test("a channel Slack can say nothing of keeps its thread, and has neither a name nor what was asked", async () => {
    for (const named of [
      async () => ({
        name: null,
        is_private: true,
        unconfirmed: true as const,
      }),
      () => Promise.reject(new Error("Slack is away")),
    ]) {
      const { list, turn } = world(named);
      for (const who of ["admin", "agentAdmin", "channelMember"] as const) {
        const opened = await list.readConversationTurn(
          caller(who),
          AGENT,
          turn(PUBLIC).id,
        );
        expect(opened.turn.slack_thread?.channel_id).toBe("C0PUBLIC");
        expect(opened.messages[0]?.slack).not.toBeNull();
        expect(JSON.stringify(opened)).not.toMatch(/SECRET|배포/);
      }
      const { items } = await list.listConversationTurns(
        caller("admin"),
        AGENT,
        { limit: 50 },
      );
      expect(items).toMatchObject([
        {
          slack_channel: null,
          slack_thread: { channel_id: "C0PUBLIC" },
          asked: { body: null, body_state: "withheld" },
        },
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

  test("a turn by its id is whole to whoever has it in the list, and to anyone else 404 with nothing of it read", async () => {
    for (const [who, conversations] of Object.entries(SEES)) {
      for (const id of [PUBLIC, PRIVATE, DM]) {
        const { list, turn, textReads, slackAsked, placeReads, recorded } =
          world();
        const read = list.readConversationTurn(
          caller(who as Who),
          AGENT,
          turn(id).id,
        );
        if (conversations.includes(id)) {
          expect(await read).toMatchObject({
            turn: { decision_reason: "배포 절차를 물어 답함", withheld: false },
            messages: [{ body: "SECRET MESSAGE", body_state: null }],
            answer: { body: "SECRET ANSWER", body_state: null },
            repository_reads: [READ_PLACE],
            channel_reads: { items: [], hidden: 1 },
          });
          continue;
        }
        expect<unknown>({ who, id, code: await code(read) }).toEqual({
          who,
          id,
          code: "NOT_FOUND",
        });
        expect([textReads, slackAsked, placeReads]).toEqual([[], [], []]);
        expect(recorded).toContainEqual({
          action: "conversation.view",
          outcome: "deny",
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

  test("a proposing turn: its proposal and result, its words as the answer's are", async () => {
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
    const { list, turn, rows } = world();
    rows.set(PUBLIC, proposing(turnRow(PUBLIC)));
    const read = await list.readConversationTurn(
      caller("admin"),
      AGENT,
      turn(PUBLIC).id,
    );
    expect(read.answer).toEqual({ body: "SECRET ANSWER", body_state: null });
    expect<unknown>(read.proposal).toEqual(PROPOSAL);
  });

  test("a routine draft's turn: its words are the answer as a reply's are", async () => {
    const { list, turn, rows } = world();
    const row = turnRow(PUBLIC);
    rows.set(PUBLIC, {
      ...row,
      item: { ...row.item, decision: "propose_routine" as const },
    });
    const read = await list.readConversationTurn(
      caller("admin"),
      AGENT,
      turn(PUBLIC).id,
    );
    expect(read.answer).toEqual({ body: "SECRET ANSWER", body_state: null });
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
        page: async () => ({ items: [], nextCursor: null, people: [] }),
        conversationPage: async () => null,
        turn: async () => ({ ...row, toldOfUpdate: false }),
        texts: async () => ({
          inputs: texts.inputs ?? new Map(),
          answer: texts.answer ?? null,
        }),
        repositoryReads: async () => [],
        channelReads: async () => NO_CHANNEL_READS,
      },
      postTexts: { texts: async () => slack },
      auditPostTexts,
      channels: allOpen,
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
    const service = () =>
      createConversationTurnListService({
        authorization: {
          authorize: async () =>
            ({ outcome: "allow", reason_code: "ok" }) as AuthorizationDecision,
        },
        agents: { get: async () => ({ id: AGENT }) as unknown as AgentRecord },
        store: {
          page: async () => ({ items: [], nextCursor: null, people: [] }),
          conversationPage: async () => null,
          turn: async () => ({ ...row, toldOfUpdate: false }),
          texts: async () => ({ inputs: new Map(), answer: "답" }),
          repositoryReads: async () => [],
          channelReads: async () => NO_CHANNEL_READS,
        },
        postTexts: {
          texts: async () => {
            asked += 1;
            return new Map();
          },
        },
        auditPostTexts,
        channels: allOpen,
      }).readConversationTurn(caller("admin"), AGENT, row.item.id);
    const link = {
      slack: {
        ts: "1764000000.000300",
        url: "https://slack.com/archives/C0PUBLIC/p1764000000000300",
      },
    };
    const open = await service();
    expect(open.messages).toEqual([]);
    expect(open.slack_only).toEqual(link);
    expect(open.answer).toEqual({ body: "답", body_state: null });
    expect(asked).toBe(0);
    // Its sources named no place: still Slack's, with no link.
    row.slackOnly = { post: null };
    expect((await service()).slack_only).toEqual({ slack: null });
  });
});
