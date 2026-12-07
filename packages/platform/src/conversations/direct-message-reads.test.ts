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
  type Principal,
  type WorkspaceRole,
} from "@werft-ai/contracts";
import { userPrincipal } from "@werft-ai/testkit/callers";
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

const WORKSPACE = randomUUID();
const AGENT = randomUUID();
// Usable by the workspace's admins alone.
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
  admin: "admin",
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
};

function world(
  messages: () => DmMessage[] = () => [webMessage([endedTurn()])],
) {
  const dms: Dm[] = [];
  const dmOf = (agentId: string, person: string) => {
    const dm: Dm = {
      id: conversationIdSchema.parse(randomUUID()),
      agentId,
      person,
      topicId: conversationTopicIdSchema.parse(randomUUID()),
      messages: messages(),
    };
    dms.push(dm);
    return dm;
  };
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
        topic: {
          id: dm.topicId,
          started_at: new Date(0).toISOString(),
          open: false,
          slack_thread: null,
        },
        messages: dm.messages,
        nextCursor: null,
      };
    },
    async rollout() {
      calls.push("rollout");
      return "on";
    },
  };
  const conversations: ConversationAccess = {
    async placeOf(_workspaceId, id) {
      const dm = dms.find((d) => d.id === id);
      return dm === undefined
        ? null
        : { agentId: dm.agentId, kind: "dm", personUserId: dm.person };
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
      async agentOf() {
        return null;
      },
      async isAdmin(_workspaceId, _agentId, userId) {
        return userId === USERS.agent_admin;
      },
      async isInside() {
        return false;
      },
      async usageOf(_workspaceId, agentId, who) {
        const allowed = agentId !== PRIVATE_AGENT || who.role === "admin";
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
    agents: { get: async () => null },
    catalog: { connections: {} },
    runtimeKinds: [],
  });
  return { dmOf, calls, recorded, service };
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

  test("everyone else, the workspace's and the agent's admins too, finds another person's topic not found and lists only their own", async () => {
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
    expect(list).toEqual({ items: [], next_cursor: null });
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
    }
    expect(calls).toEqual([]);
    expect(
      recorded.map((entry) => [
        entry.decision.outcome,
        entry.decision.reason_code,
      ]),
    ).toEqual(Array.from({ length: 4 }, () => ["deny", "role"]));
  });
});

describe("a DM read on a decision", () => {
  const reads = (store: DirectMessageReadStore) =>
    createDirectMessageReads({
      store,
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
      expect(await refusal(reads(store).topics(grant, WORKSPACE, query))).toBe(
        "FORBIDDEN",
      );
      expect(
        await refusal(reads(store).topic(grant, WORKSPACE, dm.topicId, query)),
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
      rollout: async () => "on",
    };
    const conversationId = conversationIdSchema.parse(randomUUID());
    const grant: ConversationReadGrant = {
      action: "session.audit_read",
      conversationId,
      decision: { outcome: "allow", reason_code: "ok" },
    };
    await reads(store).topics(grant, WORKSPACE, query);
    expect(
      await reads(store).topic(
        grant,
        WORKSPACE,
        conversationTopicIdSchema.parse(randomUUID()),
        query,
      ),
    ).toBeNull();
    expect(named).toEqual([conversationId, conversationId]);
  });
});

describe("a web message no turn answered", () => {
  type AgentState = {
    gone?: true;
    status?: "active" | "paused" | "archived";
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
      store: {
        dmConversation: async () => conversationId,
        topics: async () => ({ items: [], nextCursor: null }),
        topic: async () => ({
          agentId: AGENT,
          topic: {
            id: topicId,
            started_at: new Date(0).toISOString(),
            open: false,
            slack_thread: null,
          },
          messages,
          nextCursor: null,
        }),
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
            agent: { status: state.status ?? "active" },
            active_release:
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
    return { messages: read?.messages ?? [], asked };
  }

  test("says why from the agent as it is now, in the order a turn's start refuses", async () => {
    const cases: [AgentState, DmNotStartedReason][] = [
      [{ gone: true }, "agent_deleted"],
      [{ status: "archived", rollout: "off", release: null }, "agent_archived"],
      [{ status: "paused", rollout: "off", release: null }, "agent_paused"],
      [{ rollout: "shadow", release: null }, "rollout_not_on"],
      [{ rollout: "off" }, "rollout_not_on"],
      [{ rollout: null }, "agent_deleted"],
      [{ release: null }, "no_active_release"],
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
      [{ rollout: "shadow" }, "rollout_not_on"],
      [{ release: null }, "no_active_release"],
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

  test("leaves the agent unread when every message has its turn", async () => {
    const { messages, asked } = await readWith({}, [
      webMessage([endedTurn()]),
      slackMessage(),
    ]);
    expect(messages.every((m) => m.not_started === null)).toBe(true);
    expect(asked).toEqual([]);
  });
});
