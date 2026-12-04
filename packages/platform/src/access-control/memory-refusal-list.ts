import type {
  ListMemoryHarvestRefusalsQuery,
  ListMemoryHarvestRefusalsResponse,
  ListMemoryHeldRevisionsQuery,
  ListMemoryHeldRevisionsResponse,
  MemoryHeldRevisionResponse,
  MemoryIndexResponse,
} from "@werft-ai/contracts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import type { AuthorizationPolicy, Caller } from "./policy.ts";
import { requirePermitted } from "./require-permitted.ts";
import { NOT_FOUND } from "./service-errors.ts";

/**
 * An agent's harvest refusals and held revisions, for its admins: a refusal
 * never with its body or hash, a held revision's body one at a time.
 */
export interface MemoryRefusalListStore {
  /**
   * Newest `last_at` first. A cursor the store did not mint throws
   * InvalidCursorError.
   */
  page(input: {
    workspaceId: string;
    agentId: string;
    cursor: string | undefined;
    limit: number;
  }): Promise<{
    items: ListMemoryHarvestRefusalsResponse["items"];
    nextCursor: string | null;
  }>;
  /** Newest first, as `page` pages. */
  heldPage(input: {
    workspaceId: string;
    agentId: string;
    cursor: string | undefined;
    limit: number;
  }): Promise<{
    items: ListMemoryHeldRevisionsResponse["items"];
    nextCursor: string | null;
  }>;
  /** Null when the agent's folder holds no such revision apart. */
  held(input: {
    workspaceId: string;
    agentId: string;
    documentId: string;
    revision: number;
  }): Promise<MemoryHeldRevisionResponse | null>;
  /** The folder's index file as it stands; null when there is none. */
  index(input: {
    workspaceId: string;
    agentId: string;
  }): Promise<MemoryIndexResponse["index"]>;
}

/**
 * Who reads what a harvest left out of an agent's memory folder: whoever
 * manages the agent (admins and the agent's own admins), never a key.
 */
export function createMemoryRefusalListService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  store: MemoryRefusalListStore;
}) {
  const { authorization, agents, store } = deps;
  const manages = async (caller: Caller, agentId: string) => {
    await requirePermitted(authorization, caller, "agent.manage", {
      kind: "agent",
      id: agentId,
    });
    // A manager is allowed whatever the id names; a deleted agent's rows
    // are not listed either.
    if ((await agents.get(caller.ownerId, agentId)) === null) {
      throw NOT_FOUND();
    }
  };
  return {
    async listMemoryHarvestRefusals(
      caller: Caller,
      agentId: string,
      query: ListMemoryHarvestRefusalsQuery,
    ): Promise<ListMemoryHarvestRefusalsResponse> {
      await manages(caller, agentId);
      const page = await store.page({
        workspaceId: caller.ownerId,
        agentId,
        cursor: query.cursor,
        limit: query.limit,
      });
      return { items: page.items, next_cursor: page.nextCursor };
    },

    async listMemoryHeldRevisions(
      caller: Caller,
      agentId: string,
      query: ListMemoryHeldRevisionsQuery,
    ): Promise<ListMemoryHeldRevisionsResponse> {
      await manages(caller, agentId);
      const page = await store.heldPage({
        workspaceId: caller.ownerId,
        agentId,
        cursor: query.cursor,
        limit: query.limit,
      });
      return { items: page.items, next_cursor: page.nextCursor };
    },

    async getMemoryHeldRevision(
      caller: Caller,
      agentId: string,
      documentId: string,
      revision: number,
    ): Promise<MemoryHeldRevisionResponse> {
      await manages(caller, agentId);
      const held = await store.held({
        workspaceId: caller.ownerId,
        agentId,
        documentId,
        revision,
      });
      if (held === null) throw NOT_FOUND();
      return held;
    },

    async getMemoryIndex(
      caller: Caller,
      agentId: string,
    ): Promise<MemoryIndexResponse> {
      await manages(caller, agentId);
      return {
        index: await store.index({ workspaceId: caller.ownerId, agentId }),
      };
    },
  };
}

export type MemoryRefusalListService = ReturnType<
  typeof createMemoryRefusalListService
>;
