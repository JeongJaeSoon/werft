import type {
  AgentId,
  EraseMemoryRevisionResponse,
  ListMemoryHarvestRefusalsQuery,
  ListMemoryHarvestRefusalsResponse,
  ListMemoryHeldRevisionsQuery,
  ListMemoryHeldRevisionsResponse,
  MemoryDocumentId,
  MemoryHeldRevisionResponse,
  MemoryIndexResponse,
  UserId,
  WorkspaceId,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  type Principal,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import { viewerFor } from "../sessions/index.ts";
import type { SessionViewer } from "../sessions/ports/session-share-store.ts";

/** What erasing an earlier revision's text came to. */
export type MemoryRevisionErasure =
  | {
      outcome: "erased";
      erasedAt: Date;
      /** Null for a revision erased again after a restore. */
      erasedBy: { id: UserId; name: string } | null;
    }
  | { outcome: "not_found" }
  | { outcome: "current" };

/** Whose held revisions, and who reads them. */
export type MemoryHeldReader = {
  workspaceId: string;
  agentId: string;
  viewer: SessionViewer;
};

/**
 * An agent's harvest refusals and held revisions, for its managers: a refusal
 * never with its body or hash, a held revision's body one at a time. Managing
 * the agent does not open a folder: what is in a person's, a team's or a
 * private channel's is there for those it is for alone.
 */
export interface MemoryRefusalListStore {
  /**
   * Newest `last_at` first. A cursor the store did not mint throws
   * InvalidCursorError.
   */
  page(
    input: MemoryHeldReader & { cursor: string | undefined; limit: number },
  ): Promise<{
    items: ListMemoryHarvestRefusalsResponse["items"];
    nextCursor: string | null;
  }>;
  /**
   * Newest first, as `page` pages. A session the viewer may not see is not
   * named, nor its turn.
   */
  heldPage(
    input: MemoryHeldReader & { cursor: string | undefined; limit: number },
  ): Promise<{
    items: ListMemoryHeldRevisionsResponse["items"];
    nextCursor: string | null;
  }>;
  /** Null when the agent's folder holds no such revision apart. */
  held(
    input: MemoryHeldReader & { documentId: string; revision: number },
  ): Promise<MemoryHeldRevisionResponse | null>;
  /** The size of the agent's own index file; null when there is none. */
  index(input: {
    workspaceId: string;
    agentId: string;
  }): Promise<MemoryIndexResponse["index"]>;
  /**
   * Overwrites an earlier revision's text for good, with its receipt and its
   * deletion record, in one transaction: a record that cannot be written is
   * a 503 and nothing is erased. One already erased is answered with its
   * first erasure, and no second receipt is written.
   */
  erase(input: {
    principal: Principal;
    viewer: SessionViewer;
    workspaceId: WorkspaceId;
    agentId: AgentId;
    documentId: MemoryDocumentId;
    revision: number;
    erasedBy: UserId;
  }): Promise<MemoryRevisionErasure>;
}

type ManagerDeps = {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
};

/** Refuses whoever does not manage the agent, and a key. */
async function manages(
  { authorization, agents }: ManagerDeps,
  caller: Caller,
  agentId: string,
) {
  await requirePermitted(authorization, caller, "agent.manage", {
    kind: "agent",
    id: agentId,
  });
  // A manager is allowed whatever the id names; a deleted agent's rows
  // are not listed either.
  if ((await agents.get(caller.ownerId, agentId)) === null) {
    throw NOT_FOUND();
  }
}

/** Who reads an agent's memory in the console, once they may. */
export async function memoryManager(
  deps: ManagerDeps,
  caller: Caller,
  agentId: string,
): Promise<MemoryHeldReader> {
  await manages(deps, caller, agentId);
  return {
    workspaceId: caller.ownerId,
    agentId,
    ...(await viewerFor(deps.authorization, caller)),
  };
}

/**
 * Who reads what a harvest left out of an agent's memory folder: whoever
 * manages the agent (managers and the agent's own managers), never a key.
 */
export function createMemoryRefusalListService(
  deps: ManagerDeps & { store: MemoryRefusalListStore },
) {
  const { store } = deps;
  return {
    async listMemoryHarvestRefusals(
      caller: Caller,
      agentId: string,
      query: ListMemoryHarvestRefusalsQuery,
    ): Promise<ListMemoryHarvestRefusalsResponse> {
      const page = await store.page({
        ...(await memoryManager(deps, caller, agentId)),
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
      const page = await store.heldPage({
        ...(await memoryManager(deps, caller, agentId)),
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
      const held = await store.held({
        ...(await memoryManager(deps, caller, agentId)),
        documentId,
        revision,
      });
      if (held === null) throw NOT_FOUND();
      return held;
    },

    /**
     * Erases the text of a revision that is not the file's current one: the
     * revision keeps its place, and says who erased it and when.
     */
    async eraseMemoryRevision(
      caller: Caller,
      agentId: string,
      documentId: string,
      revision: number,
    ): Promise<EraseMemoryRevisionResponse> {
      const { viewer } = await memoryManager(deps, caller, agentId);
      const userId = caller.actor?.userId ?? null;
      // The policy refuses a key already; the erasure names a person.
      if (userId === null || (caller.actor?.apiKeyId ?? null) !== null) {
        throw new SessionServiceError(
          "FORBIDDEN",
          "Only a person erases a memory revision",
        );
      }
      const erased = await store.erase({
        principal: caller,
        viewer,
        workspaceId: caller.ownerId as WorkspaceId,
        agentId: agentId as AgentId,
        documentId: documentId as MemoryDocumentId,
        revision,
        erasedBy: userId as UserId,
      });
      if (erased.outcome === "not_found") throw NOT_FOUND();
      if (erased.outcome === "current") {
        throw new SessionServiceError(
          "MEMORY_REVISION_CURRENT",
          "This is the file's current revision; only an earlier revision's text can be erased",
        );
      }
      return {
        document_id: documentId,
        revision,
        erased_at: erased.erasedAt.toISOString(),
        erased_by: erased.erasedBy,
      };
    },

    async getMemoryIndex(
      caller: Caller,
      agentId: string,
    ): Promise<MemoryIndexResponse> {
      await manages(deps, caller, agentId);
      return {
        index: await store.index({ workspaceId: caller.ownerId, agentId }),
      };
    },
  };
}

export type MemoryRefusalListService = ReturnType<
  typeof createMemoryRefusalListService
>;
