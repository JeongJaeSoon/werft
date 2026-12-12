/** Days from a session's notice settling to the earliest it is deleted. */
export const SESSION_CLEANUP_NOTICE_DAYS = 7;
/** Days a deleted session is kept whole, restorable, before it is purged. */
export const SESSION_CLEANUP_RESTORE_DAYS = 7;
/** How often the cleanup runs, across every replica. */
export const SESSION_CLEANUP_RUN_EVERY_MS = 60 * 60 * 1000;
/**
 * The most sessions one run tells, and the most it deletes; the rest stay
 * due for a later run. A starting value, not measured yet.
 */
export const SESSION_CLEANUPS_PER_RUN = 200;

/**
 * What one run of the cleanup did: sessions told, notices let go, sessions
 * deleted (hidden, kept whole), deleted ones closed as their restore days ran
 * out, deleted ones put back as those days ran out with a push request or a
 * recovery decision still open, ones due but left because their workspace
 * holds work no checkpoint covers, ones due but kept by what they wait on,
 * and ones that failed.
 */
export type SessionCleanupApplied = {
  periodDays: number;
  notified: number;
  released: number;
  deleted: number;
  closed: number;
  deferred: number;
  held: number;
  waiting: number;
  failed: number;
};

export interface SessionCleanup {
  /**
   * One run on the installation's period in days (0 is off): settles the
   * notices whose line went or failed, lets go the notices of sessions used
   * again or no longer due, tells the sessions that came due, deletes the
   * ones whose notice days ran out, and puts back or closes the deleted ones
   * whose restore days ran out. Null when another replica ran within the hour, or when it
   * is off with nothing told or deleted to see to. `onFailure` hears each
   * session's error; the run goes on to the next.
   */
  apply(
    periodDays: number,
    onFailure?: (error: unknown) => void,
  ): Promise<SessionCleanupApplied | null>;
}
