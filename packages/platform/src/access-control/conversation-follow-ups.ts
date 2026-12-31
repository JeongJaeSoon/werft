import { randomUUID } from "node:crypto";
import {
  type AgentId,
  apiName,
  type SessionId,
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
  FollowUpListed,
  FollowUpPageInput,
  FollowUpStore,
} from "../conversations/ports/follow-up-store.ts";
import {
  type AuthorizationPolicy,
  type Caller,
  conversationViewerFor,
} from "./policy.ts";
import type { ConversationViewer } from "./ports/conversation-access.ts";
import { requirePermitted, wouldAllow } from "./require-permitted.ts";
import { NOT_FOUND, SessionServiceError } from "./service-errors.ts";

/** One agent's follow-ups, or with null those the caller asked for. */
type FollowUpScope = {
  agentId: string | null;
  /** Of the agent, those the caller asked for alone: it need not be theirs to see. */
  own?: boolean;
  /**
   * Those of one session, which the asker was found to read. `viewer` is who
   * they were to it, so the agent itself need not be theirs to see.
   */
  session?: { id: SessionId; viewer: ConversationViewer } | undefined;
};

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

/** What someone may not see answers as what is not there. */
const asNotFound = (error: unknown): never => {
  throw error instanceof SessionServiceError && error.code === "FORBIDDEN"
    ? NOT_FOUND()
    : error;
};

const iso = (ms: number) => new Date(ms).toISOString();

function itemOf(row: FollowUpListed): FollowUpItem {
  return {
    id: row.id,
    state: row.state,
    end_reason: row.endReason && apiName(row.endReason),
    due_at: iso(row.dueAt),
    created_at: iso(row.createdAt),
    ended_at: row.endedAt === null ? null : iso(row.endedAt),
    held_at: row.heldAt === null ? null : iso(row.heldAt),
    ...(row.workStopped ? { work_stopped: true as const } : {}),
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
    // One a restart ended has its note yet, for whoever sets it again. One
    // that ended as its stopped work closed says what was to be looked at.
    note:
      row.endedAt === null || row.endReason === "work_closed" ? row.note : null,
    // Stays for a console older than this server.
    withheld: false,
  };
}

/**
 * The follow-ups an agent's turns set, from the console. Whoever sees the
 * agent, its managers alike, reads and counts those in the conversations
 * conversation.view gives them. Cancelling is for those with
 * `routine.pause` on the agent and for the person who asked; one the list
 * would not show them is 404 to them. Who asked need not see the agent, which
 * is its managing team's: theirs is theirs while they may see where it is,
 * which one it would not wake for may not.
 */
export function createConversationFollowUpService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  store: Pick<
    FollowUpStore,
    "find" | "page" | "counts" | "agentIdsAskedBy" | "cancelAudited"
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
    }).catch(asNotFound);
    await standingAgent(caller, agentId);
  }

  /** 404 once the agent is deleted, for whoever asked it for something too. */
  async function standingAgent(caller: Caller, agentId: string) {
    if ((await agents.get(caller.ownerId, agentId)) === null) {
      throw NOT_FOUND();
    }
  }

  const isInside = (caller: Caller, agentId: string) =>
    wouldAllow(authorization, caller, "conversation_turn.read", {
      kind: "agent",
      id: agentId,
    });

  /** The agents the caller asked for a follow-up of and may read. */
  async function askedAgents(caller: Caller): Promise<string[]> {
    const read: string[] = [];
    for (const id of await store.agentIdsAskedBy(
      caller.ownerId,
      watchReaderOf(caller),
    )) {
      const agent = { kind: "agent", id } as const;
      if (await wouldAllow(authorization, caller, "agent.read", agent)) {
        read.push(id);
      }
    }
    return read;
  }

  type Page = Pick<FollowUpPageInput, "state" | "cursor" | "limit">;

  /**
   * An agent's follow-ups the caller may see, of one session when named; or
   * with no agent, those the caller asked for of the agents they read. Each
   * comes with where it stands in the list.
   */
  async function rowsFor(
    caller: Caller,
    { agentId, session, own = agentId === null }: FollowUpScope,
    page: Page,
  ) {
    const person = watchReaderOf(caller);
    if (agentId !== null && !session && !own) await seenAgent(caller, agentId);
    const agentIds = agentId === null ? await askedAgents(caller) : [agentId];
    const seen = {
      workspaceId: caller.ownerId,
      agentIds,
      viewer:
        session?.viewer ??
        (await conversationViewerFor(authorization, caller, agentIds)),
      askedBy: own ? person : undefined,
      sessionId: session?.id,
    };
    return {
      rows: await store.page({ ...page, ...seen }),
      ...(await store.counts(seen)),
    };
  }

  return {
    isInside,

    /** The same lines, for a list that holds more than one kind. */
    async rows(caller: Caller, scope: FollowUpScope, page: Page) {
      const { rows, ...counts } = await rowsFor(caller, scope, page);
      return {
        ...counts,
        rows: rows.map(({ row, ...at }) => {
          const { withheld: _, ...follow_up } = itemOf(row);
          return {
            ...at,
            row: {
              agent_id: row.agentId as AgentId,
              session_id: row.sessionId,
              follow_up,
            },
          };
        }),
      };
    },

    async list(
      caller: Caller,
      rawAgentId: string,
      { state, cursor, limit }: ListFollowUpsQuery,
      { own = false } = {},
    ): Promise<ListFollowUpsResponse> {
      const { rows, open } = await rowsFor(
        caller,
        { agentId: rawAgentId.toLowerCase(), own },
        { state: state ?? null, cursor, limit: limit + 1 },
      );
      const page = rows.slice(0, limit);
      return {
        items: page.map(({ row }) => itemOf(row)),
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
      const person = watchReaderOf(caller);
      const row = await store.find(caller.ownerId, followUpId);
      const asker =
        row !== null &&
        row.agentId.toLowerCase() === agentId &&
        row.askedBy.kind === "user" &&
        row.askedBy.id.toLowerCase() === person.toLowerCase();
      await (asker ? standingAgent : seenAgent)(caller, agentId);
      if (row === null || row.agentId.toLowerCase() !== agentId) {
        throw NOT_FOUND();
      }
      // A line the list would not show this person is not theirs to end.
      await requirePermitted(authorization, caller, "conversation.view", {
        kind: "conversation",
        id: row.conversationId,
      }).catch(asNotFound);
      if (!asker) {
        await requirePermitted(authorization, caller, "routine.pause", {
          kind: "agent",
          id: agentId,
        });
      }
      const result = await store.cancelAudited(
        {
          workspaceId: caller.ownerId,
          id: row.id,
          userId: person,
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
