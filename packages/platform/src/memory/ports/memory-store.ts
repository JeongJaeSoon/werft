import type {
  AgentId,
  AttemptId,
  ConversationTurnId,
  MemoryAccess,
  MemoryDocumentId,
  MemoryDropped,
  MemoryHarvestRefusalReason,
  SessionId,
  WorkspaceId,
} from "@werft-ai/contracts";
import type { Principal } from "../../access-control/index.ts";
import type { MemoryHarvestRefusal } from "../document-machine.ts";
import type { MemoryFileVerdict } from "../harvest-checks.ts";
import type { HeldMemoryFolder } from "../memory-folders.ts";

/** A file of a folder as a session gets it: its current, clean revision. */
export type MemoryFile = {
  documentId: MemoryDocumentId;
  folderId: string;
  path: string;
  revision: number;
  bodySha256: string;
  body: string;
  /**
   * The hidden sessions whose lines it is without; absent for none. The body
   * is empty when nothing else is in it.
   */
  leftOut?: readonly string[];
};

/**
 * The turn whose end handed files in, and the attempt that asks: the turn's
 * row says what it may do, and only the attempt it was handed to, for the
 * last turn its session handed out, is heard.
 */
export type MemoryTurnRef = {
  agentId: AgentId;
  sessionId: SessionId;
  attemptId: AttemptId;
  turn: number;
};

/**
 * A file handed in by path, size and hash, never its body, for the record of
 * what was not taken and why: too large for a request, or one of a turn that
 * changed more than the folder holds.
 */
export type MemoryUnreadFile = {
  /** The directory its worker names it under; null for none. */
  directory: string | null;
  path: string;
  bytes: number;
  bodySha256: string;
  reason: MemoryHarvestRefusalReason;
};

/**
 * A file a turn changed: the revision its copy came from (null for a new
 * file), and its new body, or null when the session deleted it. The verdict
 * is the content checks' on that body; null for a deletion.
 */
export type CheckedMemoryFile = {
  /** The directory its worker names it under; null for none. */
  directory: string | null;
  path: string;
  baseRevision: number | null;
  body: string | null;
  verdict: MemoryFileVerdict | null;
};

/** `path` is as the worker named the file, its directory included. */
export type MemoryHarvestFileResult =
  | {
      path: string;
      outcome: "accepted";
      revision: number;
      /**
       * The merged file, when it differs from the body handed in. For a
       * deletion, the file as the folder has it: another session wrote it
       * since this one's copy, so it was not taken out, and `revision` is
       * that session's.
       */
      body: string | null;
      /**
       * The lines the session wrote in the place of lines another session
       * changed too. Both sessions' lines are in the file; absent for none.
       */
      unmerged?: string[];
      /**
       * Another file had this name first. That one keeps the name and is what
       * `revision` and `body` are of; the one handed in is kept whole as this
       * file beside it.
       */
      beside?: { path: string; revision: number };
    }
  | { path: string; outcome: "quarantined"; revision: number }
  | { path: string; outcome: "deleted" }
  | { path: string; outcome: "unchanged" }
  | {
      path: string;
      outcome: "refused";
      reason: MemoryHarvestRefusalReason;
      /**
       * Refused only as merged with another session's change: what the
       * session handed in passed the checks alone.
       */
      merged?: true;
      /**
       * Changed too much by both sessions to be lined up: the revision the
       * session's own file was held apart as, never the folder's unless a
       * person lets it in, and the file as the folder has it.
       */
      held?: number;
      current?: { revision: number; body: string };
    };

/**
 * One file's answer as kept for its request sent again: no path, body or
 * line of the file, which are read again from the request and the revisions.
 */
export type StoredMemoryHarvestAnswer =
  | {
      outcome: "accepted";
      documentId: string;
      revision: number;
      beside?: { documentId: string; revision: number };
    }
  | { outcome: "quarantined"; revision: number }
  | { outcome: "deleted" | "unchanged" }
  | {
      outcome: "refused";
      reason: MemoryHarvestRefusalReason;
      merged?: true;
      apart?: { documentId: string; held: number; current: number };
    };

