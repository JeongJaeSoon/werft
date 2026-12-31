import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationId,
  type ConversationRollout,
  type ConversationTopicId,
  conversationIdSchema,
  conversationInputIdSchema,
  conversationTopicIdSchema,
  type DmMessage,
  type DmNotStartedReason,
  type DmTalkItem,
  type Principal,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { checkedWith } from "@werft-ai/system";
import { userPrincipal } from "@werft-ai/testkit/callers";
import { companyRules } from "@werft-ai/testkit/company-rules";
import {
  callerFor,
  createAuthorizationPolicy,
} from "../access-control/policy.ts";
import type { ConversationAccess } from "../access-control/ports/conversation-access.ts";
import type { DecisionEntry } from "../access-control/ports/decision-log.ts";
import { SessionServiceError } from "../access-control/service-errors.ts";
import type { AgentRecord } from "../agents/ports/agent-store.ts";
import {
  type ConversationReadGrant,
  createDirectMessageReadService,
  createDirectMessageReads,
} from "./direct-message-reads.ts";
import type { DirectMessageReadStore } from "./ports/direct-message-read-store.ts";
import type { DmTalkReadStore } from "./ports/dm-talk-read-store.ts";
import type {
  ThreadPostText,
  ThreadPostTexts,
} from "./ports/thread-post-texts.ts";
import type { SourcePlace } from "./source-sets.ts";

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
// Usable by the workspace's owners alone.
const PRIVATE_AGENT = randomUUID();
const CONNECTION = "anthropic-main";

type Who = "admin" | "agent_admin" | "member" | "other";
const USERS: Record<Who, string> = {
  admin: randomUUID(),
  agent_admin: randomUUID(),
  member: randomUUID(),
  other: randomUUID(),
};
const ROLES: Record<Who, WorkspaceRole> = {
  admin: "owner",
  agent_admin: "member",
  member: "member",
  other: "member",
};

const webMessage = (turns: DmMessage["turns"] = []): DmMessage => ({
  id: conversationInputIdSchema.parse(randomUUID()),
  source: "web",
  sent_at: new Date(0).toISOString(),
  body: "hello",
  body_state: null,
  slack: null,
  mirror: "not_target",
  not_started: null,
  turns,
});
const slackMessage = (): DmMessage => ({
  ...webMessage(),
  source: "slack",
  body: null,
  body_state: "not_loaded",
  mirror: null,
});
const endedTurn = (): DmMessage["turns"][number] => ({
  id: randomUUID() as DmMessage["turns"][number]["id"],
  attempt: 1,
  state: "ended",
  waiting: null,
  started_at: new Date(0).toISOString(),
  ended_at: new Date(1).toISOString(),
  decision: "reply",
  end_reason: "decided",
  answer: "hi",
});

type Dm = {
  id: ConversationId;
  agentId: string;
  person: string;
  topicId: ConversationTopicId;
  messages: DmMessage[];
  slackThread: SourcePlace | null;
};

const THREAD: SourcePlace = {
  teamId: "T0DM",
  channelId: "D0DM",
  ts: "1765083600.000100",
};

const SECOND_TOPIC = conversationTopicIdSchema.parse(randomUUID());
const SECOND_THREAD: SourcePlace = { ...THREAD, ts: "1765083700.000100" };

const ANSWER: DmTalkItem = {
  kind: "answer",
  id: randomUUID(),
  topic_id: SECOND_TOPIC,
  session_id: randomUUID(),
  turn_id: "1",
  sent_at: new Date(0).toISOString(),
  status: "completed",
  text: "what the thread found",
};
const RULES = companyRules({ name: "Customer", regex: /C-\d+/g });
const RUN: Extract<DmTalkItem, { kind: "routine" }> = {
  kind: "routine",
  id: randomUUID(),
  topic_id: SECOND_TOPIC,
  session_id: randomUUID(),
  sent_at: new Date(0).toISOString(),
  name: "C-1234 list",
};
const NO_TALKS: DmTalkReadStore = {
  talk: async () => {
    throw new Error("not expected");
  },
  threads: async () => {
    throw new Error("not expected");
  },
  message: async () => {
    throw new Error("not expected");
  },
  workOf: async () => {
    throw new Error("not expected");
  },
};

type SlackAsk = Parameters<ThreadPostTexts["texts"]>[0];

// Answers every post as read, with its ts for text, unless told otherwise.
function slackFake(
  answer: (ts: string) => ThreadPostText = (ts) => ({
    state: "read",
    text: `text of ${ts}`,
  }),
) {
  const asked: SlackAsk[] = [];
  const postTexts: ThreadPostTexts = {
    async texts(input) {
      asked.push(input);
      return new Map(input.posts.map((post) => [post.ts, answer(post.ts)]));
    },
  };
  return { asked, postTexts };
}

