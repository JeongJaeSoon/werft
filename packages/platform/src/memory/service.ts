import { createHash } from "node:crypto";
import type {
  AttemptId,
  ConversationTurnId,
  ConversationTurnScope,
  MemoryDropped,
  SessionId,
} from "@werft-ai/contracts";
import { breathe } from "@werft-ai/system";
import type { SessionPlaceReaders } from "../sessions/ports/session-place-readers.ts";
import { maskFileSecrets } from "../text-checks.ts";
import { memoryIndexOf } from "./folder-index.ts";
import { checkMemoryFile } from "./harvest-checks.ts";
import {
  type HeldMemoryFolder,
  MEMORY_FOLDER_DIRECTORIES,
  type MemoryFolderDirectory,
} from "./memory-folders.ts";
import type {
  CheckedMemoryFile,
  MemoryActionResult,
  MemoryFile,
  MemoryFileAction,
  MemoryHarvestResult,
  MemoryStore,
  MemoryTurnRef,
  MemoryUnreadFile,
} from "./ports/memory-store.ts";

/** A file or its record as a worker names it: its directory and path in one. */
export type MemoryHandedFile = Omit<CheckedMemoryFile, "verdict" | "directory">;
export type MemoryHandedUnread = Omit<MemoryUnreadFile, "directory">;

/** The folders handed to a session's worker or a conversation turn. */
export type MemoryHandedFolders = {
  directories: MemoryFolderDirectory[];
  /** The index file over them, as the server writes it. */
  index: string;
  files: (MemoryFile & { directory: MemoryFolderDirectory })[];
  /** The hidden sessions whose lines, or files, are not among them, if any. */
  leftOut?: string[];
};

const NO_FOLDERS: MemoryHandedFolders = {
  directories: [],
  index: "",
  files: [],
};

const placed = (named: string) => {
  const at = named.indexOf("/");
  return at === -1
    ? { directory: null, path: named }
    : { directory: named.slice(0, at), path: named.slice(at + 1) };
};

/**
 * `readers` asks Slack who reads a turn's answers before the store judges it;
 * without it a Slack channel stays as last kept, and closes the folders once
 * that is old.
 */
