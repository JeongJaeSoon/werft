import { randomUUID } from "node:crypto";
import {
  type ConversationId,
  slackMessageUrl,
  type UserId,
} from "@werft-ai/contracts";
import type {
  CancelFollowUpResponse,
  FollowUpItem,
  ListFollowUpsQuery,
  ListFollowUpsResponse,
} from "@werft-ai/contracts/follow-ups-api";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import type {
  FollowUpConversation,
  FollowUpListed,
  FollowUpStore,
} from "../conversations/ports/follow-up-store.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import { requirePermitted, wouldAllow } from "./require-permitted.ts";
import { NOT_FOUND, SessionServiceError } from "./service-errors.ts";

/** The person behind a signed-in caller; null for a key or anyone else. */
const personOf = (caller: Caller): string | null =>
  caller.subject.principal?.kind === "user"
    ? (caller.actor?.userId ?? null)
    : null;

const iso = (ms: number) => new Date(ms).toISOString();

function itemOf(row: FollowUpListed, noteShown: boolean): FollowUpItem {
  const withheld = row.note !== null && !noteShown;
  return {
    id: row.id,
    state: row.state,
    end_reason: row.endReason,
    due_at: iso(row.dueAt),
    created_at: iso(row.createdAt),
    ended_at: row.endedAt === null ? null : iso(row.endedAt),
    asked_by:
      row.askedBy.kind === "user"
        ? { kind: "user", user_id: row.askedBy.id }
        : { kind: "slack_user" },
    ended_by_user_id: row.endedByUserId,
    armed_turn_id: row.armedTurnId,
    woken_turn_id: row.wokenTurnId,
    slack_thread: row.thread && {
      team_id: row.thread.teamId,
      channel_id: row.thread.channelId,
      thread_ts: row.thread.ts,
      url: slackMessageUrl(row.thread.channelId, row.thread.ts),
    },
    note: withheld ? null : row.note,
    withheld,
  };
}

/**
 * The follow-ups an agent's turns set, from the console. Whoever sees the
 * agent reads those in the conversations they may view, notes included; its
 * admins read every one, a closed channel's note only as conversation.view
 * allows, as the conversation turns' list shows them. Cancelling is for
 * those with `routine.manage` on the agent and for the person who asked; a
 * closed channel's or DM's line the list would not show them is 404 to them.
 */
export function createConversationFollowUpService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  store: Pick<
    FollowUpStore,
    "find" | "page" | "conversations" | "cancelAudited"
  >;
}) {
  const { authorization, agents, store } = deps;

  /**
   * A signed-in person who sees the agent: 404 for whoever may not see it,
   * as its own page answers them. A key is refused outright, not shown an
   * empty list: it never reaches a conversation.
   */
  async function seenAgent(caller: Caller, agentId: string) {
    if (personOf(caller) === null) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a signed-in person reads or cancels follow-ups",
        undefined,
        { reason_code: "role" },
      );
    }
    await requirePermitted(authorization, caller, "agent.read", {
      kind: "agent",
      id: agentId,
    }).catch((error: unknown) => {
      if (error instanceof SessionServiceError && error.code === "FORBIDDEN") {
        throw NOT_FOUND();
      }
      throw error;
    });
    if ((await agents.get(caller.ownerId, agentId)) === null) {
      throw NOT_FOUND();
    }
  }

  const isAdmin = (caller: Caller, agentId: string) =>
    wouldAllow(authorization, caller, "conversation_turn.read", {
      kind: "agent",
      id: agentId,
    });

  /**
   * Per conversation, once: whether its follow-ups are listed and whether a
   * pending one's note is shown. A list offers a line, so no decision is kept.
   */
  async function sightOf(
    caller: Caller,
    admin: boolean,
    conversations: readonly FollowUpConversation[],
  ) {
    const sight = new Map<
      ConversationId,
      { listed: boolean; noteShown: boolean }
    >();
    for (const conversation of conversations) {
      const asAdmin = admin && !conversation.closed;
      const view =
        asAdmin ||
        (await wouldAllow(authorization, caller, "conversation.view", {
          kind: "conversation",
          id: conversation.conversationId,
        }));
      sight.set(conversation.conversationId, {
        listed: admin || view,
        noteShown: view,
      });
    }
    return sight;
  }

  return {
    async list(
      caller: Caller,
      rawAgentId: string,
      query: ListFollowUpsQuery,
    ): Promise<ListFollowUpsResponse> {
      const agentId = rawAgentId.toLowerCase();
      await seenAgent(caller, agentId);
      const admin = await isAdmin(caller, agentId);
      const conversations = await store.conversations(caller.ownerId, agentId);
      const sight = await sightOf(caller, admin, conversations);
      const listed = conversations.filter(
        (conversation) => sight.get(conversation.conversationId)?.listed,
      );
      const page = await store.page({
        workspaceId: caller.ownerId,
        agentId,
        state: query.state ?? null,
        conversationIds: admin
          ? null
          : listed.map((conversation) => conversation.conversationId),
        cursor: query.cursor,
        limit: query.limit,
      });
      return {
        // A conversation first set in after the sight was read shows no note.
        items: page.items.map((row) =>
          itemOf(row, sight.get(row.conversationId)?.noteShown ?? false),
        ),
        next_cursor: page.nextCursor,
        pending_count: listed.reduce(
          (sum, conversation) => sum + conversation.pending,
          0,
        ),
      };
    },

    async cancel(
      caller: Caller,
      rawAgentId: string,
      followUpId: string,
    ): Promise<CancelFollowUpResponse> {
      const agentId = rawAgentId.toLowerCase();
      await seenAgent(caller, agentId);
      const row = await store.find(caller.ownerId, followUpId);
      if (row === null || row.agentId.toLowerCase() !== agentId) {
        throw NOT_FOUND();
      }
      if (row.closed) {
        // A line the list would not show this person is not theirs to end.
        const sight = await sightOf(caller, await isAdmin(caller, agentId), [
          { conversationId: row.conversationId, closed: true, pending: 0 },
        ]);
        if (!sight.get(row.conversationId)?.listed) throw NOT_FOUND();
      }
      const person = personOf(caller);
      const asker =
        person !== null &&
        row.askedBy.kind === "user" &&
        row.askedBy.id.toLowerCase() === person.toLowerCase();
      if (!asker) {
        await requirePermitted(authorization, caller, "routine.manage", {
          kind: "agent",
          id: agentId,
        });
      }
      const result = await store.cancelAudited(
        {
          workspaceId: caller.ownerId,
          id: row.id,
          userId: person as UserId | null,
        },
        { principal: caller, receiptId: randomUUID() },
      );
      if (result === null) throw NOT_FOUND();
      // The answer names no note: a note is shown only where the list would
      // show it, and a canceller may not be a member of a closed channel.
      return {
        follow_up: itemOf({ ...result.followUp, note: null }, false),
        receipt_id: result.receiptId,
      };
    },
  };
}

export type ConversationFollowUpService = ReturnType<
  typeof createConversationFollowUpService
>;
