/** Days from the notice that an unused session is to be deleted to when it is. */
export const SESSION_CLEANUP_RESTORE_DAYS = 7;
/** How often the cleanup runs, across every replica. */
export const SESSION_CLEANUP_RUN_EVERY_MS = 60 * 60 * 1000;
/**
 * The most sessions one run books the deletion of; the rest stay due for a
 * later run. A starting value, not measured yet.
 */
export const SESSION_CLEANUPS_PER_RUN = 200;

/**
 * What one run of the cleanup did: sessions whose deletion it booked, bookings
 * it let go of (a recovery decision still open as their days ran out, a
 * line an emergency stop kept from its thread, nobody left to hear of it, or a
 * period turned off or made longer), ones it closed as their days ran out,
 * ones due but left because nobody would hear of it or their workspace holds
 * work no checkpoint covers, ones due but kept by what they wait on, and ones
 * that failed.
 */
export type SessionCleanupApplied = {
  periodDays: number;
  booked: number;
  released: number;
  closed: number;
  held: number;
  waiting: number;
  failed: number;
};

/** What was done with the sessions whose days ran out. */
export type SessionCleanupClosed = Pick<
  SessionCleanupApplied,
  "released" | "closed" | "held" | "waiting" | "failed"
>;

/** The sessions of a workspace a period would delete, and those booked. */
export type UnusedSessionsCounted = {
  due: number;
  /** There are more than `due`. */
  more: boolean;
  booked: number;
};

export interface SessionCleanup {
  /**
   * One run on the installation's period in days (0 is off): lets go the
   * bookings that period would not make, whose purge has not begun, books the
   * deletion of the sessions that came due, each hidden and its thread told
   * from then on, starts the days of those whose line went or failed, and
   * closes or lets go the ones whose days ran out. Null when another replica
   * ran within the hour, or when it is off with nothing booked to see to.
   * `onFailure` hears each session's error; the run goes on to the next.
   */
  apply(
    periodDays: number,
    onFailure?: (error: unknown) => void,
  ): Promise<SessionCleanupApplied | null>;
  /**
   * Lets go the bookings the period now would not make, then closes or lets go
   * every session whose days ran out, as `apply` does: for the purge, which
   * takes closed ones alone.
   */
  closeDue(
    periodDays: number,
    onFailure?: (error: unknown) => void,
  ): Promise<SessionCleanupClosed>;
  /**
   * Counts the sessions whose deletion the next runs would book if
   * `periodDays` were the period now, up to `atMost`.
   */
  unused(ask: {
    workspaceId: string;
    periodDays: number;
    atMost: number;
  }): Promise<UnusedSessionsCounted>;
}
