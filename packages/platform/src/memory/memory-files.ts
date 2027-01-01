import {
  type AgentId,
  type ConversationMemoryFile,
  type DeleteMemoryFileLinesRequest,
  type DeleteMemoryFileLinesResponse,
  type DeleteMemoryFilesRequest,
  type DeleteMemoryFilesResponse,
  type EditMemoryFileRequest,
  type EditMemoryFileResponse,
  type ListConversationMemoryResponse,
  type ListMemoryFilesQuery,
  type ListMemoryFilesResponse,
  type ListMemoryUnplacedFilesResponse,
  MEMORY_FILE_CHANGED,
  MEMORY_TEAM_CHANGED,
  type MemoryChannel,
  type MemoryDocumentId,
  type MemoryEditRefusal,
  type MemoryFileChangeResponse,
  type MemoryFileResponse,
  type MemoryUnplacedFileResponse,
  type MoveMemoryFilesBackRequest,
  type MoveMemoryFilesBackResponse,
  type MoveMemoryFilesRequest,
  type MoveMemoryFilesResponse,
  type PreviewMemoryFilesRequest,
  type PreviewMemoryFilesResponse,
  type RevertMemoryFileRequest,
  type UserId,
  type WorkspaceId,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  type Principal,
  requirePermitted,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import type { AgentStore } from "../agents/ports/agent-store.ts";
import { maskFileSecrets } from "../text-checks.ts";
import { hasFrontMatter } from "./delete-lines.ts";
import { checkMemoryFile } from "./harvest-checks.ts";
import type { MemoryHeldReader } from "./memory-refusal-list.ts";
import type { MemoryReaders } from "./ports/memory-readers.ts";

/**
 * A person who reads an agent's memory files, and changes them: all they may
 * read. Who manages the agent has everyone's folder, those of teams and
 * private channels they are among the readers of, and what is in no folder;
 * anyone else who talks with the agent has their own folder, and what is in
 * none from their one-to-one conversations.
 */
export type MemoryFileReader = MemoryHeldReader & {
  principal: Principal;
  userId: UserId;
  workspaceId: WorkspaceId;
  agentId: AgentId;
  manages: boolean;
};

export type MemoryFileEdit =
  | { outcome: "written"; revision: number }
  | { outcome: "not_found" }
  | { outcome: "changed" }
  | { outcome: "refused"; reason: MemoryEditRefusal };

/**
 * An agent's memory files. One the reader may not read is not there to them,
 * by name or by count, and neither is its folder.
 */
export interface MemoryFileStore {
  list(
    reader: MemoryFileReader,
    query: ListMemoryFilesQuery,
  ): Promise<ListMemoryFilesResponse>;
  read(
    reader: MemoryFileReader,
    documentId: MemoryDocumentId,
  ): Promise<MemoryFileResponse | null>;
  /**
   * What the change that made `revision` made of the text. Null where a text
   * on either side was erased or is from before the file came to its folder:
   * it is then as one that never was.
   */
  change(
    reader: MemoryFileReader,
    documentId: MemoryDocumentId,
    revision: number,
  ): Promise<Omit<
    MemoryFileChangeResponse,
    "document_id" | "before_has_secret"
  > | null>;
  /** The files in no folder. */
  unplaced(
    reader: MemoryFileReader,
  ): Promise<ListMemoryUnplacedFilesResponse["files"]>;
  readUnplaced(
    reader: MemoryFileReader,
    documentId: MemoryDocumentId,
  ): Promise<MemoryUnplacedFileResponse | null>;
  /** The agents the sessions ran for. */
  agentsOf(
    workspaceId: string,
    sessionIds: readonly string[],
  ): Promise<string[]>;
  /**
   * The files one of the sessions wrote or changed, in a folder or none, but
   * the index an agent wrote: every conversation did.
   */
  writtenIn(
    reader: MemoryFileReader,
    sessionIds: readonly string[],
  ): Promise<ConversationMemoryFile[]>;
  /** The text of the revision shown is the file's no more once `edit` is done. */
  edit(
    reader: MemoryFileReader,
    documentId: MemoryDocumentId,
    input: EditMemoryFileRequest,
  ): Promise<MemoryFileEdit>;
  /**
   * Writes the text from before the change that made the revision `change`, as
   * the file's next. A session that has the file does not write back what it
   * took out. One `change` answers null for is not found.
   */
  revert(
    reader: MemoryFileReader,
    documentId: MemoryDocumentId,
    change: number,
    input: RevertMemoryFileRequest,
  ): Promise<MemoryFileEdit>;
  /**
   * Writes the file without the lines and erases every other revision's text,
   * with one deletion record, in one transaction. A file nothing is left of is
   * deleted: its `revision` is null.
   */
  deleteLines(
    reader: MemoryFileReader,
    documentId: MemoryDocumentId,
    input: DeleteMemoryFileLinesRequest,
  ): Promise<
    | Exclude<MemoryFileEdit, { outcome: "written" }>
    | { outcome: "written"; revision: number | null }
  >;
  preview(
    reader: MemoryFileReader,
    documentIds: PreviewMemoryFilesRequest["document_ids"],
    membersAlone: MemoryReaders["membersAlone"],
  ): Promise<PreviewMemoryFilesResponse>;
  /** Null when `to` names a team that does not manage the agent now. */
  move(
    reader: MemoryFileReader,
    to: MoveMemoryFilesRequest["to"],
    files: MoveMemoryFilesRequest["files"],
  ): Promise<MoveMemoryFilesResponse | null>;
  /** Puts files back where those moves took them from, untouched since. */
  moveBack(
    reader: MemoryFileReader,
    receiptIds: MoveMemoryFilesBackRequest["receipt_ids"],
  ): Promise<MoveMemoryFilesBackResponse>;
  /**
   * Deletes files with every revision, their receipts and one deletion
   * record in one transaction: a record that cannot be written is a 503 and
   * nothing is deleted.
   */
  delete(
    reader: MemoryFileReader,
    files: DeleteMemoryFilesRequest["files"],
  ): Promise<DeleteMemoryFilesResponse["files"]>;
}

const CHANGED = () =>
  new SessionServiceError(
    "REVISION_CONFLICT",
    "The file was written since it was read; read it again",
    undefined,
    { reason_code: MEMORY_FILE_CHANGED },
  );

const EDIT_REFUSALS: Record<MemoryEditRefusal, string> = {
  secret: "The text holds what looks like a secret, so it is not saved",
  size: "The text is empty or too long for a memory file",
  folder_size: "The folder has no room for the text",
  check_failed: "The text could not be checked, so it is not saved",
  no_such_line: "That is no line of the file's text",
  head: "The name and description at the top must sit between two --- lines",
};

const REFUSED = (reason: MemoryEditRefusal, lines?: readonly number[]) =>
  new SessionServiceError(
    "BAD_REQUEST",
    lines === undefined
      ? EDIT_REFUSALS[reason]
      : `${EDIT_REFUSALS[reason]}: see line ${lines.join(", ")}`,
    undefined,
    { reason_code: reason, ...(lines !== undefined && { lines }) },
  );

/**
 * Why a text a person writes is not saved. What reads as an instruction is
 * held back when a session wrote it; a person who writes it has read it.
 */
function refusalOf(
  body: string,
): { reason: MemoryEditRefusal; lines?: readonly number[] } | null {
  const verdict = checkMemoryFile({ path: "file.md", body });
  if (verdict.kind !== "refused") return null;
  const { reason, lines } = verdict;
  return {
    reason: reason === "secret" || reason === "size" ? reason : "check_failed",
    ...(lines !== undefined && { lines }),
  };
}

const written = <R extends { outcome: string }>(
  result: R,
): Extract<R, { outcome: "written" }> => {
  if (result.outcome === "not_found") throw NOT_FOUND();
  if (result.outcome === "changed") throw CHANGED();
  if (result.outcome === "refused") {
    throw REFUSED((result as unknown as { reason: MemoryEditRefusal }).reason);
  }
  return result as Extract<R, { outcome: "written" }>;
};

/** A person's reading, moving, editing and deleting of memory files, never a key's. */
export function createMemoryFileService(deps: {
  authorization: AuthorizationPolicy;
  agents: Pick<AgentStore, "get">;
  store: MemoryFileStore;
  readers: MemoryReaders;
}) {
  const { authorization, store } = deps;
  const readerOf = async (
    caller: Caller,
    agentId: string,
  ): Promise<MemoryFileReader> => {
    const userId = caller.actor?.userId ?? null;
    const agent = { kind: "agent", id: agentId } as const;
    if (userId === null || (caller.actor?.apiKeyId ?? null) !== null) {
      // The policy refuses every key, and records it.
      await requirePermitted(authorization, caller, "agent.manage", agent);
      throw new SessionServiceError(
        "FORBIDDEN",
        "Only a person reads an agent's memory files",
      );
    }
    const held = await deps.readers.viewerFor(caller);
    const manages = await wouldAllow(
      authorization,
      caller,
      "agent.manage",
      agent,
    );
    if (manages) {
      await requirePermitted(authorization, caller, "agent.manage", agent);
    } else {
      const id = await deps.readers.dmConversation({
        workspaceId: caller.ownerId,
        agentId,
        personUserId: userId,
      });
      if (id !== null) {
        await requirePermitted(authorization, caller, "conversation.view", {
          kind: "conversation",
          id,
        });
      } else if (!held.viewer.agentIds?.includes(agentId.toLowerCase())) {
        await requirePermitted(authorization, caller, "agent.read", agent);
      }
    }
    // A manager is allowed whatever the id names.
    if ((await deps.agents.get(caller.ownerId, agentId)) === null) {
      throw NOT_FOUND();
    }
    return {
      principal: caller,
      userId: userId as UserId,
      workspaceId: caller.ownerId as WorkspaceId,
      agentId: agentId as AgentId,
      manages,
      ...held,
    };
  };

  /**
   * The same with each channel's name as Slack has it. The reader is in every
   * private channel they are told of, so none is a name they may not read.
   */
  const named = async <T>(reader: MemoryFileReader, value: T): Promise<T> => {
    const found = new Map<string, Promise<string | null>>();
    const nameOf = (channelId: string) => {
      let name = found.get(channelId);
      if (name === undefined) {
        name = deps.readers
          .channelNamed({
            workspaceId: reader.workspaceId,
            agentId: reader.agentId,
            channelId,
            viewerUserId: reader.userId,
          })
          .then((channel) => channel?.name ?? null)
          .catch(() => null);
        found.set(channelId, name);
      }
      return name;
    };
    const walk = async (at: unknown): Promise<unknown> => {
      if (Array.isArray(at)) return Promise.all(at.map(walk));
      if (typeof at !== "object" || at === null) return at;
      const entries = await Promise.all(
        Object.entries(at).map(async ([key, held]) => {
          if (key !== "channel" || held === null) {
            return [key, await walk(held)] as const;
          }
          const channel = held as MemoryChannel;
          const name = (await nameOf(channel.channel_id)) ?? channel.name;
          return [key, { ...channel, name }] as const;
        }),
      );
      return Object.fromEntries(entries);
    };
    return (await walk(value)) as T;
  };

  return {
    async listMemoryFiles(
      caller: Caller,
      agentId: string,
      query: ListMemoryFilesQuery,
    ): Promise<ListMemoryFilesResponse> {
      const reader = await readerOf(caller, agentId);
      return named(reader, await store.list(reader, query));
    },

    async getMemoryFile(
      caller: Caller,
      agentId: string,
      documentId: MemoryDocumentId,
    ): Promise<MemoryFileResponse> {
      const reader = await readerOf(caller, agentId);
      const file = await store.read(reader, documentId);
      if (file === null) throw NOT_FOUND();
      return named(reader, file);
    },

    /** The texts as they stand, but for the secrets in them. */
    async getMemoryFileChange(
      caller: Caller,
      agentId: string,
      documentId: MemoryDocumentId,
      revision: number,
    ): Promise<MemoryFileChangeResponse> {
      const reader = await readerOf(caller, agentId);
      const made = await store.change(reader, documentId, revision);
      if (made === null) throw NOT_FOUND();
      const [before, after, current] = await maskFileSecrets([
        made.before,
        made.after,
        made.current ?? "",
      ]);
      return {
        document_id: documentId,
        revision: made.revision,
        before: before as string,
        after: after as string,
        current: made.current === null ? null : (current as string),
        before_has_secret: refusalOf(made.before)?.reason === "secret",
      };
    },

    async revertMemoryFile(
      caller: Caller,
      agentId: string,
      documentId: MemoryDocumentId,
      change: number,
      body: () => Promise<RevertMemoryFileRequest>,
    ): Promise<EditMemoryFileResponse> {
      const reader = await readerOf(caller, agentId);
      const input = await body();
      const made = await store.change(reader, documentId, change);
      if (made === null) throw NOT_FOUND();
      // What counts as a secret may have grown since it was written.
      const refused = refusalOf(made.before);
      if (refused !== null) throw REFUSED(refused.reason);
      const { revision } = written(
        await store.revert(reader, documentId, change, input),
      );
      return { document_id: documentId, revision };
    },

    async listMemoryUnplacedFiles(
      caller: Caller,
      agentId: string,
    ): Promise<ListMemoryUnplacedFilesResponse> {
      return { files: await store.unplaced(await readerOf(caller, agentId)) };
    },

    /**
     * What the conversation's sessions wrote, of any agent. A conversation the
     * caller may not see, and an agent they may not use, add nothing and say
     * nothing.
     */
    async listConversationMemory(
      caller: Caller,
      conversation: string,
    ): Promise<ListConversationMemoryResponse> {
      const sessionIds = await deps.readers.sessionsSeen(caller, conversation);
      const files: ConversationMemoryFile[] = [];
      for (const agentId of await store.agentsOf(caller.ownerId, sessionIds)) {
        const reader = await readerOf(caller, agentId).catch((error) => {
          if (
            error instanceof SessionServiceError &&
            (error.code === "FORBIDDEN" || error.code === "NOT_FOUND")
          ) {
            return null;
          }
          throw error;
        });
        if (reader !== null) {
          files.push(...(await store.writtenIn(reader, sessionIds)));
        }
      }
      files.sort((a, b) => b.written_at.localeCompare(a.written_at));
      return { files, may_be_incomplete: true };
    },

    async getMemoryUnplacedFile(
      caller: Caller,
      agentId: string,
      documentId: MemoryDocumentId,
    ): Promise<MemoryUnplacedFileResponse> {
      const file = await store.readUnplaced(
        await readerOf(caller, agentId),
        documentId,
      );
      if (file === null) throw NOT_FOUND();
      return file;
    },

    async editMemoryFile(
      caller: Caller,
      agentId: string,
      documentId: MemoryDocumentId,
      body: () => Promise<EditMemoryFileRequest>,
    ): Promise<EditMemoryFileResponse> {
      const reader = await readerOf(caller, agentId);
      const input = await body();
      const refused = refusalOf(input.body);
      if (refused !== null) throw REFUSED(refused.reason, refused.lines);
      if (!hasFrontMatter(input.body)) {
        const held = await store.read(reader, documentId);
        // One written since is told as that, by `edit`.
        if (held?.revision === input.revision && hasFrontMatter(held.body)) {
          throw REFUSED("head");
        }
      }
      const { revision } = written(await store.edit(reader, documentId, input));
      return { document_id: documentId, revision };
    },

    async deleteMemoryFileLines(
      caller: Caller,
      agentId: string,
      documentId: MemoryDocumentId,
      body: () => Promise<DeleteMemoryFileLinesRequest>,
    ): Promise<DeleteMemoryFileLinesResponse> {
      const reader = await readerOf(caller, agentId);
      const { revision } = written(
        await store.deleteLines(reader, documentId, await body()),
      );
      return { document_id: documentId, revision };
    },

    async previewMemoryFiles(
      caller: Caller,
      agentId: string,
      body: () => Promise<PreviewMemoryFilesRequest>,
    ): Promise<PreviewMemoryFilesResponse> {
      const reader = await readerOf(caller, agentId);
      const { document_ids } = await body();
      return named(
        reader,
        await store.preview(reader, document_ids, deps.readers.membersAlone),
      );
    },

    async moveMemoryFiles(
      caller: Caller,
      agentId: string,
      body: () => Promise<MoveMemoryFilesRequest>,
    ): Promise<MoveMemoryFilesResponse> {
      const reader = await readerOf(caller, agentId);
      const { to, files } = await body();
      const moved = await store.move(reader, to, files);
      if (moved === null) {
        throw new SessionServiceError(
          "REVISION_CONFLICT",
          "That team does not manage the agent now; read who hears the folder again",
          undefined,
          { reason_code: MEMORY_TEAM_CHANGED },
        );
      }
      return named(reader, moved);
    },

    async moveMemoryFilesBack(
      caller: Caller,
      agentId: string,
      body: () => Promise<MoveMemoryFilesBackRequest>,
    ): Promise<MoveMemoryFilesBackResponse> {
      const reader = await readerOf(caller, agentId);
      const { receipt_ids } = await body();
      return named(reader, await store.moveBack(reader, receipt_ids));
    },

    async deleteMemoryFiles(
      caller: Caller,
      agentId: string,
      body: () => Promise<DeleteMemoryFilesRequest>,
    ): Promise<DeleteMemoryFilesResponse> {
      const reader = await readerOf(caller, agentId);
      return { files: await store.delete(reader, (await body()).files) };
    },
  };
}

export type MemoryFileService = ReturnType<typeof createMemoryFileService>;
