import type { CheckpointStore } from "./checkpoint-store.ts";

/** One stored write of a key, or the delete marker a key-level delete left. */
export type StoredObjectVersion = {
  deleteMarker: boolean;
  key: string;
  version: string;
};

/**
 * What garbage collection needs from the object store beyond reading: every
 * version under a prefix, and the one operation that ends a version for
 * good. Kept apart from `CheckpointObjectStore` because the worker is handed
 * that one, and whoever can release a hold can undo every hold a checkpoint
 * relies on.
 */
export interface CheckpointObjectCollector {
  listVersions(prefix: string): Promise<StoredObjectVersion[]>;
  /**
   * Lifts the legal hold, then deletes that version itself — not the key, which
   * would only stack a delete marker on top of it. A delete marker has no hold
   * to lift and is deleted the same way.
   */
  purge(entry: StoredObjectVersion): Promise<void>;
}

export type CheckpointCollectionFences = {
  /**
   * Attempts of the session that can never commit again: ended, or bound to
   * an epoch, generation or auth revision the session has moved past. Each
   * of those only ever moves forward, so an attempt that is here once stays
   * here — which is what lets a collector read this before listing objects.
   */
  fencedAttemptIds: ReadonlySet<string>;
  /** `sessions.checkpoint_fallback_revision`: a fallback restore's base. */
  fallbackRevision: number | null;
  /**
   * `sessions.execution_generation`. Only ever moves forward, and an attempt
   * of an earlier generation is fenced, so no generation below it can commit
   * again.
   */
  executionGeneration: number;
};

export interface CheckpointCollectionStore
  extends Pick<CheckpointStore, "listCheckpoints" | "readPointer"> {
  /** null when the session does not exist. */
  readCollectionFences(
    sessionId: string,
  ): Promise<CheckpointCollectionFences | null>;
  /** The revisions a fork still waiting on its copy was asked from. */
  readForkPinnedRevisions(sessionId: string): Promise<number[]>;
  /**
   * Revisions that were the session's pointer, or the fallback base it ran
   * on, when its context was given up (start_fresh, a restart), and that no
   * collection has ended: every one ever retired, not the last alone. No
   * later checkpoint is built on them, so only this names them.
   */
  readRetiredRevisions(sessionId: string): Promise<number[]>;
  /**
   * Records that every committed revision up to `throughRevision`, other
   * than `keep`, is no longer restorable, before its objects go: a backup
   * then skips those rows instead of refusing over their missing objects.
   * Returns how many rows it newly marked.
   */
  markCollected(
    sessionId: string,
    options: { keep: readonly number[]; throughRevision: number },
  ): Promise<number>;
  /**
   * Records that the objects of the collected revisions `markCollected`
   * names with the same options are deleted, once every delete of the pass
   * succeeded: output usage stops counting them only then. A pass that fails
   * leaves them counted until one succeeds.
   */
  markPurged(
    sessionId: string,
    options: { keep: readonly number[]; throughRevision: number },
  ): Promise<void>;
  /**
   * Marks the session's outputs past their end as deleted, and returns the
   * keys of every one marked by now, which no checkpoint keeps any more.
   * Nothing takes a mark back. A dry run marks none, and returns those a
   * real one would with them.
   */
  endOutputs(
    sessionId: string,
    options: { dryRun: boolean },
  ): Promise<ReadonlySet<string>>;
  /** Records that the objects `endOutputs` named are gone from the store. */
  outputsPurged(sessionId: string, keys: ReadonlySet<string>): Promise<void>;
  /**
   * Session ids in ascending order, strictly after `after` when given,
   * leaving out the sessions `settleCollection` settled, but for those with
   * an output to delete.
   */
  listSessionIds(options: {
    after: string | null;
    limit: number;
  }): Promise<string[]>;
  /**
   * Called once a pass collected the session: leaves it out of later passes
   * when nothing there can become collectible again (closed long enough that
   * no worker can still write, no open push request pinning a revision).
   * Whether it did.
   */
  settleCollection(sessionId: string): Promise<boolean>;
}
