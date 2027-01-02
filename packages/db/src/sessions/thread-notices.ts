import {
  type ModelCutCause,
  type ReleaseUnappliedReason,
  type ReplacedBase,
  type SaveBlock,
  type SlackNoticeName,
  type StashLeftOut,
  stoppedBackgroundCommands,
  stoppedForSeatHandover,
  stoppedForWorkerChange,
  type UnsavedLeftFor,
  type UserLocale,
  type WerftConfigFailureReason,
} from "@werft-ai/contracts";
import type {
  CallerLimitDimension,
  CheckpointStateInput,
  FailingSaves,
  SessionSignalCounts,
} from "@werft-ai/platform";
import type { CheckpointSizeRefusal } from "@werft-ai/runtime-core";
import type { Database } from "../queries.ts";
import type { BackgroundLost } from "./background-news.ts";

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
 * thread writes them (packages/db/src/entry/ puts them in); each enqueue
 * returns the rows it wrote, 0 or 1, and a session with no thread gets none.
 */
export type SessionThreadNotices = {
  enqueueRepositoryStop(
    tx: Database,
    input: {
      sessionId: string;
      repository: string;
      reason: WerftConfigFailureReason;
    },
  ): Promise<number>;
  /** A request refused because no one may answer it where it was asked. */
  enqueueNoApproverNotice(
    tx: Database,
    input: {
      sessionId: string;
      requestId: string;
      tells: SlackNoticeName;
      text: string;
      locale: UserLocale;
    },
  ): Promise<"enqueued" | "duplicate" | "no_thread">;
  /**
   * A change of the agent's managing team cancelled what the session waited
   * on; once per change, a muted thread too.
   */
  enqueueRequestsCancelledNotice(
    tx: Database,
    input: { sessionId: string; changeId: string },
  ): Promise<number>;
  /** A turn its requester's caller limit held, told to that person. */
  enqueueCallerLimitedNotice(
    tx: Database,
    input: {
      sessionId: string;
      /** The turn's `requester_auth`: a `slack_link` one names the account. */
      requesterAuth: unknown;
      dimension: CallerLimitDimension;
      onceKey: string;
    },
  ): Promise<"enqueued" | "duplicate" | "not_slack">;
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
  /** `since`: when the wait for a worker that can take it on began. */
  enqueueWorkerOutdatedNotices(
    tx: Database,
    input: { sessionId: string; since: Date },
  ): Promise<number>;
  enqueueReleaseUnappliedNotices(
    tx: Database,
    input: {
      sessionId: string;
      releaseId: string;
      reason: ReleaseUnappliedReason;
    },
  ): Promise<number>;
  /**
   * The managers of the agent hear in a direct message that its sessions ran
   * at the standard level for want of a highest one; not the thread, where
   * the session's own line already says it.
   */
  enqueueIsolationLoweredDms(
    tx: Database,
    input: { sessionId: string; agentId: string },
  ): Promise<number>;
  /**
   * The managers of the agent hear in a direct message that much was refused or
   * masked in one session since its window opened (`noteSessionSignals`).
   */
  enqueueSignalDms(
    tx: Database,
    window: SessionSignalCounts & { sessionId: string; openedAt: Date },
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
  /**
   * What these requests' posted cards say no longer holds: a park moved their
   * expiry, or the answer they show was dropped unused.
   */
  redrawParkedCards(
    tx: Database,
    input: { sessionId: string; requestIds: readonly string[] },
  ): Promise<void>;
  enqueueSeatStopNotices(
    tx: Database,
    input: { sessionId: string; attemptId: string },
  ): Promise<number>;
  /** Calls who asked, unless the thread's own posts say that it stopped. */
  enqueueBackgroundLostNotice(
    tx: Database,
    input: BackgroundLost & { sessionId: string },
  ): Promise<number>;
  enqueueCheckpointStashNotices(
    tx: Database,
    input: {
      sessionId: string;
      restoredRevision: number;
      stashLeftOut: StashLeftOut;
    },
  ): Promise<number>;
  enqueueWorkspaceReplacedNotices(
    tx: Database,
    input: {
      sessionId: string;
      restoredRevision: number;
      replacedBase: ReplacedBase;
    },
  ): Promise<number>;
  enqueueRemoteBaseRefusedNotices(
    tx: Database,
    input: {
      sessionId: string;
      checkpointRevision: number;
      restoreSuccessCount?: number;
      /** The attached repository that refused; absent for the session's own. */
      attachedId?: string;
    },
  ): Promise<number>;
  /**
   * Has the thread told, once a stretch, that its work is not being saved and
   * its worker keeps trying (`tooLarge`: over what a checkpoint holds, which
   * its own line may have said already; `pushable`: a push can keep it).
   */
  tellNotSaved(
    tx: Database,
    input: FailingSaves & {
      sessionId: string;
      tooLarge: boolean;
      pushable: boolean;
      /** Why, where that is known. */
      block: SaveBlock | null;
    },
  ): Promise<void>;
  /** Has a thread that was told so told of another cause, once a stretch. */
  tellSaveCause(
    tx: Database,
    input: FailingSaves & { sessionId: string; block: SaveBlock },
  ): Promise<number>;
  /**
   * Has the thread told, once a stretch, that work which still cannot be
   * saved is given up. When that went out; null while it is still on its way,
   * and `undelivered` for a session with no thread, or once Slack is not
   * known to have taken it and it is not sent again.
   */
  tellSavesFailing(
    tx: Database,
    input: FailingSaves & {
      sessionId: string;
      pushable: boolean;
      block: SaveBlock | null;
    },
  ): Promise<Date | null | "undelivered">;
  /**
   * Has the thread told, once a turn, that this one waits until the work
   * before it is saved, which failed, and how a person starts over without it.
   * `files`: what then becomes of the files that are not saved.
   */
  tellTurnWaitsForSave(
    tx: Database,
    input: {
      sessionId: string;
      turnSequence: number;
      block: SaveBlock | null;
      files: "kept" | "lost";
    },
  ): Promise<number>;
  /** Has the thread told, once a turn, that it starts once that is saved. */
  tellTurnAfterSave(
    tx: Database,
    input: { sessionId: string; turnSequence: number },
  ): Promise<number>;
  /** A worker went without what it could not save after that turn. */
  enqueueUnsavedWorkNotice(
    tx: Database,
    input: {
      sessionId: string;
      turnSequence: number;
      savedAt: Date | null;
      leftFor: UnsavedLeftFor;
      repository: boolean;
    },
  ): Promise<number>;
  /** Only a muted thread: the others hear the cut turn's own line. */
  enqueueMutedUnsavedDrainNotice(
    tx: Database,
    input: { sessionId: string; turnSequence: number },
  ): Promise<number>;
  /** Every thread, a muted one too, whatever it reports. */
  enqueueDrainHeldNotice(
    tx: Database,
    input: { sessionId: string; turnSequence: number },
  ): Promise<number>;
  /** Once a turn, and a muted thread too: a person there allowed the call. */
  enqueueUnusedAllowNotice(
    tx: Database,
    input: { sessionId: string; turnSequence: number },
  ): Promise<number>;
};

/**
 * Has the thread told when a worker's new events say it stopped background
 * work to hand its slot to someone waiting, or the next turn to a new worker.
 */
export async function tellSeatStop(
  tx: Database,
  notices: SessionThreadNotices,
  at: { sessionId: string; attemptId: string },
  events: readonly { data: unknown }[],
): Promise<void> {
  for (const { data } of events) {
    if (stoppedBackgroundCommands(data) === null) continue;
    if (!stoppedForSeatHandover(data) && !stoppedForWorkerChange(data)) {
      continue;
    }
    await notices.enqueueSeatStopNotices(tx, {
      sessionId: at.sessionId,
      attemptId: at.attemptId,
    });
  }
}
