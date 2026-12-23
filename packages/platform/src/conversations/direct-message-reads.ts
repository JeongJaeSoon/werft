import {
  type AuthorizationAction,
  type AuthorizationDecision,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationId,
  type ConversationRollout,
  type ConversationTopicId,
  type DmMessage,
  type DmNotStartedReason,
  type ListDmTopicsQuery,
  type ListDmTopicsResponse,
  type ReadDmTopicQuery,
  type ReadDmTopicResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  permitted,
  requireAllowed,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentRecord, AgentStore } from "../agents/ports/agent-store.ts";
import {
  connectionOf,
  type SessionCatalog,
  storedRuntimeRuns,
} from "../catalog/index.ts";
import { seesBudgetAmounts } from "../sessions/index.ts";
import type { DirectMessageReadStore } from "./ports/direct-message-read-store.ts";
import type {
  ThreadPostText,
  ThreadPostTexts,
} from "./ports/thread-post-texts.ts";
import {
  type WebInputTurnRefusal,
  type WebInputTurnStanding,
  webInputTurnRefusal,
} from "./web-inputs.ts";

// A refusal of the turn start under the name a DM read gives it.
const NOT_STARTED_REASONS: Record<WebInputTurnRefusal, DmNotStartedReason> = {
  unknown_agent: "agent_deleted",
  archived: "agent_archived",
  paused: "agent_paused",
  dm_off: "dm_off",
  rollout_off: "rollout_not_on",
  no_active_release: "no_active_release",
  connection_unavailable: "connection_unavailable",
  too_long: "too_long",
};

// Whether a new message may be sent now; false once the agent is gone.
const dmEnabledOf = (record: AgentRecord | null) =>
  record?.agent.dm_enabled ?? false;

/**
 * The decision a DM read stands on: the person's own `conversation.view`, or
 * a manager's `session.audit_read` with its reason. Nothing is read without
 * an allowing one, and only the conversation it was on.
 */
export type ConversationReadGrant = {
  action: Extract<
    AuthorizationAction,
    "conversation.view" | "session.audit_read"
  >;
  conversationId: ConversationId;
  decision: Pick<AuthorizationDecision, "outcome" | "reason_code">;
};

type ReadDeps = {
  store: DirectMessageReadStore;
  postTexts: ThreadPostTexts;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  /** The runtime kinds this build installs, as a turn's start checks them. */
  runtimeKinds: readonly string[];
};

const withoutTurnAmounts = (message: DmMessage): DmMessage => ({
  ...message,
  turns: message.turns.map((turn) => ({
    ...turn,
    refusal_reserve_cost_usd: null,
    budget_left_usd: null,
  })),
});

function requireGrant(grant: ConversationReadGrant | null): ConversationId {
  if (
    (grant?.action !== "conversation.view" &&
      grant?.action !== "session.audit_read") ||
    grant.decision.outcome !== "allow"
  ) {
    throw new SessionServiceError(
      "FORBIDDEN",
      "A conversation is read only on a decision that allows it",
    );
  }
  return grant.conversationId;
}

/**
 * Reads a DM conversation on the decision given, whoever's it is: the route
 * of the person's own DM and an audit read alike.
 */