function world(
  messages: () => DmMessage[] = () => [webMessage([endedTurn()])],
  options: {
    slackThread?: SourcePlace | null;
    /** A run of a routine of the person's in the talk, and whether they named it. */
    run?: { item: typeof RUN; own: boolean };
    /** What the topic's row says of it; a DM's unless given. */
    dm?: boolean;
    answer?: (ts: string) => ThreadPostText;
    /** The agents there are, each with its one-to-one setting; none unless given. */
    agents?: Record<string, boolean>;
    /** The people in each agent's managing team; none unless given. */
    inside?: readonly string[];
  } = {},
) {
  const agentRows = options.agents ?? {};
  const dms: Dm[] = [];
  const dmOf = (agentId: string, person: string) => {
    const dm: Dm = {
      id: conversationIdSchema.parse(randomUUID()),
      agentId,
      person,
      topicId: conversationTopicIdSchema.parse(randomUUID()),
      messages: messages(),
      slackThread:
        options.slackThread === undefined ? THREAD : options.slackThread,
    };
    dms.push(dm);
    return dm;
  };
  const slack = slackFake(options.answer);
  const calls: string[] = [];
  const store: DirectMessageReadStore = {
    async dmConversation({ workspaceId, agentId, personUserId }) {
      calls.push("dmConversation");
      if (workspaceId !== WORKSPACE) return null;
      return (
        dms.find((d) => d.agentId === agentId && d.person === personUserId)
          ?.id ?? null
      );
    },
    async topics({ conversationId }) {
      calls.push(`topics:${conversationId}`);
      const dm = dms.find((d) => d.id === conversationId);
      return {
        items:
          dm === undefined
            ? []
            : [
                {
                  id: dm.topicId,
                  started_at: new Date(0).toISOString(),
                  last_activity_at: new Date(0).toISOString(),
                  first_message: null,
                  open: false,
                  last_turn: null,
                  slack_thread: null,
                  task_session_id: null,
                },
              ],
        nextCursor: null,
      };
    },
    async topic({ conversationId, topicId }) {
      calls.push(`topic:${conversationId}`);
      const dm = dms.find((d) => d.id === conversationId);
      if (dm === undefined || dm.topicId !== topicId) return null;
      return {
        agentId: dm.agentId,
        thread: dm.slackThread,
        dm: options.dm ?? true,
        topic: {
          id: dm.topicId,
          started_at: new Date(0).toISOString(),
          open: false,
          slack_thread: null,
          task_session_id: null,
        },
        messages: dm.messages,
        nextCursor: null,
      };
    },
    async messages({ conversationId }) {
      calls.push(`messages:${conversationId}`);
      const dm = dms.find((d) => d.id === conversationId);
      if (dm === undefined) throw new Error("no such conversation");
      return {
        places: new Map([
          [
            dm.topicId,
            {
              agentId: dm.agentId,
              thread: dm.slackThread,
              dm: options.dm ?? true,
            },
          ],
          // A second topic, with a thread of its own, between the first's.
          [
            SECOND_TOPIC,
            { agentId: dm.agentId, thread: SECOND_THREAD, dm: true },
          ],
        ]),
        messages: dm.messages.map((message, index) => ({
          ...message,
          topic_id: index % 2 === 0 ? dm.topicId : SECOND_TOPIC,
          session_ids: [],
        })),
        nextCursor: null,
        hiddenTopics: [],
        open: true,
      };
    },
    async rollout() {
      calls.push("rollout");
      return "on";
    },
  };
  const talks: DmTalkReadStore = {
    ...NO_TALKS,
    // The same messages, with a thread's answer after the first.
    async talk(input) {
      const { places, messages: said } = await store.messages(input);
      const items = said.map(
        ({ session_ids: _, ...message }): DmTalkItem => ({
          ...message,
          kind: "message",
          threads: [],
        }),
      );
      items.splice(1, 0, ANSWER);
      if (options.run !== undefined) items.push(options.run.item);
      return {
        items,
        places,
        namesOwn: new Set(options.run?.own ? [options.run.item.id] : []),
        nextCursor: null,
        topic_id: null,
        in_slack: null,
        hidden_topics: [],
        open: true,
      };
    },
    async threads({ conversationId }) {
      calls.push(`threads:${conversationId}`);
      return { items: [], nextCursor: null };
    },
  };
  const conversations: ConversationAccess = {
    async placeOf(_workspaceId, id) {
      const dm = dms.find((d) => d.id === id);
      return dm === undefined
        ? null
        : { agentId: dm.agentId, kind: "dm", personUserId: dm.person };
    },
    async privatePlaces() {
      return [];
    },
    async publicPlaces() {
      return [];
    },
    async slackLinked() {
      return false;
    },
    async isMember() {
      return false;
    },
    async archived() {
      return false;
    },
    async listening() {
      return "free";
    },
  };
  const recorded: DecisionEntry[] = [];
  const authorization = createAuthorizationPolicy({
    identity: {
      // A key is its maker's, or with no person behind it the agent's.
      reread: async (s) => ({
        status: "ok",
        principal: s.principal,
        ...(s.principal.kind !== "api_key"
          ? {}
          : s.actor_user_id === undefined
            ? { keyAgentId: AGENT }
            : { keyCreator: { userId: s.actor_user_id, role: "member" } }),
      }),
    },
    agents: {
      async agentOf(workspaceId, resource) {
        return workspaceId === WORKSPACE &&
          resource.kind === "agent" &&
          resource.id in agentRows
          ? resource.id
          : null;
      },
      relationTo: async (_workspaceId, _agentId, userId) =>
        userId === USERS.agent_admin
          ? "manager"
          : (options.inside?.includes(userId) ?? false)
            ? "team_member"
            : null,
      async usageOf(_workspaceId, agentId, who) {
        const allowed = agentId !== PRIVATE_AGENT || who.role === "owner";
        return allowed
          ? { allowed, basis: "public", teamId: null }
          : { allowed: false };
      },
    },
    conversations,
    decisions: {
      record: async (entry: DecisionEntry) => {
        recorded.push(entry);
      },
    },
  });
  const service = createDirectMessageReadService({
    authorization,
    store,
    talks,
    postTexts: slack.postTexts,
    agents: {
      get: async (workspaceId: string, agentId: string) => {
        const dmEnabled = agentRows[agentId];
        return workspaceId !== WORKSPACE || dmEnabled === undefined
          ? null
          : ({ agent: { dm_enabled: dmEnabled } } as AgentRecord);
      },
    },
    catalog: { connections: {} },
    runtimeKinds: [],
    checked: (_owner, run) => checkedWith({ rules: RULES }, run),
    channelNames: async (reader, agentId, ids) =>
      new Set(
        reader.actor?.userId === USERS.member && agentId === AGENT
          ? ids.filter((id) => id === "C0OPEN")
          : [],
      ),
  });
  return { dmOf, calls, recorded, service, slackAsked: slack.asked };
}

