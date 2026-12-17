import type {
  ModelCutCause,
  ReleaseUnappliedReason,
} from "@werft-ai/contracts";
import type { CheckpointStateInput } from "@werft-ai/platform";
import type { CheckpointSizeRefusal } from "@werft-ai/runtime-core";
import type { Database } from "../queries.ts";

/** What stopped, for the event and the notice. */
export type ModelCut = {
  sessionId: string;
  model: string;
  cause?: ModelCutCause;
  /** The session's connection, when its writer knows the id. */
  connectionId?: string | null;
  /** The newest message waiting: the thread is told once for it. */
  turnId?: string | null;
};

/**
 * The lines the session runtime has a session's thread told, in the caller's
 * transaction so each commits with what it tells. The surface that holds the
 * thread writes them (packages/db/src/index.ts puts them in); each enqueue
 * returns the rows it wrote, 0 or 1, and a session with no thread gets none.
 */
export type SessionThreadNotices = {
  /**
   * The stream's `MODEL_NOT_ALLOWED` error event and the notice that goes
   * with it, for a transaction that already holds the session's lock. The
   * attempt is null when no attempt ran yet.
   */
  writeModelCut(
    tx: Database,
    input: ModelCut & { attemptId: string | null; cause: ModelCutCause },
  ): Promise<void>;
  enqueueRuntimeRetiredNotices(
    tx: Database,
    input: { sessionId: string; checkpointRevision: number },
  ): Promise<number>;
  enqueueReleaseUnappliedNotices(
    tx: Database,
    input: {
      sessionId: string;
      releaseId: string;
      reason: ReleaseUnappliedReason;
    },
  ): Promise<number>;
  enqueueWorkerImageReplacedNotices(
    tx: Database,
    input: { sessionId: string; generation: number },
  ): Promise<number>;
  enqueueCheckpointFallbackNotices(
    tx: Database,
    input: {
      sessionId: string;
      pointerRevision: number;
      restoredRevision: number;
    },
  ): Promise<number>;
  enqueueCheckpointStorageLimitNotices(
    tx: Database,
    input: {
      sessionId: string;
      pointerRevision: number;
      limitBytes: number;
      refusal?: CheckpointSizeRefusal;
    },
  ): Promise<number>;
  enqueueCheckpointRefusalNotices(
    tx: Database,
    input: Pick<
      CheckpointStateInput,
      "pendingReason" | "preparation" | "workspaceLimitBytes"
    >,
    at: { sessionId: string; pointerRevision: number },
  ): Promise<void>;
  enqueueTranscriptNearFullNotices(
    tx: Database,
    sessionId: string,
    transcriptBytes: number,
  ): Promise<number>;
  enqueueCheckpointUnrestoredNotices(
    tx: Database,
    input: {
      sessionId: string;
      restoredRevision: number;
      unrestored: { paths: readonly string[]; count: number };
    },
  ): Promise<number>;
};