export function createDirectMessageReads(deps: ReadDeps) {
  const { store, postTexts, agents, catalog, runtimeKinds } = deps;

  // The person's own read alone: what an audit read shows of the chat's
  // text is not decided yet, so it reads none.
  async function withPostTexts(
    action: ConversationReadGrant["action"] | undefined,
    workspaceId: string,
    read: NonNullable<Awaited<ReturnType<DirectMessageReadStore["topic"]>>>,
  ): Promise<DmMessage[]> {
    const { messages, thread } = read;
    if (action !== "conversation.view") return messages;
    const posts = messages.flatMap((message) =>
      message.source === "slack" && message.slack !== null
        ? [{ ts: message.slack.ts, sentAt: message.sent_at }]
        : [],
    );
    const texts =
      thread === null || posts.length === 0
        ? new Map<string, ThreadPostText>()
        : await postTexts.texts({
            workspaceId,
            agentId: read.agentId,
            thread,
            dm: read.dm,
            posts,
          });
    return messages.map((message): DmMessage => {
      if (message.source !== "slack") return message;
      const text =
        message.slack === null ? undefined : texts.get(message.slack.ts);
      if (text === undefined) return { ...message, body_state: "unavailable" };
      return text.state === "read"
        ? { ...message, body: text.text, body_state: null }
        : { ...message, body_state: text.state };
    });
  }

  const rolloutOf = (
    workspaceId: string,
    agentId: string,
    record: AgentRecord | null,
  ) =>
    record === null
      ? Promise.resolve(null)
      : store.rollout({ workspaceId, agentId });

  // What a web input's turn start would find of the agent now; the text is
  // each message's own.
  function agentStanding(
    record: AgentRecord | null,
    rollout: ConversationRollout | null,
  ): Omit<WebInputTurnStanding, "tooLong"> {
    const release = record?.active_release ?? null;
    return {
      agent:
        record === null || rollout === null
          ? null
          : {
              status: record.agent.status,
              rollout,
              dmEnabled: record.agent.dm_enabled,
            },
      release: release !== null,
      connection:
        release !== null &&
        connectionOf(catalog, release.connection_id) !== undefined &&
        typeof release.runtime_config_snapshot.model === "string" &&
        storedRuntimeRuns(release.runtime_config_snapshot, runtimeKinds),
    };
  }

  return {
    /** `agentId` is the agent whose DM the granted conversation is. */
    async topics(
      grant: ConversationReadGrant | null,
      workspaceId: string,
      agentId: string,
      query: ListDmTopicsQuery,
    ): Promise<ListDmTopicsResponse> {
      const conversationId = requireGrant(grant);
      const page = await store.topics({
        workspaceId,
        conversationId,
        cursor: query.cursor,
        limit: query.limit,
      });
      const record = await agents.get(workspaceId, agentId);
      return {
        items: page.items,
        next_cursor: page.nextCursor,
        dm_enabled: dmEnabledOf(record),
        rollout_on: (await rolloutOf(workspaceId, agentId, record)) === "on",
      };
    },

    /**
     * Null when the topic is not the granted conversation's. A budget's
     * amounts are read only when `seesAmounts` says the reader may.
     */
    async topic(
      grant: ConversationReadGrant | null,
      workspaceId: string,
      topicId: ConversationTopicId,
      query: ReadDmTopicQuery,
      seesAmounts: (agentId: string) => Promise<boolean> = async () => false,
    ): Promise<ReadDmTopicResponse | null> {
      const conversationId = requireGrant(grant);
      const read = await store.topic({
        workspaceId,
        conversationId,
        topicId,
        cursor: query.cursor,
        limit: query.limit,
      });
      if (read === null) return null;
      const record = await agents.get(workspaceId, read.agentId);
      const rollout = await rolloutOf(workspaceId, read.agentId, record);
      // A web message no turn answered: why its start refused it, when that
      // was kept; else, as one kept before, what would refuse it now.
      const unanswered = (message: DmMessage) =>
        message.source === "web" &&
        message.turns.length === 0 &&
        message.not_started === null;
      const standing = read.messages.some(unanswered)
        ? agentStanding(record, rollout)
        : null;
      const posts = await withPostTexts(grant?.action, workspaceId, read);
      const hidesAmounts =
        read.messages.some((message) =>
          message.turns.some((turn) => turn.budget_short),
        ) && !(await seesAmounts(read.agentId));
      const messages = hidesAmounts ? posts.map(withoutTurnAmounts) : posts;
      return {
        topic: read.topic,
        messages: messages.map((message) => {
          if (standing === null || !unanswered(message)) return message;
          const refusal = webInputTurnRefusal({
            ...standing,
            tooLong: (message.body ?? "").length > CONVERSATION_TURN_TEXT_MAX,
          });
          const reason =
            refusal === null ? "can_start" : NOT_STARTED_REASONS[refusal];
          return { ...message, not_started: { reason } };
        }),
        next_cursor: read.nextCursor,
        dm_enabled: dmEnabledOf(record),
        rollout_on: rollout === "on",
      };
    },
  };
}

/**
 * The signed-in person's own DM with an agent: whoever reads, a workspace's
 * managers included, reads only their own, on their own `conversation.view`.
 * Another person's topic is not found; no key reads one.
 */
export function createDirectMessageReadService(
  deps: ReadDeps & { authorization: AuthorizationPolicy },
) {
  const { authorization, store } = deps;
  const reads = createDirectMessageReads(deps);

  async function ownGrant(
    caller: Caller,
    agentId: string,
  ): Promise<ConversationReadGrant | null> {
    const actor = caller.actor;
    if (actor?.principal.kind !== "user" || actor.userId === null) {
      // The policy refuses every key a conversation, and records it.
      await requirePermitted(authorization, caller, "conversation.view", {
        kind: "conversation",
        id: null,
      });
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a signed-in person reads their DMs",
      );
    }
    const conversationId = await store.dmConversation({
      workspaceId: caller.ownerId,
      agentId,
      personUserId: actor.userId,
    });
    if (conversationId === null) return null;
    const decision = await requireAllowed(
      authorization,
      caller,
      "conversation.view",
      { kind: "conversation", id: conversationId },
    );
    return { action: "conversation.view", conversationId, decision };
  }

  return {
    async listTopics(
      caller: Caller,
      agentId: string,
      query: ListDmTopicsQuery,
    ): Promise<ListDmTopicsResponse> {
      const grant = await ownGrant(caller, agentId);
      if (grant === null) {
        // No DM yet: the list still says whether the first one may be sent,
        // to one who may see the agent; to anyone else it is the answer for
        // an agent that does not exist.
        const sees = await permitted(authorization, caller, "agent.read", {
          kind: "agent",
          id: agentId,
        });
        const record = sees
          ? await deps.agents.get(caller.ownerId, agentId)
          : null;
        return {
          items: [],
          next_cursor: null,
          dm_enabled: dmEnabledOf(record),
          rollout_on:
            record !== null &&
            (await store.rollout({ workspaceId: caller.ownerId, agentId })) ===
              "on",
        };
      }
      return reads.topics(grant, caller.ownerId, agentId, query);
    },

    async readTopic(
      caller: Caller,
      agentId: string,
      topicId: ConversationTopicId,
      query: ReadDmTopicQuery,
    ): Promise<ReadDmTopicResponse> {
      const grant = await ownGrant(caller, agentId);
      if (grant === null) throw NOT_FOUND();
      const read = await reads.topic(
        grant,
        caller.ownerId,
        topicId,
        query,
        (agent) => seesBudgetAmounts(authorization, caller, agent),
      );
      if (read === null) throw NOT_FOUND();
      return read;
    },
  };
}

export type DirectMessageReadService = ReturnType<
  typeof createDirectMessageReadService
>;
