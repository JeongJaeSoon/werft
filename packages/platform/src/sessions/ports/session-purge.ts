/**
 * The most sessions one run of the purge claims; the rest stay due for a
 * later run. A starting value, not measured yet.
 */
export const SESSION_PURGES_PER_RUN = 200;
/** The most rows one statement deletes from a table that grows with use. */
export const SESSION_PURGE_ROWS_PER_STATEMENT = 5_000;
/** How long a claim stands before another run may take a stopped purge over. */
export const SESSION_PURGE_CLAIM_MS = 15 * 60 * 1000;

/** A session a run claimed; `takenOver` from a run that stopped part way. */
export type SessionPurgeClaim = { sessionId: string; takenOver: boolean };

/** The most sessions of an earlier release one run goes over again. */
export const SESSIONS_CLEARED_AGAIN_PER_RUN = 1_000;

/**
 * The rows one call deleted or emptied: events, turns emptied to their
 * skeleton, checkpoints, and every other table together.
 */
export type SessionPurgeRows = {
  events: number;
  turns: number;
  checkpoints: number;
  other: number;
};

/**
 * What became of the session's objects: snapshot objects and archived event
 * objects deleted, and those known left behind. "not_counted" where the
 * store was not read, so nothing says how many are left.
 */
export type SessionPurgeObjects = {
  objects: number;
  archiveObjects: number;
  objectsLeft: number | "not_counted";
};

/**
 * The purge of sessions deleted as long unused, in three steps a caller runs
 * in order for each session: claim, rows, finish. Its objects go between the
 * claim and the rows, so no row that counts stored bytes outlives a failed
 * delete of them. Every step gives the same result run again.
 */
export interface SessionPurge {
  /**
   * Claims the deleted sessions whose restore days ran out and that are
   * closed with nothing keeping them, and takes over the claims of runs that
   * stopped. `waiting` counts the ones due but not ready. `onFailure` hears
   * each session's error; the run goes on to the next.
   */
  claim(
    onFailure?: (error: unknown) => void,
  ): Promise<{ claimed: SessionPurgeClaim[]; waiting: number }>;
  /**
   * Deletes the content rows of a session being purged and empties the rows
   * that stay as a skeleton. Refused for a session that is not being purged,
   * nor one of `purgedBefore`.
   */
  rows(sessionId: string): Promise<SessionPurgeRows>;
  /**
   * Ends the purge: the session row emptied to its skeleton, the state and
   * the receipt in one transaction. False when another run ended it first.
   */
  finish(
    claim: SessionPurgeClaim,
    done: { rows: SessionPurgeRows; objects: SessionPurgeObjects },
  ): Promise<boolean>;
  /** The sessions an earlier release purged, which may have left something. */
  purgedBefore(): Promise<string[]>;
  /** Nothing is left of one of them: it is not gone over again. */
  cleared(sessionId: string): Promise<void>;
}