const caller = (who: Who) =>
  callerFor(
    userPrincipal(USERS[who], WORKSPACE, ROLES[who]),
    { kind: "web" },
    "r",
  );
const query = { limit: 50 };

async function refusal(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(SessionServiceError);
  return (error as SessionServiceError).code;
}

describe("who reads a DM through the person's own DM routes", () => {
  test("the person reads their own topics and topic", async () => {
    const { dmOf, service, recorded } = world();
    const mine = dmOf(AGENT, USERS.member);
    const list = await service.listTopics(caller("member"), AGENT, query);
    expect(list.items.map((item) => item.id)).toEqual([mine.topicId]);
    const read = await service.readTopic(
      caller("member"),
      AGENT,
      mine.topicId,
      query,
    );
    expect(read.topic.id).toBe(mine.topicId);
    expect(read.messages).toHaveLength(1);
    expect(
      recorded.map((entry) => [entry.request.action, entry.decision.outcome]),
    ).toEqual([
      ["conversation.view", "allow"],
      ["conversation.view", "allow"],
    ]);
  });

  test("everyone else, the workspace's and the agent's managers too, finds another person's topic not found and lists only their own", async () => {
    const { dmOf, service, calls } = world();
    const members = dmOf(AGENT, USERS.member);
    const ownOfAdmin = dmOf(AGENT, USERS.admin);
    for (const who of ["admin", "agent_admin", "other"] as const) {
      expect(
        await refusal(
          service.readTopic(caller(who), AGENT, members.topicId, query),
        ),
      ).toBe("NOT_FOUND");
      const list = await service.listTopics(caller(who), AGENT, query);
      expect(list.items.map((item) => item.id)).toEqual(
        who === "admin" ? [ownOfAdmin.topicId] : [],
      );
    }
    expect(calls).not.toContain(`topics:${members.id}`);
    expect(calls).not.toContain(`topic:${members.id}`);
  });

  test("reads the caller's own messages across topics, and another person's for no one, owners included", async () => {
    const { dmOf, service, calls } = world();
    const members = dmOf(AGENT, USERS.member);
    const ownOfAdmin = dmOf(AGENT, USERS.admin);
    for (const [who, own] of [
      ["member", members],
      ["admin", ownOfAdmin],
      ["agent_admin", null],
      ["other", null],
    ] as const) {
      calls.length = 0;
      const page = await service.listMessages(caller(who), AGENT, query);
      expect([page.messages.map((m) => m.id), page.open]).toEqual(
        own === null ? [[], false] : [own.messages.map((m) => m.id), true],
      );
      expect(calls.filter((call) => call.startsWith("messages:"))).toEqual(
        own === null ? [] : [`messages:${own.id}`],
      );
    }
    for (const [who, own] of [
      ["member", members],
      ["admin", ownOfAdmin],
      ["agent_admin", null],
      ["other", null],
    ] as const) {
      calls.length = 0;
      const talk = await service.readTalk(caller(who), AGENT, query);
      await service.listThreads(caller(who), AGENT, query);
      expect(talk.items.map((item) => item.id)).toEqual(
        own === null ? [] : [...own.messages.map((m) => m.id), ANSWER.id],
      );
      expect(calls.filter((call) => /^(messages|threads):/.test(call))).toEqual(
        own === null ? [] : [`messages:${own.id}`, `threads:${own.id}`],
      );
    }
    // No DM answers as an agent that is not there: a cursor changes nothing.
    expect(
      await service.listMessages(caller("other"), AGENT, {
        ...query,
        cursor: "anything",
      }),
    ).toEqual(await service.listMessages(caller("other"), randomUUID(), query));
  });

  test("[보안] the channels an answer was made from are named as the person may see them now, in a topic and across them", async () => {
    const { dmOf, service } = world(() => [
      webMessage([
        {
          ...endedTurn(),
          channels_read: {
            history: [
              { id: "C0OPEN", name: "open", days: 7 },
              { id: "C0CLOSED", name: "kept-name", days: 2 },
            ],
            search: [
              { id: "C0CLOSED", name: "kept-name" },
              { id: "C0NEVER", name: null },
            ],
            found_at: new Date(0).toISOString(),
          },
        },
        endedTurn(),
      ]),
    ]);
    const { topicId } = dmOf(AGENT, USERS.member);
    const topic = await service.readTopic(
      caller("member"),
      AGENT,
      topicId,
      query,
    );
    const all = await service.listMessages(caller("member"), AGENT, query);
    const [said] = (await service.readTalk(caller("member"), AGENT, query))
      .items;
    if (said?.kind !== "message") throw new Error("no message");
    for (const message of [topic.messages[0], all.messages[0], said]) {
      expect(message?.turns.map((turn) => turn.channels_read)).toEqual([
        {
          history: [
            { id: "C0OPEN", name: "open", days: 7 },
            { id: "C0CLOSED", name: null, is_private: true, days: 2 },
          ],
          search: [
            { id: "C0CLOSED", name: null, is_private: true },
            { id: "C0NEVER", name: null },
          ],
          found_at: new Date(0).toISOString(),
        },
        undefined,
      ]);
    }
  });

  test("a topic of the person's DM with another agent is not found on this one", async () => {
    const { dmOf, service } = world();
    const elsewhere = dmOf(PRIVATE_AGENT, USERS.member);
    dmOf(AGENT, USERS.member);
    expect(
      await refusal(
        service.readTopic(caller("member"), AGENT, elsewhere.topicId, query),
      ),
    ).toBe("NOT_FOUND");
  });

  test("a person who may no longer use the agent still reads their own DM", async () => {
    const { dmOf, service } = world();
    const kept = dmOf(PRIVATE_AGENT, USERS.member);
    const read = await service.readTopic(
      caller("member"),
      PRIVATE_AGENT,
      kept.topicId,
      query,
    );
    expect(read.topic.id).toBe(kept.topicId);
  });

  test("with no DM yet the list is empty and a topic not found, nothing read", async () => {
    const { service, calls } = world();
    const list = await service.listTopics(caller("member"), AGENT, query);
    // The agent is not found here: nothing may be sent.
    expect(list).toEqual({
      items: [],
      next_cursor: null,
      dm_enabled: false,
      rollout_on: false,
    });
    expect(
      await refusal(
        service.readTopic(
          caller("member"),
          AGENT,
          conversationTopicIdSchema.parse(randomUUID()),
          query,
        ),
      ),
    ).toBe("NOT_FOUND");
    expect(calls).toEqual(["dmConversation", "dmConversation"]);
  });

  test("what a refused call would have cost and what was left go to the workspace's and the agent's managers alone; anyone reads that too little was left", async () => {
    const short = () => [
      webMessage([
        {
          ...endedTurn(),
          decision: null,
          end_reason: "budget",
          answer: null,
          budget_short: true,
          refusal_reserve_cost_usd: "2.867200",
          budget_left_usd: "0.994000",
        },
      ]),
    ];
    for (const [who, sees] of [
      ["admin", true],
      ["agent_admin", true],
      ["member", false],
    ] as const) {
      const { dmOf, service } = world(short, { agents: { [AGENT]: true } });
      const mine = dmOf(AGENT, USERS[who]);
      const read = await service.readTopic(
        caller(who),
        AGENT,
        mine.topicId,
        query,
      );
      expect(read.messages[0]?.turns[0]).toMatchObject({
        end_reason: "budget",
        budget_short: true,
        refusal_reserve_cost_usd: sees ? "2.867200" : null,
        budget_left_usd: sees ? "0.994000" : null,
      });
    }
  });

  test("refuses every API key, a person's or the agent's, reading nothing", async () => {
    const { dmOf, service, calls, recorded } = world();
    const mine = dmOf(AGENT, USERS.member);
    const key: Principal = {
      kind: "api_key",
      id: randomUUID(),
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: ["sessions:read", "sessions:write"],
    };
    for (const storedKey of [
      { creatorId: USERS.member },
      { creatorId: null, agentId: AGENT },
    ]) {
      const keyCaller = callerFor(key, { kind: "api" }, "r", storedKey);
      expect(await refusal(service.listTopics(keyCaller, AGENT, query))).toBe(
        "FORBIDDEN",
      );
      expect(
        await refusal(service.readTopic(keyCaller, AGENT, mine.topicId, query)),
      ).toBe("FORBIDDEN");
      for (const read of ["listMessages", "readTalk", "listThreads"] as const) {
        expect(await refusal(service[read](keyCaller, AGENT, query))).toBe(
          "FORBIDDEN",
        );
      }
    }
    expect(calls).toEqual([]);
    expect(
      recorded.map((entry) => [
        entry.decision.outcome,
        entry.decision.reason_code,
      ]),
    ).toEqual(Array.from({ length: 10 }, () => ["deny", "role"]));
  });
});

