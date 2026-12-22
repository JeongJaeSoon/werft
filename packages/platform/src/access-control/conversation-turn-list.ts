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
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import {
  permitted,
  requirePermitted,
  wouldAllow,
} from "./require-permitted.ts";
import { NOT_FOUND } from "./service-errors.ts";

/** A listed turn as stored: its reason as written, whoever reads it. */
export type StoredConversationTurn = {
  item: Omit<ConversationTurnItem, "withheld">;
  conversationId: string;
  /** A DM, or a channel no binding calls public: its text is not every admin's. */
  closed: boolean;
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

/** An agent's conversation turns, for its admins. */
export interface ConversationTurnListStore {
  /**
   * Newest first by start, then id; with `rootKinds`, only turns charged to
   * one. A cursor the store did not mint throws InvalidCursorError.
   */
  page(input: {
    workspaceId: string;
    agentId: string;
    rootKinds: readonly string[] | null;
    cursor: string | undefined;
    limit: number;
  }): Promise<{ items: StoredConversationTurn[]; nextCursor: string | null }>;
  /** A turn the page would list, by id; null for any other. */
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
 * Who reads an agent's conversation turns: owners, admins and the agent's
 * admins, every place's alike, a DM's and a private channel's too (the owner's
 * call), as metadata, the tools a turn used included. What was said (people's
 * messages, the answer, the agent's reason) and the places it read in
 * repositories are the conversation's: a DM's its
 * person's alone, a private channel's its members' now, as conversation.view
 * judges; a refusal there withholds the text and reads none of it.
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

  const shown = (
    row: StoredConversationTurn,
    withheld: boolean,
  ): ConversationTurnItem => ({
    ...row.item,
    decision_reason: withheld ? null : row.item.decision_reason,
    withheld,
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
        rootKinds:
          query.initiator === undefined
            ? null
            : INITIATOR_ROOT_KINDS[query.initiator],
        cursor: query.cursor,
        limit: query.limit,
      });
      // Once per closed conversation on the page; a list offers a line, so
      // the decision is not kept, as the turn's own read keeps it.
      const viewable = new Map<string, boolean>();
      const items: ConversationTurnItem[] = [];
      for (const row of page.items) {
        let open = !row.closed;
        if (row.closed) {
          const known = viewable.get(row.conversationId);
          open =
            known ??
            (await wouldAllow(authorization, caller, "conversation.view", {
              kind: "conversation",
              id: row.conversationId,
            }));
          viewable.set(row.conversationId, open);
        }
        items.push(shown(row, !open));
      }
      return { items, next_cursor: page.nextCursor };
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
      const withheld =
        row.closed &&
        !(await permitted(authorization, caller, "conversation.view", {
          kind: "conversation",
          id: row.conversationId,
        }));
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
      if (withheld) {
        return {
          turn: shown(row, true),
          slack_only: slackOnly,
          messages: message
            ? [
                {
                  id: message.id,
                  source: message.source,
                  sent_at: message.sentAt,
                  body: null,
                  body_state: "withheld",
                  slack: link,
                },
              ]
            : [],
          answer: replied ? { body: null, body_state: "withheld" } : null,
          proposal,
          repository_reads: null,
        };
      }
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
        turn: shown(row, false),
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