export function createMemoryService(
  store: MemoryStore,
  readers?: SessionPlaceReaders,
) {
  async function settleReaders(sessionId: SessionId) {
    const agent = await store.sessionAgent(sessionId);
    if (agent !== null && agent.access !== "off") {
      await readers?.settle({ sessionId });
    }
    return agent;
  }

  /**
   * A revision a person brings back passes the content checks again: the
   * secret shapes may have grown since it was written. A held one may still
   * hold its instruction pattern; that is what the person read and let in.
   */
  async function recheck(
    input: MemoryFileAction & { revision: number },
    allowHeld: boolean,
  ): Promise<MemoryActionResult | null> {
    const read = await store.revision(
      input.workspaceId,
      input.agentId,
      input.documentId,
      input.revision,
    );
    if (read === null) return { outcome: "not_found" };
    const verdict = checkMemoryFile({ path: read.path, body: read.body });
    if (verdict.kind === "refused") {
      return { outcome: "refused", reason: verdict.reason };
    }
    if (verdict.kind === "quarantined" && !allowHeld) {
      return { outcome: "refused", reason: "not_clean" };
    }
    return null;
  }

  async function handed(
    folders: readonly HeldMemoryFolder[],
  ): Promise<MemoryHandedFolders> {
    if (folders.length === 0) return NO_FOLDERS;
    const directories = folders.map(
      ({ key }) => MEMORY_FOLDER_DIRECTORIES[key.kind],
    );
    const all = await store.files(folders.map(({ id }) => id));
    const leftOut = new Set(all.flatMap((file) => file.leftOut ?? []));
    const stored = all.filter(({ body }) => body !== "");
    // Secret shapes found after a body was taken are masked on the way out.
    const bodies = await maskFileSecrets(stored.map(({ body }) => body));
    const files = folders.flatMap(({ id }, at) =>
      stored.flatMap((file, of) =>
        file.folderId === id
          ? {
              ...file,
              directory: directories[at] as MemoryFolderDirectory,
              body: bodies[of] as string,
            }
          : [],
      ),
    );
    return {
      directories,
      index: memoryIndexOf(
        directories.map((directory) => ({
          directory,
          files: files.filter((file) => file.directory === directory),
        })),
      ),
      files,
      ...(leftOut.size === 0 ? {} : { leftOut: [...leftOut].sort() }),
    };
  }

  async function harvest(
    turn: MemoryTurnRef,
    files: readonly MemoryHandedFile[],
    unread: readonly MemoryHandedUnread[] = [],
  ): Promise<MemoryHarvestResult> {
    const checked: CheckedMemoryFile[] = [];
    for (const file of files) {
      const at = placed(file.path);
      checked.push({
        ...file,
        ...at,
        verdict:
          file.body === null
            ? null
            : checkMemoryFile({ path: at.path, body: file.body }),
      });
      await breathe();
    }
    const result = await store.harvest(
      turn,
      checked,
      unread.map((file) => ({ ...file, ...placed(file.path) })),
    );
    if ("refused" in result) return result;
    // A file handed back holds other sessions' lines: masked as a mounted
    // one is.
    const bodies = await maskFileSecrets(
      result.files.map(
        (file) =>
          (file.outcome === "accepted"
            ? file.body
            : file.outcome === "refused"
              ? file.current?.body
              : null) ?? "",
      ),
    );
    return {
      files: result.files.map((file, at) => {
        const body = bodies[at] as string;
        return file.outcome === "accepted" && file.body !== null
          ? { ...file, body }
          : file.outcome === "refused" && file.current !== undefined
            ? { ...file, current: { ...file.current, body } }
            : file;
      }),
    };
  }

  return {
    /** Whether an attempt of the session lays folders out: its agent's memory is on. */
    async sessionMounts(sessionId: SessionId): Promise<boolean> {
      const agent = await store.sessionAgent(sessionId);
      return agent !== null && agent.access !== "off";
    },

    /** Before a turn of the session is judged: who reads its answers is asked. */
    settleReaders,

    /**
     * The folders an attempt of the session lays out: those the turn it takes
     * next may read, kept as its mount with the revisions handed over. That
     * it was handed none is kept too: a later turn that may read some is
     * then another worker's.
     */
    async mountFolders(
      sessionId: SessionId,
      attemptId: AttemptId,
    ): Promise<MemoryHandedFolders> {
      if ((await settleReaders(sessionId)) === null) return NO_FOLDERS;
      const folders = await store.nextFolders(sessionId);
      const mount = await handed(folders);
      await store.recordMount(
        attemptId,
        folders.map(({ id }) => id),
        mount.files,
      );
      return mount;
    },

    /**
     * What the session keeps of files its earlier attempts could not tell,
     * for the attempt mounting its folder.
     */
    handDropped: (
      sessionId: SessionId,
      attemptId: AttemptId,
    ): Promise<MemoryDropped> => store.handDropped(sessionId, attemptId),

    recordDropped: store.recordDropped,

    /** The folders a conversation turn reads; null when it may read none. */
    async conversationFolders(
      turnId: ConversationTurnId,
      scope: ConversationTurnScope,
    ): Promise<(MemoryHandedFolders & { key: string }) | null> {
      await readers?.settle({
        agentId: scope.agent_id,
        parentConversationId: scope.conversation_id,
      });
      const folders = await store.conversationFolders(turnId);
      const read = await handed(folders);
      // Kept first: a turn is handed nothing its row does not say.
      await store.recordConversationRead(turnId, [
        ...new Set(read.files.map(({ folderId }) => folderId)),
      ]);
      if (folders.length === 0) return null;
      const { leftOut, ...rest } = read;
      const ids = folders.map(({ id }) => id).sort();
      // A topic's session that was handed a line hidden since goes no further.
      const hidden =
        leftOut === undefined
          ? []
          : [createHash("sha256").update(leftOut.join()).digest("hex")];
      return { ...rest, key: [...ids, ...hidden].join(",") };
    },

    /**
     * What an attempt hands in at the end of a turn of its session. A
     * session with no agent has no folder to hand anything in to.
     */
    async harvestTurn(
      turn: Omit<MemoryTurnRef, "agentId">,
      files: readonly MemoryHandedFile[],
      unread: readonly MemoryHandedUnread[],
    ): Promise<MemoryHarvestResult> {
      const agent = await settleReaders(turn.sessionId);
      if (agent === null) return { refused: "no_turn" };
      return harvest({ ...turn, agentId: agent.agentId }, files, unread);
    },

    harvest,

    async revertFile(input: MemoryFileAction & { revision: number }) {
      return (await recheck(input, false)) ?? store.revertFile(input);
    },

    async releaseFile(input: MemoryFileAction & { revision: number }) {
      return (await recheck(input, true)) ?? store.releaseFile(input);
    },

    purgeFile: (input: MemoryFileAction) => store.purgeFile(input),
  };
}

export type MemoryService = ReturnType<typeof createMemoryService>;

/** What a session's worker reaches of it. */
export type WorkerMemory = Pick<
  MemoryService,
  | "sessionMounts"
  | "settleReaders"
  | "mountFolders"
  | "harvestTurn"
  | "handDropped"
  | "recordDropped"
>;
