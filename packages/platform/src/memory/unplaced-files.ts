import {
  type AgentId,
  type DeleteMemoryUnplacedFilesRequest,
  type DeleteMemoryUnplacedFilesResponse,
  type ListMemoryUnplacedFilesResponse,
  MEMORY_TEAM_CHANGED,
  type MemoryDocumentId,
  type MemoryUnplacedFileResponse,
  type MoveMemoryFilesBackRequest,
  type MoveMemoryFilesBackResponse,
  type MoveMemoryUnplacedFilesRequest,
  type MoveMemoryUnplacedFilesResponse,
  type PreviewMemoryUnplacedFilesRequest,
  type PreviewMemoryUnplacedFilesResponse,
  type UserId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  type Principal,
  SessionServiceError,
} from "../access-control/index.ts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import { type MemoryHeldReader, memoryManager } from "./memory-refusal-list.ts";

/** A person who manages the agent, changing where its old files are. */
export type MemoryMover = {
  principal: Principal;
  userId: UserId;
  workspaceId: WorkspaceId;
  agentId: AgentId;
  viewer: MemoryHeldReader["viewer"];
};

/**
 * An agent's memory files that are in no folder, for those who manage it. A
 * file is one of them to `viewer` only when they may see every place it is
 * recorded to be from now; any other is not there, by name or by count.
 */
export interface MemoryUnplacedStore {
  list(
    reader: MemoryHeldReader,
  ): Promise<ListMemoryUnplacedFilesResponse["files"]>;
  read(
    reader: MemoryHeldReader,
    documentId: MemoryDocumentId,
  ): Promise<MemoryUnplacedFileResponse | null>;
  preview(
    reader: MemoryHeldReader,
    documentIds: PreviewMemoryUnplacedFilesRequest["document_ids"],
  ): Promise<PreviewMemoryUnplacedFilesResponse>;
  /** Null when `to` names a team that does not manage the agent now. */
  move(
    mover: MemoryMover,
    to: MoveMemoryUnplacedFilesRequest["to"],
    files: MoveMemoryUnplacedFilesRequest["files"],
  ): Promise<MoveMemoryUnplacedFilesResponse["files"] | null>;
  /** Takes files out of the folder those moves put them in, untouched since. */
  moveBack(
    mover: MemoryMover,
    receiptIds: MoveMemoryFilesBackRequest["receipt_ids"],
  ): Promise<MoveMemoryFilesBackResponse["files"]>;
  /**
   * Deletes files with every revision, their receipts and one deletion
   * record in one transaction: a record that cannot be written is a 503 and
   * nothing is deleted.
   */
  delete(
    mover: MemoryMover,
    files: DeleteMemoryUnplacedFilesRequest["files"],
  ): Promise<DeleteMemoryUnplacedFilesResponse["files"]>;
}

/** Whoever manages the agent (admins and the agent's own admins), never a key. */
export function createMemoryUnplacedService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  store: MemoryUnplacedStore;
}) {
  const { store } = deps;
  const reader = (caller: Caller, agentId: string) =>
    memoryManager(deps, caller, agentId);
  const mover = async (
    caller: Caller,
    agentId: string,
  ): Promise<MemoryMover> => {
    const { viewer } = await reader(caller, agentId);
    const userId = caller.actor?.userId ?? null;
    // The policy refuses a key already; what is moved is a person's to answer for.
    if (userId === null || (caller.actor?.apiKeyId ?? null) !== null) {
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a person moves or deletes an agent's memory files",
      );
    }
    return {
      principal: caller,
      userId: userId as UserId,
      workspaceId: caller.ownerId as WorkspaceId,
      agentId: agentId as AgentId,
      viewer,
    };
  };
  return {
    async listMemoryUnplacedFiles(
      caller: Caller,
      agentId: string,
    ): Promise<ListMemoryUnplacedFilesResponse> {
      return { files: await store.list(await reader(caller, agentId)) };
    },

    async getMemoryUnplacedFile(
      caller: Caller,
      agentId: string,
      documentId: MemoryDocumentId,
    ): Promise<MemoryUnplacedFileResponse> {
      const file = await store.read(await reader(caller, agentId), documentId);
      if (file === null) throw NOT_FOUND();
      return file;
    },

    async previewMemoryUnplacedFiles(
      caller: Caller,
      agentId: string,
      body: () => Promise<PreviewMemoryUnplacedFilesRequest>,
    ): Promise<PreviewMemoryUnplacedFilesResponse> {
      const who = await reader(caller, agentId);
      return store.preview(who, (await body()).document_ids);
    },

    async moveMemoryUnplacedFiles(
      caller: Caller,
      agentId: string,
      body: () => Promise<MoveMemoryUnplacedFilesRequest>,
    ): Promise<MoveMemoryUnplacedFilesResponse> {
      const who = await mover(caller, agentId);
      const { to, files } = await body();
      const moved = await store.move(who, to, files);
      if (moved === null) {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "That team does not manage the agent now; read who hears the folder again",
          undefined,
          { reason_code: MEMORY_TEAM_CHANGED },
        );
      }
      return { files: moved };
    },

    async moveMemoryFilesBack(
      caller: Caller,
      agentId: string,
      body: () => Promise<MoveMemoryFilesBackRequest>,
    ): Promise<MoveMemoryFilesBackResponse> {
      const who = await mover(caller, agentId);
      return { files: await store.moveBack(who, (await body()).receipt_ids) };
    },

    async deleteMemoryUnplacedFiles(
      caller: Caller,
      agentId: string,
      body: () => Promise<DeleteMemoryUnplacedFilesRequest>,
    ): Promise<DeleteMemoryUnplacedFilesResponse> {
      const who = await mover(caller, agentId);
      return { files: await store.delete(who, (await body()).files) };
    },
  };
}

export type MemoryUnplacedService = ReturnType<
  typeof createMemoryUnplacedService
>;
