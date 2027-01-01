import {
  type AuthorizationAction,
  type AuthorizationDecision,
  agentActivationOf,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationId,
  type ConversationRollout,
  type ConversationTopicId,
  DM_TOPIC_PREVIEW_CHARS,
  type DmMessage,
  type DmNotStartedReason,
  type DmTalkItem,
  type DmThread,
  type ListDmMessagesQuery,
  type ListDmMessagesResponse,
  type ListDmThreadsQuery,
  type ListDmThreadsResponse,
  type ListDmTopicsQuery,
  type ListDmTopicsResponse,
  parseSessionId,
  type ReadDmAgentResponse,
  type ReadDmTalkQuery,
  type ReadDmTalkResponse,
  type ReadDmTopicQuery,
  type ReadDmTopicResponse,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  type ChannelNameGate,
  channelNamesFor,
  conversationViewerFor,
  NOT_FOUND,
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
import type {
  DirectMessageReadStore,
  DirectMessageTopicPlace,
} from "./ports/direct-message-read-store.ts";
import type { DmTalkReadStore } from "./ports/dm-talk-read-store.ts";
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
  no_active_release: "no_active_settings",
  connection_unavailable: "connection_unavailable",
  too_long: "too_long",
};

/**
 * How many threads of a page are named by a post the chat is asked for. The
 * list is read again while work goes on, and the chat holds the app to some
 * fifty thread reads a minute.
 */
const NAMED_BY_POST = 10;

/** A message's first line with text, cut to a preview's length. */
export function dmPreviewOf(text: string): string {
  const line = text.split(/\r?\n/).find((part) => part.trim() !== "") ?? "";
  return Array.from(line.trim()).slice(0, DM_TOPIC_PREVIEW_CHARS).join("");
}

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
  talks: DmTalkReadStore;
  postTexts: ThreadPostTexts;
  agents: Pick<AgentStore, "get">;
  catalog: Pick<SessionCatalog, "connections">;
  /** The runtime kinds this build installs, as a turn's start checks them. */
  runtimeKinds: readonly string[];
};

