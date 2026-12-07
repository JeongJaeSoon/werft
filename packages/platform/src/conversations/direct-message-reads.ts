import type {
  AuthorizationAction,
  AuthorizationDecision,
  ConversationId,
  ConversationTopicId,
  DmMessage,
  DmNotStartedReason,
  ListDmTopicsQuery,
  ListDmTopicsResponse,
  ReadDmTopicQuery,
  ReadDmTopicResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requireAllowed,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import {
  connectionOf,
  type SessionCatalog,
  storedRuntimeRuns,
} from "../catalog/index.ts";
import type { DirectMessageReadStore } from "./ports/direct-message-read-store.ts";
import type {
  SlackMessageText,
  SlackMessageTexts,
} from "./ports/slack-message-texts.ts";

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
  slackTexts: SlackMessageTexts;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  /** The runtime kinds this build installs, as a turn's start checks them. */
  runtimeKinds: readonly string[];
};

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
  const { store, slackTexts, agents, catalog, runtimeKinds } = deps;

  // The person's own read alone: what an audit read shows of Slack's text
  // is not decided yet, so it reads none.
  async function withSlackTexts(
    action: ConversationReadGrant["action"] | undefined,
    workspaceId: string,
    read: NonNullable<Awaited<ReturnType<DirectMessageReadStore["topic"]>>>,
  ): Promise<DmMessage[]> {
    const { messages, slackThread } = read;
    if (action !== "conversation.view") return messages;
    const posts = messages.flatMap((message) =>
      message.source === "slack" && message.slack !== null
        ? [{ ts: message.slack.ts, sentAt: message.sent_at }]
        : [],
    );
    const texts =
      slackThread === null || posts.length === 0
        ? new Map<string, SlackMessageText>()
        : await slackTexts.texts({
            workspaceId,
            agentId: read.agentId,
            thread: slackThread,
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

  // In the order a web input's turn start refuses them.
  async function notStartedReason(
    workspaceId: string,
    agentId: string,
  ): Promise<DmNotStartedReason> {
    const record = await agents.get(workspaceId, agentId);
    if (record === null) return "agent_deleted";
    if (record.agent.status === "archived") return "agent_archived";
    if (record.agent.status === "paused") return "agent_paused";
    if ((await store.rollout({ workspaceId, agentId })) !== "on") {
      return "rollout_not_on";
    }
    const release = record.active_release;
    if (release === null) return "no_active_release";
    if (
      connectionOf(catalog, release.connection_id) === undefined ||
      typeof release.runtime_config_snapshot.model !== "string" ||
      !storedRuntimeRuns(release.runtime_config_snapshot, runtimeKinds)
    ) {
      return "connection_unavailable";
    }
    return "can_start";
  }

  return {
    async topics(
      grant: ConversationReadGrant | null,
      workspaceId: string,
      query: ListDmTopicsQuery,
    ): Promise<ListDmTopicsResponse> {
      const conversationId = requireGrant(grant);
      const page = await store.topics({
        workspaceId,
        conversationId,
        cursor: query.cursor,
        limit: query.limit,
      });
      return { items: page.items, next_cursor: page.nextCursor };
    },

    /** Null when the topic is not the granted conversation's. */
    async topic(
      grant: ConversationReadGrant | null,
      workspaceId: string,
      topicId: ConversationTopicId,
      query: ReadDmTopicQuery,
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
      const unanswered = (message: DmMessage) =>
        message.source === "web" && message.turns.length === 0;
      const reason = read.messages.some(unanswered)
        ? await notStartedReason(workspaceId, read.agentId)
        : null;
      const messages = await withSlackTexts(grant?.action, workspaceId, read);
      return {
        topic: read.topic,
        messages: messages.map((message) =>
          reason !== null && unanswered(message)
            ? { ...message, not_started: { reason } }
            : message,
        ),
        next_cursor: read.nextCursor,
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
      if (grant === null) return { items: [], next_cursor: null };
      return reads.topics(grant, caller.ownerId, query);
    },

    async readTopic(
      caller: Caller,
      agentId: string,
      topicId: ConversationTopicId,
      query: ReadDmTopicQuery,
    ): Promise<ReadDmTopicResponse> {
      const grant = await ownGrant(caller, agentId);
      if (grant === null) throw NOT_FOUND();
      const read = await reads.topic(grant, caller.ownerId, topicId, query);
      if (read === null) throw NOT_FOUND();
      return read;
    },
  };
}

export type DirectMessageReadService = ReturnType<
  typeof createDirectMessageReadService
>;