const NO_MESSAGES = {
  places: new Map(),
  messages: [],
  nextCursor: null,
  hiddenTopics: [],
  open: false,
};

describe("a DM read on a decision", () => {
  const reads = (
    store: DirectMessageReadStore,
    postTexts = slackFake().postTexts,
  ) =>
    createDirectMessageReads({
      store,
      talks: NO_TALKS,
      postTexts,
      agents: { get: async () => null },
      catalog: { connections: {} },
      runtimeKinds: [],
    });

  test("reads nothing without an allowing decision on the conversation", async () => {
    const { dmOf } = world();
    const dm = dmOf(AGENT, USERS.member);
    const touched: string[] = [];
    const store: DirectMessageReadStore = {
      dmConversation: async () => null,
      topics: async () => {
        touched.push("topics");
        return { items: [], nextCursor: null };
      },
      topic: async () => {
        touched.push("topic");
        return null;
      },
      messages: async () => {
        touched.push("messages");
        return NO_MESSAGES;
      },
      rollout: async () => "on",
    };
    const refused: (ConversationReadGrant | null)[] = [
      null,
      {
        action: "conversation.view",
        conversationId: dm.id,
        decision: { outcome: "deny", reason_code: "not_found" },
      },
      {
        action: "conversation.post" as ConversationReadGrant["action"],
        conversationId: dm.id,
        decision: { outcome: "allow", reason_code: "ok" },
      },
    ];
    for (const grant of refused) {
      expect(
        await refusal(reads(store).topics(grant, WORKSPACE, AGENT, query)),
      ).toBe("FORBIDDEN");
      expect(
        await refusal(reads(store).topic(grant, WORKSPACE, dm.topicId, query)),
      ).toBe("FORBIDDEN");
      expect(
        await refusal(reads(store).messages(grant, WORKSPACE, AGENT, query)),
      ).toBe("FORBIDDEN");
    }
    expect(touched).toEqual([]);
  });

  test("an audit read's decision reads the conversation it was on, and that one alone", async () => {
    const named: string[] = [];
    const store: DirectMessageReadStore = {
      dmConversation: async () => null,
      topics: async ({ conversationId }) => {
        named.push(conversationId);
        return { items: [], nextCursor: null };
      },
      topic: async ({ conversationId }) => {
        named.push(conversationId);
        return null;
      },
      messages: async ({ conversationId }) => {
        named.push(conversationId);
        return NO_MESSAGES;
      },
      rollout: async () => "on",
    };
    const conversationId = conversationIdSchema.parse(randomUUID());
    const grant: ConversationReadGrant = {
      action: "session.audit_read",
      conversationId,
      decision: { outcome: "allow", reason_code: "ok" },
    };
    await reads(store).topics(grant, WORKSPACE, AGENT, query);
    expect(
      await reads(store).topic(
        grant,
        WORKSPACE,
        conversationTopicIdSchema.parse(randomUUID()),
        query,
      ),
    ).toBeNull();
    await reads(store).messages(grant, WORKSPACE, AGENT, query);
    expect(named).toEqual([conversationId, conversationId, conversationId]);
  });
});

