/** CheckpointPointer.parentRevision of a checkpoint that starts a history. */
export const CHECKPOINT_ROOT_PARENT = -1;

export type CheckpointPointer = {
  committedAt: Date;
  manifestRef: string;
  manifestSha256: string;
  /**
   * The object version of the manifest finalize verified (the checkpoint
   * ref's `manifest_version`). Restore reads exactly that version. Null or
   * absent for a checkpoint committed without one, which only an
   * `objectProtection: "unversioned"` deployment restores.
   */
  manifestVersion?: string | null;
  /**
   * The revision this checkpoint's state was built on: the pointer before
   * it, or the earlier revision a fallback restored. Null or
   * absent for revision 0 and for rows committed before it was recorded,
   * which read as the revision before. CHECKPOINT_ROOT_PARENT for the first
   * checkpoint after a start_fresh decision: it was built on no
   * earlier state, and a fallback must never walk into the retired history.
   */
  parentRevision?: number | null;
  revision: number;
  turnId: string | null;
  /**
   * True only for a checkpoint a `locked` finalize committed: every version
   * it names was hashed by that version and held before the pointer moved.
   * Server-owned; absent reads as false.
   */
  versionsHeld?: boolean;
};

/**
 * The identity a post-claim write is fenced on, as the worker protocol defines
 * it. It travels with the commit so the pointer update and the ownership check
 * happen in one transaction: an execution whose lease has been taken over must
 * not win the next revision just because it uploaded first.
 */
export type CheckpointFence = {
  attemptId: string;
  authRevision: number;
  executionGeneration: number;
  leaseEpoch: number;
  sessionId: string;
};

/**
 * The durable half of a checkpoint, as the checkpoint service reads it. The
 * pointer advances only in a turn's finalize (`WorkerUnitOfWork.finalizeAtomic`),
 * in the same transaction as the turn's terminal — the object store and the
 * database cannot share a transaction, so the pointer is what decides which
 * uploaded manifest is the session's truth.
 */
export interface CheckpointStore {
  readPointer(sessionId: string): Promise<CheckpointPointer | null>;
  /**
   * What a checkpoint this attempt commits now would record as its parent
   * (`CheckpointPointer.parentRevision`, null for the session's first), and
   * whether the session has a repository, its own or one it attached; null
   * when the session is gone.
   * Finalize counts the candidate's changes against that parent. Without
   * it no changes are counted.
   */
  checkpointBasis?(fence: CheckpointFence): Promise<{
    parentRevision: number | null;
    repository: boolean;
    /** It started without one, so its parent may be from before it had any. */
    attachedOnly?: boolean;
    /**
     * The parent's changes were merged onto a new base, so counting from the
     * parent would count the whole repository.
     */
    replacedBase?: boolean;
  } | null>;
  /**
   * The committed checkpoints below `belowRevision`, newest first, at most
   * `limit` of them: the generations a restore may fall back to when the
   * pointer's own checkpoint no longer verifies. Each entry is recorded the
   * way the pointer is, with the manifest version that revision committed.
   * Bounded on purpose — a session accumulates a row per checkpoint, and a
   * restore must not walk its whole history.
   */
  listCheckpoints(
    sessionId: string,
    options: { belowRevision: number; limit: number },
  ): Promise<CheckpointPointer[]>;
  /**
   * The distinct commits the session last pushed to each branch, newest
   * first, those whose end nobody learned included: what a remote may hold.
   * At most `limit` are returned, so a caller that passes its bound plus one can
   * tell that the set did not fit.
   */
  listPinnedCommits(sessionId: string, limit: number): Promise<string[]>;
  /**
   * The keys of the session's outputs past their end, which nobody is given
   * any more: true for one whose object is deleted or being deleted, which a
   * checkpoint that names it does without. A store without it ends none.
   */
  endedOutputs?(sessionId: string): Promise<ReadonlyMap<string, boolean>>;
  /**
   * The workspace bundle verifications that passed and were recorded for
   * these revisions, as `recordBundleVerdict` keyed them. A store offers
   * all three verdict methods or none; without them nothing is remembered.
   */
  listBundleVerdicts?(
    sessionId: string,
    revisions: readonly number[],
  ): Promise<Array<{ key: string; revision: number }>>;
  /**
   * The state of the checkpoint rows a pass on `revision` will depend on —
   * its own and those of `prerequisiteRevisions`, the checkpoints whose
   * bundles it builds on — read before the bundles are. Opaque: it is handed
   * back to `recordBundleVerdict`, which keeps the pass only if no row was
   * deleted, collected or re-pinned since, a change undone again included.
   */
  bundleVerdictBasis?(input: {
    prerequisiteRevisions: readonly number[];
    revision: number;
    sessionId: string;
  }): Promise<string>;
  /**
   * Remembers that the bundles of one committed checkpoint verified, under
   * `key` (`bundleVerdictKey`). Passes only: a failure is never recorded.
   * Kept only if the rows are as `basis` found them, every prerequisite has
   * a row, and the checkpoint's own is still the one judged — the same
   * manifest digest, not collected. Gone again when it or any prerequisite
   * is deleted, collected or re-pinned. Only the control plane calls it,
   * after verifying; nothing a worker sends is a key or reaches this.
   */
  recordBundleVerdict?(input: {
    basis: string;
    key: string;
    manifestSha256: string;
    prerequisiteRevisions: readonly number[];
    revision: number;
    sessionId: string;
  }): Promise<void>;
}
