import {
  type ConversationInputId,
  type ConversationTurnBodyState,
  type ConversationTurnId,
  type ConversationTurnItem,
  INITIATOR_ROOT_KINDS,
  type ListConversationTurnsQuery,
  type ListConversationTurnsResponse,
  type ReadConversationTurnResponse,
  slackMessageUrl,
  type TaskProposalView,
} from "@werft-ai/contracts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import type { ThreadPostTexts } from "../conversations/ports/thread-post-texts.ts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
} from "./policy.ts";
import type { ConversationViewer } from "./ports/conversation-access.ts";
import { requirePermitted } from "./require-permitted.ts";
import { NOT_FOUND } from "./service-errors.ts";

/** A listed turn as stored. */
export type StoredConversationTurn = {
  item: Omit<ConversationTurnItem, "withheld">;
  conversationId: string;
};

/** One turn with what it answered, still without any text. */
export type StoredConversationTurnDetail = StoredConversationTurn & {
  /** The topic's chat thread; null for a web topic the chat has not placed. */
  thread: { teamId: string; channelId: string; ts: string } | null;
  message: {
    id: ConversationInputId;
    source: "web" | "slack";
    sentAt: string;
    /** Where the chat holds the message; null for one only Werft has. */
    post: { channelId: string; ts: string } | null;
  } | null;
  /**
   * A Slack turn whose message's input row is gone: where its sources say
   * the message is, or null when they name no place. Null for any other turn.
   */
  slackOnly: { post: { channelId: string; ts: string } | null } | null;
  /** A `propose_task` turn's proposal, its result read; null for any other turn. */
  proposal: TaskProposalView | null;
};

/** An agent's conversation turns, for the people inside it. */
export interface ConversationTurnListStore {
  /**
   * Newest first by start, then id, of the conversations the viewer may see;
   * with `rootKinds`, only turns charged to one. A cursor the store did not
   * mint throws InvalidCursorError.
   */
  page(input: {
    workspaceId: string;
    agentId: string;
    viewer: ConversationViewer;
    rootKinds: readonly string[] | null;
    cursor: string | undefined;
    limit: number;
  }): Promise<{ items: StoredConversationTurn[]; nextCursor: string | null }>;
  /** A turn of the agent's list by id, whoever may see it; null for any other. */
  turn(input: {
    workspaceId: string;
    agentId: string;
    turnId: ConversationTurnId;
  }): Promise<StoredConversationTurnDetail | null>;
  /** Werft's own text: web messages' kept text and a turn's answer. */
  texts(input: {
    inputIds: readonly ConversationInputId[];
    turnId: ConversationTurnId | null;
  }): Promise<{
    inputs: Map<ConversationInputId, string>;
    answer: string | null;
  }>;
  /** The places in repositories the turn read, first read first. */
  repositoryReads(
    turnId: ConversationTurnId,
  ): Promise<NonNullable<ReadConversationTurnResponse["repository_reads"]>>;
}

/**
 * Who reads an agent's conversation turns: owners, admins and the people
 * inside the agent, each of them the conversations conversation.view gives
 * them alone: a DM's its person's, a private channel's its members' now. Any
 * other turn is not there for them: no line, no count, 404 by id.
 */
export function createConversationTurnListService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  store: ConversationTurnListStore;
  postTexts: ThreadPostTexts;
}) {
  const { authorization, agents, store, postTexts } = deps;

  async function readAgent(caller: Caller, agentId: string) {
    await requirePermitted(authorization, caller, "conversation_turn.read", {
      kind: "agent",
      id: agentId,
    });
    // A manager is allowed whatever the id names; a deleted agent's turns
    // are not listed either.
    if ((await agents.get(caller.ownerId, agentId)) === null) {
      throw NOT_FOUND();
    }
  }

  // `withheld` stays for a console older than this server.
  const shown = (row: StoredConversationTurn): ConversationTurnItem => ({
    ...row.item,
    withheld: false,
  });

  return {
    async listConversationTurns(
      caller: Caller,
      agentId: string,
      query: ListConversationTurnsQuery,
    ): Promise<ListConversationTurnsResponse> {
      await readAgent(caller, agentId);
      const page = await store.page({
        workspaceId: caller.ownerId,
        agentId,
        viewer: await conversationViewerFor(authorization, caller, [agentId]),
        rootKinds:
          query.initiator === undefined
            ? null
            : INITIATOR_ROOT_KINDS[query.initiator],
        cursor: query.cursor,
        limit: query.limit,
      });
      return { items: page.items.map(shown), next_cursor: page.nextCursor };
    },

    async readConversationTurn(
      caller: Caller,
      agentId: string,
      turnId: ConversationTurnId,
    ): Promise<ReadConversationTurnResponse> {
      await readAgent(caller, agentId);
      const row = await store.turn({
        workspaceId: caller.ownerId,
        agentId,
        turnId,
      });
      if (row === null) throw NOT_FOUND();
      await requirePermitted(authorization, caller, "conversation.view", {
        kind: "conversation",
        id: row.conversationId,
      });
      const { message } = row;
      // A proposal's words are kept as a reply's answer is.
      const replied =
        row.item.decision === "reply" ||
        row.item.decision === "propose_task" ||
        row.item.decision === "propose_routine";
      const { proposal } = row;
      const link = message?.post
        ? {
            ts: message.post.ts,
            url: slackMessageUrl(message.post.channelId, message.post.ts),
          }
        : null;
      // A place and its link alone: the text stays Slack's.
      const slackOnly = row.slackOnly && {
        slack: row.slackOnly.post && {
          ts: row.slackOnly.post.ts,
          url: slackMessageUrl(
            row.slackOnly.post.channelId,
            row.slackOnly.post.ts,
          ),
        },
      };
      const texts = await store.texts({
        inputIds: message?.source === "web" ? [message.id] : [],
        turnId: replied ? row.item.id : null,
      });
      let body: string | null = null;
      let bodyState: ConversationTurnBodyState | null = null;
      if (message?.source === "web") {
        body = texts.inputs.get(message.id) ?? null;
        bodyState = body === null ? "unavailable" : null;
      } else if (message !== null) {
        // A chat message is read from the chat each time and never kept.
        const read =
          row.thread === null || message.post === null
            ? undefined
            : (
                await postTexts.texts({
                  workspaceId: caller.ownerId,
                  agentId,
                  thread: row.thread,
                  // The turn's conversation row, whose topic the thread is.
                  dm: row.item.place === "dm",
                  posts: [{ ts: message.post.ts, sentAt: message.sentAt }],
                })
              ).get(message.post.ts);
        if (read?.state === "read") body = read.text;
        else bodyState = read?.state ?? "unavailable";
      }
      return {
        turn: shown(row),
        slack_only: slackOnly,
        messages: message
          ? [
              {
                id: message.id,
                source: message.source,
                sent_at: message.sentAt,
                body,
                body_state: bodyState,
                slack: link,
              },
            ]
          : [],
        answer: replied
          ? {
              body: texts.answer,
              body_state: texts.answer === null ? "unavailable" : null,
            }
          : null,
        proposal,
        repository_reads: await store.repositoryReads(row.item.id),
      };
    },
  };
}

export type ConversationTurnListService = ReturnType<
  typeof createConversationTurnListService
>;