describe("a web message no turn answered", () => {
  type AgentState = {
    gone?: true;
    status?: "active" | "paused" | "archived";
    dmEnabled?: boolean;
    rollout?: ConversationRollout | null;
    release?: null | { connection: string; model?: unknown; runtime?: unknown };
  };

  async function readWith(state: AgentState, messages: DmMessage[]) {
    const conversationId = conversationIdSchema.parse(randomUUID());
    const topicId = conversationTopicIdSchema.parse(randomUUID());
    const asked: string[] = [];
    const release =
      state.release === undefined
        ? { connection: CONNECTION, model: "claude-sonnet-4-5" }
        : state.release;
    const reads = createDirectMessageReads({
      talks: NO_TALKS,
      postTexts: slackFake().postTexts,
      store: {
        dmConversation: async () => conversationId,
        topics: async () => ({ items: [], nextCursor: null }),
        topic: async () => ({
          agentId: AGENT,
          thread: null,
          dm: true,
          topic: {
            id: topicId,
            started_at: new Date(0).toISOString(),
            open: false,
            slack_thread: null,
            task_session_id: null,
          },
          messages,
          nextCursor: null,
        }),
        messages: async () => NO_MESSAGES,
        rollout: async () => {
          asked.push("rollout");
          return state.rollout === undefined ? "on" : state.rollout;
        },
      },
      agents: {
        get: async () => {
          asked.push("agent");
          if (state.gone) return null;
          return {
            agent: {
              status: state.status ?? "active",
              dm_enabled: state.dmEnabled ?? true,
            },
            active_settings:
              release === null
                ? null
                : {
                    connection_id: release.connection,
                    runtime_config_snapshot: {
                      model: release.model,
                      ...(release.runtime === undefined
                        ? {}
                        : { runtime: release.runtime }),
                    },
                  },
          } as unknown as AgentRecord;
        },
      },
      catalog: {
        connections: {
          [CONNECTION]: {} as never,
        },
      },
      runtimeKinds: ["claude"],
    });
    const read = await reads.topic(
      {
        action: "conversation.view",
        conversationId,
        decision: { outcome: "allow", reason_code: "ok" },
      },
      WORKSPACE,
      topicId,
      query,
    );
    return {
      messages: read?.messages ?? [],
      asked,
      dmEnabled: read?.dm_enabled,
      rolloutOn: read?.rollout_on,
    };
  }

  test("says why from the agent as it is now, in the order a turn's start refuses", async () => {
    const cases: [AgentState, DmNotStartedReason][] = [
      [{ gone: true }, "agent_deleted"],
      [{ status: "archived", rollout: "off", release: null }, "agent_archived"],
      [{ status: "paused", rollout: "off", release: null }, "agent_paused"],
      [{ status: "paused", dmEnabled: false }, "agent_paused"],
      [{ dmEnabled: false, rollout: "shadow", release: null }, "dm_off"],
      [{ dmEnabled: false }, "dm_off"],
      [{ rollout: "shadow", release: null }, "rollout_not_on"],
      [{ rollout: "off" }, "rollout_not_on"],
      [{ rollout: null }, "agent_deleted"],
      [{ release: null }, "no_active_settings"],
      [{ release: { connection: "gone" } }, "connection_unavailable"],
      [
        { release: { connection: CONNECTION, model: 7 } },
        "connection_unavailable",
      ],
      [
        {
          release: {
            connection: CONNECTION,
            model: "m",
            runtime: { kind: "not-installed" },
          },
        },
        "connection_unavailable",
      ],
      [{}, "can_start"],
    ];
    for (const [state, reason] of cases) {
      const { messages } = await readWith(state, [webMessage()]);
      expect([JSON.stringify(state), messages[0]?.not_started]).toEqual([
        JSON.stringify(state),
        { reason },
      ]);
    }
  });

  test("a text past a turn's input is too long, after every cause of the agent's own", async () => {
    const long = {
      ...webMessage(),
      body: "x".repeat(CONVERSATION_TURN_TEXT_MAX + 1),
    };
    const atMost = {
      ...webMessage(),
      body: "x".repeat(CONVERSATION_TURN_TEXT_MAX),
    };
    const gone = {
      ...webMessage(),
      body: null,
      body_state: "unavailable" as const,
    };
    const ready = await readWith({}, [long, atMost, gone]);
    expect(ready.messages.map((m) => m.not_started?.reason)).toEqual([
      "too_long",
      "can_start",
      "can_start",
    ]);
    const cases: [AgentState, DmNotStartedReason][] = [
      [{ gone: true }, "agent_deleted"],
      [{ status: "paused" }, "agent_paused"],
      [{ dmEnabled: false }, "dm_off"],
      [{ rollout: "shadow" }, "rollout_not_on"],
      [{ release: null }, "no_active_settings"],
      [{ release: { connection: "gone" } }, "connection_unavailable"],
    ];
    for (const [state, reason] of cases) {
      const { messages } = await readWith(state, [long]);
      expect([JSON.stringify(state), messages[0]?.not_started]).toEqual([
        JSON.stringify(state),
        { reason },
      ]);
    }
  });

  test("is the only message marked: an answered web message and a Slack one stay unmarked", async () => {
    const { messages } = await readWith({ status: "paused" }, [
      webMessage([endedTurn()]),
      slackMessage(),
      webMessage(),
    ]);
    expect(messages.map((m) => m.not_started)).toEqual([
      null,
      null,
      { reason: "agent_paused" },
    ]);
  });

  test("reads the agent and its rollout once when every message has its turn, and says no not_started", async () => {
    const { messages, asked } = await readWith({}, [
      webMessage([endedTurn()]),
      slackMessage(),
    ]);
    expect(messages.every((m) => m.not_started === null)).toBe(true);
    expect(asked).toEqual(["agent", "rollout"]);
  });

  test("a topic's read carries rollout_on: true only for a rollout on, answered messages or not; false for off, shadow and an agent gone", async () => {
    const answered = [webMessage([endedTurn()])];
    const cases: [AgentState, DmMessage[], boolean][] = [
      [{}, answered, true],
      [{}, [webMessage()], true],
      [{ rollout: "shadow" }, answered, false],
      [{ rollout: "off" }, [webMessage()], false],
      [{ rollout: null }, answered, false],
      [{ gone: true }, answered, false],
    ];
    for (const [state, messages, expected] of cases) {
      const { rolloutOn } = await readWith(state, messages);
      expect([JSON.stringify(state), rolloutOn]).toEqual([
        JSON.stringify(state),
        expected,
      ]);
    }
  });

  test("a topic's read carries the agent's one-to-one setting, answered messages or not; an agent gone reads false", async () => {
    const answered = [webMessage([endedTurn()])];
    const cases: [AgentState, DmMessage[], boolean][] = [
      [{}, answered, true],
      [{ dmEnabled: false }, answered, false],
      [{ dmEnabled: false }, [webMessage()], false],
      [{ gone: true }, answered, false],
    ];
    for (const [state, messages, expected] of cases) {
      const { dmEnabled } = await readWith(state, messages);
      expect([JSON.stringify(state), dmEnabled]).toEqual([
        JSON.stringify(state),
        expected,
      ]);
    }
  });
});

