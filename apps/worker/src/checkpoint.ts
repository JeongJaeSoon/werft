import type {
  BootstrapClaimResponse,
  CheckpointRef,
  StashLeftOut,
  WorkerScope,
  WorkspaceStampRequest,
} from "@werft-ai/contracts";
import type {
  CheckpointBlockReason,
  CheckpointCaptureKind,
  CheckpointPreparation,
  TranscriptMirror,
  WorkerCheckpointState,
} from "@werft-ai/runtime-core";
import type { ReplacedWorkspace } from "./replaced-workspace.ts";
import type { InstructionsPin } from "./workspace-capture.ts";

/** The fenced identity a claim runs under, before any turn. */
export function claimScope(claim: BootstrapClaimResponse): WorkerScope {
  return {
    session_id: claim.session_id,
    turn_id: null,
    attempt_id: claim.attempt_id,
    lease_epoch: claim.lease_epoch,
    execution_generation: claim.execution_generation,
    auth_revision: claim.auth_revision,
  };
}

/**
 * How a run is opened: fresh, or continuing the engine session a checkpoint
 * named. `sessionStore` is where the engine mirrors its transcripts; a run
 * without one keeps them only on this container's disk, and nothing it does
 * can be checkpointed.
 */
export type RuntimeResumePlan =
  | {
      mode: "new";
      sessionStore?: TranscriptMirror;
      restoredRevision?: never;
      /**
       * As for a resume, set when a checkpoint's workspace was brought back
       * without its conversation: the preparer read none there either.
       */
      committedInstructions?: () => string | null;
      /** As for a resume. */
      instructionsPin?: InstructionsPin;
      replacedBase?: ReplacedWorkspace & { revision: number };
      /** As for a resume. */
      contentsOnDemand?: boolean;
      /** As for a resume. */
      lostSubmodules?: { count: number; paths: string[] };
      /** As for a resume. */
      placedRepositories?: string[];
    }
  | {
      mode: "resume";
      resume: string;
      /** Set only by a plan that resumes this container's own disk. */
      localTranscriptResume?: true;
      sessionStore?: TranscriptMirror;
      /**
       * CLAUDE.md as committed at the session branch's tip, read by the
       * restore, or at the commit the checkpoint pinned when that could not
       * be read; for a restored workspace the preparer never read one from.
       * Absent, the preparer's answer stands.
       */
      committedInstructions?: () => string | null;
      /** The commit that answer was read at, and where its objects are. */
      instructionsPin?: InstructionsPin;
      /** The checkpoint's changes were merged onto a branch that moved on. */
      replacedBase?: ReplacedWorkspace & { revision: number };
      /**
       * Whether the restored workspace may lack contents of old files, where
       * the claim let it be fetched without. Absent, the claim's word stands.
       */
      contentsOnDemand?: boolean;
      /**
       * Set by a restore whose `committedInstructions`, read at the session
       * branch's tip, differ from those the checkpoint pinned: the engine's
       * recorded system prompt still carries the old ones.
       */
      instructionsChanged?: true;
      /** Set where the volume was taken as it is, nothing restored onto it. */
      reusedVolume?: true;
      /**
       * The checkpoint revision this run resumes from, set by a restore:
       * what the worker reports as restored rather than the claim's pointer.
       */
      restoredRevision?: number;
      /**
       * Paths .gitignore kept out of the restored checkpoint, and so gone
       * from the workspace now: `count` in all, `paths` those to name.
       */
      unrestored?: { count: number; paths: string[] };
      /** Submodules that were checked out, and whose folders are empty now. */
      emptySubmodules?: { count: number; paths: string[] };
      /** Those no longer there, with commits no remote was seen to have. */
      lostSubmodules?: { count: number; paths: string[] };
      /**
       * The attached repositories the restore has already put at the commit the
       * claim names now, by id: only their remote is left to add.
       */
      placedRepositories?: string[];
      /** Stash entries the restored checkpoint did not carry, by reason. */
      stashLeftOut?: StashLeftOut;
    };

/**
 * Why a capture produced no ref. `infrastructure` is a publish the gateway or
 * the object store failed, which the same capture may pass a moment later;
 * every other refusal is the run's or the workspace's own state.
 */
export type CaptureRefusal = {
  reason: CheckpointBlockReason;
  infrastructure: boolean;
};