const withoutTurnAmounts = <Message extends DmMessage>(
  message: Message,
): Message => ({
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
  const { store, talks, postTexts, agents, catalog, runtimeKinds } = deps;

  // The person's own read alone: what an audit read shows of the chat's
  // text is not decided yet, so it reads none.
  async function withPostTexts<Message extends DmMessage>(
    action: ConversationReadGrant["action"] | undefined,
    workspaceId: string,
    place: DirectMessageTopicPlace,
    messages: Message[],
  ): Promise<Message[]> {
    const { thread } = place;
    if (action !== "conversation.view") return messages;
    // The text of one known to be deleted may still be held.
    const asks = (message: Message) =>
      message.source === "slack" && message.body_state !== "deleted";
    const posts = messages.flatMap((message) =>
      asks(message) && message.slack !== null
        ? [{ ts: message.slack.ts, sentAt: message.sent_at }]
        : [],
    );
    const texts =
      thread === null || posts.length === 0
        ? new Map<string, ThreadPostText>()
        : await postTexts.texts({
            workspaceId,
            agentId: place.agentId,
            thread,
            dm: place.dm,
            posts,
          });
    return messages.map((message): Message => {
      if (!asks(message)) return message;
      const text =
        message.slack === null ? undefined : texts.get(message.slack.ts);
      if (text === undefined) return { ...message, body_state: "unavailable" };
      return text.state === "read"
        ? { ...message, body: text.text, body_state: null }
        : { ...message, body_state: text.state };
    });
  }

  // Each topic is a Slack thread of its own, read at once.
  async function withTopicTexts<
    Message extends DmMessage & { topic_id: ConversationTopicId },
  >(
    action: ConversationReadGrant["action"] | undefined,
    workspaceId: string,
    places: Map<ConversationTopicId, DirectMessageTopicPlace>,
    messages: Message[],
  ): Promise<Message[]> {
    const byTopic = new Map(
      await Promise.all(
        [...places].map(
          async ([topicId, place]) =>
            [
              topicId,
              await withPostTexts(
                action,
                workspaceId,
                place,
                messages.filter((message) => message.topic_id === topicId),
              ),
            ] as const,
        ),
      ),
    );
    return messages.flatMap(
      (message) => byTopic.get(message.topic_id)?.shift() ?? [],
    );
  }

  /** What the person wrote in Slack to begin each of `threads` `places` names. */
  async function beganWith(
    action: ConversationReadGrant["action"] | undefined,
    workspaceId: string,
    threads: readonly DmThread[],
    places: ReadonlyMap<ConversationTopicId, DirectMessageTopicPlace>,
  ): Promise<Map<ConversationTopicId, string>> {
    if (action !== "conversation.view") return new Map();
    const read = await Promise.all(
      threads
        .filter(({ id }) => places.has(id))
        .slice(0, NAMED_BY_POST)
        .map(async ({ id, started_at }) => {
          const place = places.get(id);
          if (!place?.thread) return [];
          const { thread, agentId, dm } = place;
          const said = await postTexts.texts({
            workspaceId,
            agentId,
            thread,
            dm,
            posts: [{ ts: thread.ts, sentAt: started_at }],
          });
          const post = said.get(thread.ts);
          return post?.state === "read" && post.text.trim() !== ""
            ? [[id, post.text] as const]
            : [];
        }),
    );
    return new Map(read.flat());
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
  // each message's own. A team's talk asks nothing of one-to-one conversations.
  function agentStanding(
    record: AgentRecord | null,
    rollout: ConversationRollout | null,
    ofTeam: boolean,
  ): Omit<WebInputTurnStanding, "tooLong"> {
    const release = record?.active_settings ?? null;
    return {
      agent:
        record === null || rollout === null
          ? null
          : {
              status: record.agent.status,
              rollout,
              dmEnabled: ofTeam || record.agent.dm_enabled,
            },
      release: release !== null,
      connection:
        release !== null &&
        connectionOf(catalog, release.connection_id) !== undefined &&
        typeof release.runtime_config_snapshot.model === "string" &&
        storedRuntimeRuns(release.runtime_config_snapshot, runtimeKinds),
    };
  }

  /**
   * What a read adds to its messages beside Slack's text: why a web message
   * got no turn, and a budget's amounts only for a reader who may see them.
   */
  async function described<Message extends DmMessage>(
    workspaceId: string,
    agentId: string,
    read: Message[],
    seesAmounts: (agentId: string) => Promise<boolean>,
    ofTeam = false,
  ) {
    const record = await agents.get(workspaceId, agentId);
    const rollout = await rolloutOf(workspaceId, agentId, record);
    // A web message no turn answered: why its start refused it, when that
    // was kept; else, as one kept before, what would refuse it now.
    const unanswered = (message: DmMessage) =>
      message.source === "web" &&
      message.turns.length === 0 &&
      message.not_started === null;
    const standing = read.some(unanswered)
      ? agentStanding(record, rollout, ofTeam)
      : null;
    const hidesAmounts =
      read.some((message) => message.turns.some((turn) => turn.budget_short)) &&
      !(await seesAmounts(agentId));
    const messages = hidesAmounts ? read.map(withoutTurnAmounts) : read;
    return {
      messages: messages.map((message) => {
        if (standing === null || !unanswered(message)) return message;
        const refusal = webInputTurnRefusal({
          ...standing,
          tooLong: (message.body ?? "").length > CONVERSATION_TURN_TEXT_MAX,
        });
        const reason: DmNotStartedReason =
          refusal === null ? "can_start" : NOT_STARTED_REASONS[refusal];
        return { ...message, not_started: { reason } };
      }),
      dm_enabled: dmEnabledOf(record),
      rollout_on: rollout === "on",
    };
  }

  return {
    described,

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
      const posts = await withPostTexts(
        grant?.action,
        workspaceId,
        read,
        read.messages,
      );
      return {
        topic: read.topic,
        next_cursor: read.nextCursor,
        ...(await described(workspaceId, read.agentId, posts, seesAmounts)),
      };
    },

    /**
     * The granted conversation's messages across its topics. `agentId` and
     * `seesAmounts` are as `topics` and `topic` take them.
     */
    async messages(
      grant: ConversationReadGrant | null,
      workspaceId: string,
      agentId: string,
      query: ListDmMessagesQuery,
      seesAmounts: (agentId: string) => Promise<boolean> = async () => false,
    ): Promise<ListDmMessagesResponse> {
      const conversationId = requireGrant(grant);
      const read = await store.messages({
        workspaceId,
        conversationId,
        cursor: query.cursor,
        limit: query.limit,
      });
      const posts = await withTopicTexts(
        grant?.action,
        workspaceId,
        read.places,
        read.messages,
      );
      return {
        next_cursor: read.nextCursor,
        hidden_topics: read.hiddenTopics,
        open: read.open,
        ...(await described(workspaceId, agentId, posts, seesAmounts)),
      };
    },

    /**
     * The granted conversation as one talk. Its messages come beside its
     * items, in the items' order, as every read describes them.
     */
    async talk(
      grant: ConversationReadGrant | null,
      workspaceId: string,
      agentId: string,
      query: ReadDmTalkQuery,
      seesAmounts: (agentId: string) => Promise<boolean> = async () => false,
    ) {
      const conversationId = requireGrant(grant);
      const { items, places, nextCursor, ...standing } = await talks.talk({
        workspaceId,
        conversationId,
        cursor: query.cursor,
        limit: query.limit,
      });
      const posts = await withTopicTexts(
        grant?.action,
        workspaceId,
        places,
        items.flatMap((item) => (item.kind === "message" ? [item] : [])),
      );
      return {
        ...standing,
        items,
        next_cursor: nextCursor,
        ...(await described(workspaceId, agentId, posts, seesAmounts)),
      };
    },

    /** The granted conversation's threads. */
    async threads(
      grant: ConversationReadGrant | null,
      workspaceId: string,
      query: ListDmThreadsQuery,
    ): Promise<ListDmThreadsResponse> {
      const conversationId = requireGrant(grant);
      const page = await talks.threads({
        workspaceId,
        conversationId,
        cursor: query.cursor,
        limit: query.limit,
        topicId: query.topic_id,
        sessionId: query.session_id
          ? parseSessionId(query.session_id)
          : undefined,
      });
      const firstWords = await beganWith(
        grant?.action,
        workspaceId,
        page.items,
        page.unnamed,
      );
      return {
        items: page.items.map((thread) => {
          const text = firstWords.get(thread.id);
          return text === undefined || thread.first_message === null
            ? thread
            : {
                ...thread,
                first_message: {
                  ...thread.first_message,
                  preview: dmPreviewOf(text),
                  body_state: null,
                },
              };
        }),
        next_cursor: page.nextCursor,
      };
    },
  };
}

/** The channels each answer was made from, named as the caller may see them now. */
export async function withReadChannelNames<
  Message extends DmMessage,
  Read extends { messages: Message[] },
>(
  gate: ChannelNameGate,
  caller: Caller,
  agentId: string,
  read: Read,
): Promise<Read> {
  const toldName = await channelNamesFor(
    gate,
    caller,
    agentId,
    read.messages.flatMap(({ turns }) =>
      turns.flatMap(({ channels_read: from }) =>
        from ? [...from.history, ...from.search] : [],
      ),
    ),
  );
  return {
    ...read,
    messages: read.messages.map((message) => ({
      ...message,
      turns: message.turns.map((turn) =>
        turn.channels_read
          ? {
              ...turn,
              channels_read: {
                ...turn.channels_read,
                history: turn.channels_read.history.map((channel) => ({
                  ...channel,
                  ...toldName(channel),
                })),
                search: turn.channels_read.search.map((channel) => ({
                  ...channel,
                  ...toldName(channel),
                })),
              },
            }
          : turn,
      ),
    })),
  };
}

/**
 * The signed-in person's own DM with an agent: whoever reads, a workspace's
 * managers included, reads only their own, on their own `conversation.view`.
 * Another person's topic is not found; no key reads one.
 */
export function createDirectMessageReadService(
  deps: ReadDeps & {
    authorization: AuthorizationPolicy;
    channelNames: ChannelNameGate;
  },
) {
  const { authorization, store } = deps;
  const reads = createDirectMessageReads(deps);

  const withChannelNames = <
    Message extends DmMessage,
    Read extends { messages: Message[] },
  >(
    caller: Caller,
    agentId: string,
    read: Read,
  ) => withReadChannelNames(deps.channelNames, caller, agentId, read);

  async function personOf(caller: Caller) {
    const { actor } = caller;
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
    return actor.userId;
  }

  /** Null for an agent the caller may not use, as for one never there. */
  async function usableAgent(caller: Caller, agentId: string) {
    const { agentIds, guest } = await conversationViewerFor(
      authorization,
      caller,
      [agentId],
    );
    return agentIds.length > 0 && guest?.dms !== false
      ? deps.agents.get(caller.ownerId, agentId)
      : null;
  }

  async function ownGrant(
    caller: Caller,
    agentId: string,
  ): Promise<ConversationReadGrant | null> {
    const conversationId = await store.dmConversation({
      workspaceId: caller.ownerId,
      agentId,
      personUserId: await personOf(caller),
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

  // No DM yet: a list still says whether the first message may be sent, to one
  // who may use the agent; to anyone else it is the answer for an agent that
  // does not exist.
  async function noDm(caller: Caller, agentId: string) {
    const record = await usableAgent(caller, agentId);
    return {
      next_cursor: null,
      dm_enabled: dmEnabledOf(record),
      rollout_on:
        record !== null &&
        (await store.rollout({ workspaceId: caller.ownerId, agentId })) ===
          "on",
    };
  }

  return {
    /** The agent over the caller's DM with it, for whoever may use it. */
    async readAgent(
      caller: Caller,
      agentId: string,
    ): Promise<ReadDmAgentResponse> {
      await personOf(caller);
      const record = await usableAgent(caller, agentId);
      if (record === null) throw NOT_FOUND();
      const { agent } = record;
      return {
        id: agent.id,
        name: agent.name,
        description: agent.description,
        character: agent.character,
        managing_team_name: agent.managing_team_name,
        // What a session they open tells them of its audience, before they do.
        audience_teams: agent.audience_teams,
        status: agent.status,
        active_settings_id: agent.active_settings_id,
        awaiting_budget: agent.awaiting_budget,
        activation: agentActivationOf(agent),
        emergency_stop: agent.emergency_stop
          ? { stopped_at: agent.emergency_stop.stopped_at }
          : null,
      };
    },

    async listTopics(
      caller: Caller,
      agentId: string,
      query: ListDmTopicsQuery,
    ): Promise<ListDmTopicsResponse> {
      const grant = await ownGrant(caller, agentId);
      return grant === null
        ? { items: [], ...(await noDm(caller, agentId)) }
        : reads.topics(grant, caller.ownerId, agentId, query);
    },

    async listMessages(
      caller: Caller,
      agentId: string,
      query: ListDmMessagesQuery,
    ): Promise<ListDmMessagesResponse> {
      const grant = await ownGrant(caller, agentId);
      return grant === null
        ? { messages: [], open: false, ...(await noDm(caller, agentId)) }
        : withChannelNames(
            caller,
            agentId,
            await reads.messages(
              grant,
              caller.ownerId,
              agentId,
              query,
              (agent) => seesBudgetAmounts(authorization, caller, agent),
            ),
          );
    },

    async readTalk(
      caller: Caller,
      agentId: string,
      query: ReadDmTalkQuery,
    ): Promise<ReadDmTalkResponse> {
      const grant = await ownGrant(caller, agentId);
      if (grant === null) {
        return {
          items: [],
          topic_id: null,
          in_slack: null,
          hidden_topics: [],
          open: false,
          ...(await noDm(caller, agentId)),
        };
      }
      const { messages, items, ...talk } = await withChannelNames(
        caller,
        agentId,
        await reads.talk(grant, caller.ownerId, agentId, query, (agent) =>
          seesBudgetAmounts(authorization, caller, agent),
        ),
      );
      const said = [...messages];
      return {
        ...talk,
        items: items.flatMap((item): DmTalkItem[] => {
          if (item.kind !== "message") return [item];
          const message = said.shift();
          return message ? [message] : [];
        }),
      };
    },

    async listThreads(
      caller: Caller,
      agentId: string,
      query: ListDmThreadsQuery,
    ): Promise<ListDmThreadsResponse> {
      const grant = await ownGrant(caller, agentId);
      return grant === null
        ? { items: [], next_cursor: null }
        : reads.threads(grant, caller.ownerId, query);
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
      return withChannelNames(caller, agentId, read);
    },
  };
}

export type DirectMessageReadService = ReturnType<
  typeof createDirectMessageReadService
>;