describe("whether a new DM message may be sent", () => {
  test("the topic list carries the agent's one-to-one setting, with a DM or none yet", async () => {
    for (const dmEnabled of [true, false]) {
      const conversationId = conversationIdSchema.parse(randomUUID());
      const agentsAsked: string[] = [];
      const agents = {
        get: async (_workspaceId: string, agentId: string) => {
          agentsAsked.push(agentId);
          return { agent: { dm_enabled: dmEnabled } } as AgentRecord;
        },
      };
      const store: DirectMessageReadStore = {
        dmConversation: async () => conversationId,
        topics: async () => ({ items: [], nextCursor: null }),
        topic: async () => null,
        messages: async () => NO_MESSAGES,
        rollout: async () => "on",
      };
      const reads = createDirectMessageReads({
        store,
        talks: NO_TALKS,
        postTexts: slackFake().postTexts,
        agents,
        catalog: { connections: {} },
        runtimeKinds: [],
      });
      expect(
        await reads.topics(
          {
            action: "conversation.view",
            conversationId,
            decision: { outcome: "allow", reason_code: "ok" },
          },
          WORKSPACE,
          AGENT,
          query,
        ),
      ).toEqual({
        items: [],
        next_cursor: null,
        dm_enabled: dmEnabled,
        rollout_on: true,
      });
      expect(agentsAsked).toEqual([AGENT]);
      // No DM yet: one of the agent's managing team may see it.
      const { service } = world(undefined, {
        agents: { [AGENT]: dmEnabled },
        inside: [USERS.member],
      });
      expect(await service.listTopics(caller("member"), AGENT, query)).toEqual({
        items: [],
        next_cursor: null,
        dm_enabled: dmEnabled,
        rollout_on: true,
      });
    }
  });

  test("to one outside its managing team, an agent with one-to-one conversations on lists as one that does not exist, byte for byte", async () => {
    const missing = randomUUID();
    const { service } = world(undefined, { agents: { [AGENT]: true } });
    const hidden = await service.listTopics(caller("member"), AGENT, query);
    const none = await service.listTopics(caller("member"), missing, query);
    expect(JSON.stringify(hidden)).toBe(JSON.stringify(none));
    expect(hidden).toEqual({
      items: [],
      next_cursor: null,
      dm_enabled: false,
      rollout_on: false,
    });
    // A workspace owner sees every agent.
    expect(
      (await service.listTopics(caller("admin"), AGENT, query)).dm_enabled,
    ).toBe(true);
  });
});