/** What a capture needs from the turn it runs in. */
export type CheckpointCaptureContext = {
  /** The fenced identity the checkpoint request is made under. */
  scope: WorkerScope;
  /**
   * The run's verdict now, for a publisher that has to know whether
   * something changed while it uploaded — a `mirror_error` that arrived
   * after the lease was taken makes the capture worthless.
   */
  recheck(): Promise<CheckpointPreparation>;
  /** Goes into the manifest as it is; absent for a turn that was not parked. */
  workerState?: WorkerCheckpointState;
  /**
   * Where in the turn the capture runs, for its logs: an approval wait's
   * capture failing leaves that wait unresumable after a crash, which the
   * session's pending reason does not keep once the turn ends. Absent at the
   * turn's end.
   */
  point?: "approval_wait";
  /**
   * Set by a capture outside a turn's end, and written into the manifest;
   * absent at the turn's end.
   */
  captureKind?: CheckpointCaptureKind;
  /** Told why, whenever the capture answers null for a reason it can name. */
  refused?(refusal: CaptureRefusal): void;
  /**
   * Aborts once the attempt is given up (its lease lost, a terminate, a
   * drain past its budget), or the capture is (an approval wait past its
   * deadline): an upload waiting out a busy store stops then, and waits no
   * longer. A pause does not abort it, since the pause waits for this very
   * checkpoint.
   */
  abandoned?: AbortSignal;
};

/**
 * The worker's side of checkpointing. Restoring an engine session and
 * building the manifest that finalize commits both live behind this port so
 * the turn loop never grows a storage dependency.
 */
export interface WorkerCheckpointPort {
  /**
   * The claim's `workspace_restore` when the volume holds no workspace to
   * keep, or a stale one; null otherwise. Asked before the workspace is
   * prepared: the preparer leaves a tree `restorePlan` then brings back alone,
   * and prepares one that is there as for any claim with nothing to restore. A
   * port without it never brings a workspace back.
   */
  workspaceRestore?(
    claim: BootstrapClaimResponse,
  ): Promise<CheckpointRef | null>;
  /**
   * Clears the volume of a claim that is `workspace_stale` and names no
   * checkpoint to write over it, so that the preparer starts a new workspace;
   * answers whether it did. Asked before the workspace is prepared.
   */
  clearStale?(
    claim: BootstrapClaimResponse,
    signal: AbortSignal,
  ): Promise<boolean>;
  /**
   * Turns the claim into the config the runtime starts with: its restore
   * pointer, and the generation and identity the transcripts are kept under.
   * Called once, after the workspace is prepared and before the engine runs.
   * A restore stops at its next step once `signal` aborts, and never starts
   * writing the workspace after that.
   */
  restorePlan(
    claim: BootstrapClaimResponse,
    signal: AbortSignal,
  ): Promise<RuntimeResumePlan>;
  /**
   * The ref finalize should commit, or null when this turn produced none.
   * Called with every preparation, rejected ones included: those are
   * reported to the gateway, which records the refusals that outlive a turn.
   * Throws only when the attempt no longer owns the session.
   */
  capture(
    preparation: CheckpointPreparation,
    context: CheckpointCaptureContext,
  ): Promise<CheckpointRef | null>;
  /**
   * The gateway refused at finalize the manifest a capture produced, and the
   * turn goes on without it; recorded like a publish that failed. Throws only
   * when the attempt no longer owns the session.
   */
  finalizeRefused?(detail: string, scope: WorkerScope): Promise<void>;
  /**
   * Why a checkpoint of the engine session `resume` could not be taken now,
   * judged before a park cuts the turn: the transcript past its limits, say.
   * Undefined when nothing known stops one; that is no promise the capture
   * succeeds. Throws only when the attempt no longer owns the session.
   */
  parkBlocked?(resume: string): Promise<string | undefined>;
  /**
   * An input went to the engine. Until one has, a restore's changed
   * instructions have not reached it, and captures keep pinning the
   * checkpoint's so the next restore still finds them changed.
   */
  inputSent?(): void;
  /** How long the last capture that got to its publish took, in ms. */
  lastCaptureMs?(): number | undefined;
  /**
   * Why a capture of the workspace would be refused, judged now without
   * writing to it (workspace-capture.ts `workspaceRefusal`).
   */
  workspaceRefused?(): Promise<string | undefined>;
  /**
   * What the volume may be sealed as on the way out: the last checkpoint this
   * run published, while the workspace still reads as it did then.
   */
  workspaceSeal?(): Promise<
    Omit<WorkspaceStampRequest, keyof WorkerScope> | undefined
  >;
  /**
   * When the transcript mirror last took a write, for the heartbeat; absent
   * while no mirror is bound.
   */
  mirror?(): { persistedAt: Date | null } | undefined;
}
