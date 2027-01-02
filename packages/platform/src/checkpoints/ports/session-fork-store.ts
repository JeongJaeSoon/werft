import type {
  CheckpointManifest,
  RuntimeFingerprint,
} from "@werft-ai/runtime-core";
import type { Principal } from "../../access-control/index.ts";
import type { ChangedOutput } from "./checkpoint-verifier.ts";

/**
 * A request to open a new session from another session's checkpoint.
 *
 * `requested` and `copying` wait on the copy pass; `copied` waits on whoever
 * asked to open the session; `opened` and `failed` are ends. A session row
 * exists only for `opened`.
 */
export const SESSION_FORK_STATUSES = [
  "requested",
  "copying",
  "copied",
  "opened",
  "failed",
] as const;
export type SessionForkStatus = (typeof SESSION_FORK_STATUSES)[number];

/**
 * Why a fork failed: the source checkpoint's objects are gone, they are not
 * what the source pointer recorded, the object store cannot copy and hold,
 * the session could not be opened for whoever asked, or the agent's
 * extensions are no longer the ones the source session started with.
 */
export type SessionForkFailure =
  | "source_missing"
  | "source_damaged"
  | "store_unsupported"
  | SessionForkOpenRefusal;

/** Why an open ended a copied fork. */
export type SessionForkOpenRefusal = "open_refused";

/**
 * What the new session's first checkpoint row records, settled when the copy
 * ends: the rewritten manifest, already held with every version it names, and
 * what a finalize would have read out of it.
 */
export type ForkedCheckpoint = {
  /**
   * The highest execution generation a copied transcript part was written
   * by. The new session's first launch takes a later one, since a worker
   * inherits only parts from generations before its own.
   */
  generation: number;
  manifestRef: string;
  manifestSha256: string;
  manifestVersion: string;
  /** The source checkpoint's, which no manifest records. */
  model: string | null;
  /** `paths` is absent in a copy settled before it was read, or opened. */
  outputs: { bytes: number; key: string; paths?: readonly string[] }[];
  outputsDigest: string | null;
  /** Every out/ file it takes; absent in a copy settled before it was read. */
  takenOutputs?: ChangedOutput[];
  runtime: RuntimeFingerprint;
  runtimeProfileScheme: number | null;
  transcriptBytes: number;
};

/** A fork the copy pass works on, with the source pointer pinned at the ask. */
export type SessionForkCopy = {
  /** The new session's id, and the place its objects go. */
  id: string;
  source: {
    manifestRef: string;
    manifestSha256: string;
    manifestVersion: string;
    model: string | null;
    revision: number;
    runtimeProfileScheme: number | null;
    sessionId: string;
  };
};

export type SessionForkCopyOutcome =
  | { checkpoint: ForkedCheckpoint; status: "copied" }
  /** The pass ran out of time; the next one goes on from what is copied. */
  | { status: "pending" }
  | { detail: string; reason: SessionForkFailure; status: "failed" };

export interface SessionForkCopyStore {
  /** The parts of a manifest the new session starts without. */
  readonly leavesOut: readonly (keyof CheckpointManifest)[];
  /** See CheckpointStore.endedOutputs: none of these is copied. */
  endedOutputs(sessionId: string): Promise<ReadonlyMap<string, boolean>>;
  /** The oldest fork not copied yet; null when none waits. */
  nextToCopy(): Promise<SessionForkCopy | null>;
  /**
   * Records how a pass left the fork. Only a fork still waiting on the copy
   * moves: one already copied, opened or failed stays as it is.
   */
  recordCopy(forkId: string, outcome: SessionForkCopyOutcome): Promise<void>;
}

/** A fork as whoever asked for it reads it back. */
export type SessionForkRecord = {
  failureReason: SessionForkFailure | null;
  /** Null once the fork is opened or failed. */
  firstInput: string | null;
  id: string;
  origin: unknown;
  /**
   * What the session is opened on: the source session's release, model and
   * repositories as they are now. Null once the source row is gone.
   */
  source: {
    attachedRepositoryIds: string[] | null;
    model: string | null;
    releaseId: string | null;
    repositoryId: string | null;
  } | null;
  sourceRevision: number;
  sourceSessionId: string;
  status: SessionForkStatus;
};

/**
 * Whose a fork is: the person who asked, in their owner's partition. A fork
 * is read, opened and refused only as them, so no one else learns there is
 * one, and a request key is theirs alone.
 */
export type SessionForkAsker = { ownerId: string; userId: string };

export type SessionForkRequested =
  /** `existing`: the same person asked with the same key before. */
  | { fork: SessionForkRecord; outcome: "requested" | "existing" }
  /** No such session of this owner, or none the asker still sees. */
  | { outcome: "not_found" }
  /** The asker may not write to the session any more. */
  | { outcome: "actor_inactive" }
  /** The asker may only view the source session now. */
  | { outcome: "view_only" }
  /** The session's agent was deleted: the session is only read. */
  | { outcome: "agent_deleted" }
  /** The session does another agent's work, which goes on nowhere else. */
  | { outcome: "handed_work" }
  /**
   * The session has no checkpoint a restore would resume, or one whose
   * versions nothing holds: there is nothing to copy from.
   */
  | { outcome: "no_checkpoint" };

export interface SessionForkStore {
  /**
   * Records a request to fork `sourceSessionId` at its pointer checkpoint,
   * under the id the asker and the key derive. `principal`, the asker as the
   * policy judged them, is judged again in the write. Nothing is copied here.
   */
  request(input: {
    asker: SessionForkAsker;
    principal: Principal;
    firstInput: string;
    origin?: unknown;
    requestKey: string;
    sourceSessionId: string;
  }): Promise<SessionForkRequested>;
  find(
    asker: SessionForkAsker,
    forkId: string,
  ): Promise<SessionForkRecord | null>;
  /**
   * Fails the asker's copied fork that may not be opened, for `reason`. One
   * not `copied` stays as it is, so a fork that was opened meanwhile is never
   * failed, and so does anyone else's.
   */
  refuseOpen(
    asker: SessionForkAsker,
    forkId: string,
    reason: SessionForkOpenRefusal,
  ): Promise<void>;
}

export interface SessionForkCleanupStore {
  /** Failed forks whose copied objects were not yet deleted, oldest first. */
  failedUncleaned(limit: number): Promise<string[]>;
  markCleaned(forkId: string): Promise<void>;
}