describe("a Slack message's text in a topic's read", () => {
  const slackPost = (ts: string, second: number): DmMessage => ({
    ...slackMessage(),
    sent_at: new Date(second * 1000).toISOString(),
    slack: { ts, url: `https://slack.com/archives/D0DM/p${ts}` },
    turns: [endedTurn()],
  });
  const topicOf = () => [
    slackPost("1765083600.000100", 1),
    webMessage([endedTurn()]),
    slackPost("1765083602.000300", 2),
  ];

  test("the person's own read fills each Slack message from Slack, the web message and the answers as they were", async () => {
    const { dmOf, service, slackAsked } = world(topicOf);
    const mine = dmOf(AGENT, USERS.member);
    const read = await service.readTopic(
      caller("member"),
      AGENT,
      mine.topicId,
      query,
    );
    expect(read.messages.map((m) => [m.source, m.body, m.body_state])).toEqual([
      ["slack", "text of 1765083600.000100", null],
      ["web", "hello", null],
      ["slack", "text of 1765083602.000300", null],
    ]);
    expect(read.messages.map((m) => m.turns[0]?.answer)).toEqual([
      "hi",
      "hi",
      "hi",
    ]);
    expect(slackAsked).toEqual([
      {
        workspaceId: WORKSPACE,
        agentId: AGENT,
        thread: {
          teamId: "T0DM",
          channelId: "D0DM",
          ts: "1765083600.000100",
        },
        dm: true,
        posts: [
          { ts: "1765083600.000100", sentAt: "1970-01-01T00:00:01.000Z" },
          { ts: "1765083602.000300", sentAt: "1970-01-01T00:00:02.000Z" },
        ],
      },
    ]);
  });

  test("a read across topics asks each topic's own thread for its messages alone, and keeps their order", async () => {
    const { dmOf, service, slackAsked } = world(() => [
      ...topicOf(),
      slackPost("1765083700.000100", 3),
    ]);
    dmOf(AGENT, USERS.member);
    const read = await service.listMessages(caller("member"), AGENT, query);
    expect(
      read.messages.map((m) => [m.topic_id === SECOND_TOPIC, m.body]),
    ).toEqual([
      [false, "text of 1765083600.000100"],
      [true, "hello"],
      [false, "text of 1765083602.000300"],
      [true, "text of 1765083700.000100"],
    ]);
    expect(
      slackAsked.map((ask) => [ask.thread.ts, ask.posts.map((p) => p.ts)]),
    ).toEqual([
      [THREAD.ts, ["1765083600.000100", "1765083602.000300"]],
      [SECOND_THREAD.ts, ["1765083700.000100"]],
    ]);
    // As one talk, each stays in its place among the threads' answers.
    const talk = await service.readTalk(caller("member"), AGENT, query);
    expect(
      talk.items.map((item) =>
        item.kind === "message" ? item.body : item.kind,
      ),
    ).toEqual([
      "text of 1765083600.000100",
      "answer",
      "hello",
      "text of 1765083602.000300",
      "text of 1765083700.000100",
    ]);
  });

  test("a topic its row does not hold to be a DM's is read from Slack as no DM", async () => {
    const { dmOf, service, slackAsked } = world(topicOf, { dm: false });
    const mine = dmOf(AGENT, USERS.member);
    await service.readTopic(caller("member"), AGENT, mine.topicId, query);
    expect(slackAsked.map((asked) => asked.dm)).toEqual([false]);
  });

  test("a post Slack is slow on, could not give, or no longer has says so with no body", async () => {
    const states: Record<string, ThreadPostText> = {
      "1765083600.000100": { state: "loading" },
      "1765083601.000100": { state: "unavailable" },
      "1765083602.000100": { state: "deleted" },
    };
    const { dmOf, service } = world(
      () => [
        slackPost("1765083600.000100", 1),
        slackPost("1765083601.000100", 2),
        slackPost("1765083602.000100", 3),
      ],
      { answer: (ts) => states[ts] ?? { state: "read", text: "?" } },
    );
    const mine = dmOf(AGENT, USERS.member);
    const read = await service.readTopic(
      caller("member"),
      AGENT,
      mine.topicId,
      query,
    );
    expect(read.messages.map((m) => [m.body, m.body_state])).toEqual([
      [null, "loading"],
      [null, "unavailable"],
      [null, "deleted"],
    ]);
  });

  test("a topic with no Slack thread, or a Slack message with no place, is unavailable and Slack is not asked", async () => {
    const { dmOf, service, slackAsked } = world(topicOf, {
      slackThread: null,
    });
    const mine = dmOf(AGENT, USERS.member);
    const read = await service.readTopic(
      caller("member"),
      AGENT,
      mine.topicId,
      query,
    );
    expect(read.messages.map((m) => m.body_state)).toEqual([
      "unavailable",
      null,
      "unavailable",
    ]);
    expect(slackAsked).toEqual([]);

    const placeless = world(() => [slackMessage()]);
    const own = placeless.dmOf(AGENT, USERS.member);
    const alone = await placeless.service.readTopic(
      caller("member"),
      AGENT,
      own.topicId,
      query,
    );
    expect(alone.messages.map((m) => m.body_state)).toEqual(["unavailable"]);
    expect(placeless.slackAsked).toEqual([]);
  });

  test("the topic list never asks Slack: a Slack first message stays not loaded", async () => {
    const { dmOf, service, slackAsked } = world(topicOf);
    dmOf(AGENT, USERS.member);
    await service.listTopics(caller("member"), AGENT, query);
    expect(slackAsked).toEqual([]);
  });

  test("another person's topic, a topic with no DM behind it, and any API key ask Slack for nothing", async () => {
    const { dmOf, service, slackAsked } = world(topicOf);
    const members = dmOf(AGENT, USERS.member);
    for (const who of ["admin", "agent_admin", "other"] as const) {
      expect(
        await refusal(
          service.readTopic(caller(who), AGENT, members.topicId, query),
        ),
      ).toBe("NOT_FOUND");
    }
    const key: Principal = {
      kind: "api_key",
      id: randomUUID(),
      owner_id: WORKSPACE,
      workspace_id: WORKSPACE,
      scopes: ["sessions:read"],
    };
    const keyCaller = callerFor(key, { kind: "api" }, "r", {
      creatorId: USERS.member,
    });
    expect(
      await refusal(
        service.readTopic(keyCaller, AGENT, members.topicId, query),
      ),
    ).toBe("FORBIDDEN");
    expect(slackAsked).toEqual([]);
  });

  test("[보안] a routine's run is named as its person wrote it to them alone, and otherwise with what the rules find hidden", async () => {
    const hidden = "[Hidden value: Customer] list";
    for (const [own, name] of [
      [true, "C-1234 list"],
      [false, hidden],
    ] as const) {
      const { dmOf, service } = world(undefined, { run: { item: RUN, own } });
      dmOf(AGENT, USERS.member);
      const talk = await service.readTalk(caller("member"), AGENT, query);
      expect(talk.items.at(-1)).toEqual({ ...RUN, name });
    }
    const conversationId = conversationIdSchema.parse(randomUUID());
    const reads = createDirectMessageReads({
      checked: (_owner, run) => checkedWith({ rules: RULES }, run),
      talks: {
        ...NO_TALKS,
        talk: async () => ({
          items: [RUN],
          places: new Map(),
          namesOwn: new Set([RUN.id]),
          nextCursor: null,
          topic_id: null,
          in_slack: null,
          hidden_topics: [],
          open: true,
        }),
      },
      postTexts: slackFake().postTexts,
      store: {} as DirectMessageReadStore,
      agents: { get: async () => null },
      catalog: { connections: {} },
      runtimeKinds: [],
    });
    const audit: ConversationReadGrant = {
      action: "session.audit_read",
      conversationId,
      decision: { outcome: "allow", reason_code: "ok" },
    };
    const read = await reads.talk(audit, WORKSPACE, AGENT, query);
    expect(read.items).toEqual([{ ...RUN, name: hidden }]);
  });

  test("an audit read's decision leaves Slack messages not loaded and asks Slack for nothing", async () => {
    const slack = slackFake();
    const conversationId = conversationIdSchema.parse(randomUUID());
    const topicId = conversationTopicIdSchema.parse(randomUUID());
    const reads = createDirectMessageReads({
      talks: NO_TALKS,
      postTexts: slack.postTexts,
      store: {
        dmConversation: async () => conversationId,
        topics: async () => ({ items: [], nextCursor: null }),
        topic: async () => ({
          agentId: AGENT,
          thread: THREAD,
          dm: true,
          topic: {
            id: topicId,
            started_at: new Date(0).toISOString(),
            open: false,
            slack_thread: null,
            task_session_id: null,
          },
          messages: topicOf(),
          nextCursor: null,
        }),
        messages: async () => ({
          places: new Map([
            [topicId, { agentId: AGENT, thread: THREAD, dm: true }],
          ]),
          messages: topicOf().map((message) => ({
            ...message,
            topic_id: topicId,
            session_ids: [],
          })),
          nextCursor: null,
          hiddenTopics: [],
          open: false,
        }),
        rollout: async () => "on",
      },
      agents: { get: async () => null },
      catalog: { connections: {} },
      runtimeKinds: [],
    });
    const audit: ConversationReadGrant = {
      action: "session.audit_read",
      conversationId,
      decision: { outcome: "allow", reason_code: "ok" },
    };
    for (const read of [
      await reads.topic(audit, WORKSPACE, topicId, query),
      await reads.messages(audit, WORKSPACE, AGENT, query),
    ]) {
      expect(read?.messages.map((m) => m.body_state)).toEqual([
        "not_loaded",
        null,
        "not_loaded",
      ]);
    }
    expect(slack.asked).toEqual([]);
  });
});