export type MemoryHarvestResult =
  | { refused: MemoryHarvestRefusal }
  | { files: MemoryHarvestFileResult[] };

/** One revision of a file, read for a person's action on it. */
export type MemoryRevisionRead = {
  path: string;
  body: string;
  scanStatus: string;
};

export type MemoryFileAction = {
  principal: Principal;
  workspaceId: WorkspaceId;
  agentId: AgentId;
  documentId: MemoryDocumentId;
};

export type MemoryActionResult =
  | { outcome: "done"; receiptId: string }
  | { outcome: "not_found" }
  | {
      outcome: "refused";
      reason:
        | "not_allowed"
        | "not_clean"
        | "not_quarantined"
        | "older_than_current"
        | "name_taken"
        | "file_count"
        | "folder_size"
        | MemoryHarvestRefusalReason;
    };

/** Whose folder a session's attempts mount, and how far the settings open it. */
export type MemorySessionAgent = {
  workspaceId: WorkspaceId;
  agentId: AgentId;
  /** The agent's setting under the workspace ceiling. */
  access: MemoryAccess;
};

export interface MemoryStore {
  /** The files of the folders of these ids. */
  files(folderIds: readonly string[]): Promise<MemoryFile[]>;
  /** Null for a session with no agent or workspace: it has no folder. */
  sessionAgent(sessionId: SessionId): Promise<MemorySessionAgent | null>;
  /** The folders the turn the session's next attempt takes may read. */
  nextFolders(sessionId: SessionId): Promise<HeldMemoryFolder[]>;
  /** The folders a conversation turn may read: it writes none. */
  conversationFolders(turnId: ConversationTurnId): Promise<HeldMemoryFolder[]>;
  /** Which folders' files a conversation turn is handed, over an earlier time's. */
  recordConversationRead(
    turnId: ConversationTurnId,
    folderIds: readonly string[],
  ): Promise<void>;
  /**
   * Writes what a turn handed in, in one transaction, after reading the
   * turn's row again. Each of `unread` is recorded as refused.
   */
  harvest(
    turn: MemoryTurnRef,
    files: readonly CheckedMemoryFile[],
    unread: readonly MemoryUnreadFile[],
  ): Promise<MemoryHarvestResult>;
  /** Which folders an attempt was handed, and which revision of each file. */
  recordMount(
    attemptId: AttemptId,
    folderIds: readonly string[],
    files: readonly MemoryFile[],
  ): Promise<void>;
  /**
   * Keeps for the session's next attempt the files its read-write turns
   * changed and an attempt could not tell; nothing for a closed session.
   */
  recordDropped(sessionId: SessionId, dropped: MemoryDropped): Promise<void>;
  /**
   * Hands what the session keeps of them to the attempt mounting its folder,
   * until a turn of that attempt is finalized; nothing while a turn that
   * wrote another folder than the next one does may have left some of them.
   */
  handDropped(
    sessionId: SessionId,
    attemptId: AttemptId,
  ): Promise<MemoryDropped>;
  revision(
    workspaceId: WorkspaceId,
    agentId: AgentId,
    documentId: MemoryDocumentId,
    revision: number,
  ): Promise<MemoryRevisionRead | null>;
  /** Writes revision `revision`'s body as the file's next revision. */
  revertFile(
    input: MemoryFileAction & { revision: number },
  ): Promise<MemoryActionResult>;
  /** Makes a held revision the file's current one. */
  releaseFile(
    input: MemoryFileAction & { revision: number },
  ): Promise<MemoryActionResult>;
  /** Deletes the file and every revision of it; the receipt keeps a hash. */
  purgeFile(input: MemoryFileAction): Promise<MemoryActionResult>;
}
