import { randomUUID } from "node:crypto";
import { slackMessageUrl, type UserId } from "@werft-ai/contracts";
import type {
  CancelFollowUpResponse,
  FollowUpItem,
  ListFollowUpsQuery,
  ListFollowUpsResponse,
} from "@werft-ai/contracts/follow-ups-api";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import type {
  FollowUpListed,
  FollowUpStore,
} from "../conversations/ports/follow-up-store.ts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
} from "./policy.ts";
import { requirePermitted } from "./require-permitted.ts";
import { NOT_FOUND, SessionServiceError } from "./service-errors.ts";

/** The person behind a signed-in caller; null for a key or anyone else. */
const personOf = (caller: Caller): string | null =>
  caller.subject.principal?.kind === "user"
    ? (caller.actor?.userId ?? null)
    : null;

const iso = (ms: number) => new Date(ms).toISOString();

function itemOf(row: FollowUpListed): FollowUpItem {
  return {
    id: row.id,
    state: row.state,
    end_reason: row.endReason,
    due_at: iso(row.dueAt),
    created_at: iso(row.createdAt),
    ended_at: row.endedAt === null ? null : iso(row.endedAt),
    held_at: row.heldAt === null ? null : iso(row.heldAt),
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
    note: row.note,
    // Stays for a console older than this server.
    withheld: false,
  };
}

/**
 * The follow-ups an agent's turns set, from the console. Whoever sees the
 * agent, its admins alike, reads and counts those in the conversations
 * conversation.view gives them. Cancelling is for those with
 * `routine.manage` on the agent and for the person who asked; one the list
 * would not show them is 404 to them.
 */
export function createConversationFollowUpService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  store: Pick<FollowUpStore, "find" | "page" | "openCount" | "cancelAudited">;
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

  return {
    async list(
      caller: Caller,
      rawAgentId: string,
      query: ListFollowUpsQuery,
    ): Promise<ListFollowUpsResponse> {
      const agentId = rawAgentId.toLowerCase();
      await seenAgent(caller, agentId);
      const seen = {
        workspaceId: caller.ownerId,
        agentId,
        viewer: await conversationViewerFor(authorization, caller, [agentId]),
      };
      const page = await store.page({
        ...seen,
        state: query.state ?? null,
        cursor: query.cursor,
        limit: query.limit,
      });
      return {
        items: page.items.map(itemOf),
        next_cursor: page.nextCursor,
        pending_count: await store.openCount(seen),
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
      // A line the list would not show this person is not theirs to end.
      await requirePermitted(authorization, caller, "conversation.view", {
        kind: "conversation",
        id: row.conversationId,
      });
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
      return {
        follow_up: itemOf(result.followUp),
        receipt_id: result.receiptId,
      };
    },
  };
}

export type ConversationFollowUpService = ReturnType<
  typeof createConversationFollowUpService
>;
