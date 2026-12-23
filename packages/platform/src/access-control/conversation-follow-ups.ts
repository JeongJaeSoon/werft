import { randomUUID } from "node:crypto";
import {
  type AgentId,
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
  FollowUpPageInput,
  FollowUpScope,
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

/** The signed-in person who calls; a key or anyone else is refused. */
export function watchReaderOf(caller: Caller): UserId {
  const person = personOf(caller);
  if (person === null) {
    throw new SessionServiceError(
      "FORBIDDEN",
      "Only a signed-in person reads or cancels what agents watch",
      undefined,
      { reason_code: "role" },
    );
  }
  return person as UserId;
}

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
    watchReaderOf(caller);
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
    conversations: readonly Pick<
      FollowUpConversation,
      "conversationId" | "closed"
    >[],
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

  type Page = Pick<FollowUpPageInput, "state" | "cursor" | "limit">;

  /**
   * An agent's follow-ups the caller may see, of one session when named; or
   * with no agent, those the caller asked for of the agents they see, by each
   * agent's own rule. Each comes with where it stands in the list. `masked`:
   * an agent's admins also get the lines of closed conversations they may not
   * view, without the note; else no row or count tells of those.
   */
  async function rowsFor(
    caller: Caller,
    { agentId, sessionId }: Pick<FollowUpScope, "agentId" | "sessionId">,
    page: Page,
    masked: boolean,
  ) {
    const askedBy = agentId === null ? watchReaderOf(caller) : undefined;
    if (agentId !== null) await seenAgent(caller, agentId);
    const scope = { workspaceId: caller.ownerId, agentId, askedBy, sessionId };
    const conversations = await store.conversations(scope);
    const sight: Awaited<ReturnType<typeof sightOf>> = new Map();
    for (const id of new Set(conversations.map((of) => of.agentId))) {
      const agent = { kind: "agent", id } as const;
      if (await wouldAllow(authorization, caller, "agent.read", agent)) {
        const seen = await sightOf(
          caller,
          await isAdmin(caller, id),
          conversations.filter((of) => of.agentId === id),
        );
        for (const [conversationId, its] of seen) {
          sight.set(conversationId, its);
        }
      }
    }
    const listed = conversations.filter(
      ({ conversationId }) =>
        sight.get(conversationId)?.[masked ? "listed" : "noteShown"],
    );
    const rows = await store.page({
      ...page,
      ...scope,
      conversationIds:
        masked && agentId !== null && (await isAdmin(caller, agentId))
          ? null
          : listed.map((conversation) => conversation.conversationId),
    });
    return {
      open: listed.reduce((sum, { pending }) => sum + pending, 0),
      ended: listed.reduce((sum, { ended }) => sum + ended, 0),
      rows: rows.map(({ row, ...at }) => {
        // A conversation first set in after the sight was read shows no note.
        const shown = sight.get(row.conversationId)?.noteShown ?? false;
        return {
          ...at,
          row: {
            agent_id: row.agentId as AgentId,
            session_id: shown ? row.sessionId : null,
            follow_up: itemOf(row, shown),
          },
        };
      }),
    };
  }

  return {
    isAdmin,

    /** Only the lines of conversations the caller may view, none masked. */
    async rows(
      caller: Caller,
      scope: Pick<FollowUpScope, "agentId" | "sessionId">,
      page: Page,
    ) {
      const { rows, ...counts } = await rowsFor(caller, scope, page, false);
      return {
        ...counts,
        rows: rows.map(({ row, ...at }) => {
          const { withheld: _, ...follow_up } = row.follow_up;
          return { ...at, row: { ...row, follow_up } };
        }),
      };
    },

    async list(
      caller: Caller,
      rawAgentId: string,
      { state, cursor, limit }: ListFollowUpsQuery,
    ): Promise<ListFollowUpsResponse> {
      const { rows, open } = await rowsFor(
        caller,
        { agentId: rawAgentId.toLowerCase() },
        { state: state ?? null, cursor, limit: limit + 1 },
        true,
      );
      const page = rows.slice(0, limit);
      return {
        items: page.map(({ row }) => row.follow_up),
        next_cursor: rows.length > limit ? (page.at(-1)?.cursor ?? null) : null,
        pending_count: open,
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
          { conversationId: row.conversationId, closed: true },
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
      // An ended follow-up keeps no note, so there is none to withhold.
      return {
        follow_up: itemOf(result.followUp, false),
        receipt_id: result.receiptId,
      };
    },
  };
}

export type ConversationFollowUpService = ReturnType<
  typeof createConversationFollowUpService
>;
