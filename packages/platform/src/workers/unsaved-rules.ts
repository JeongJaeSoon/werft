const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * When an idle worker whose saves keep failing gives its seat back without
 * them, by the storage clock. Not settings: how long a person's change is
 * kept is the same everywhere.
 */
export const UNSAVED_RULES = {
  /** From the last turn's end until the thread is told its saves fail. */
  tellAfterMs: 2 * MINUTE_MS,
  /**
   * The same while what stands in the way may end by itself, such as a
   * program the work left running.
   */
  tellWaitingAfterMs: 3 * HOUR_MS,
  /** From that telling until the worker may go, whoever waits. */
  toldMs: 10 * MINUTE_MS,
  /**
   * From when the inbox has the telling Slack never took until it counts as
   * told, for one who does not open it.
   */
  unseenMs: 24 * HOUR_MS,
  /** From the last turn's end while a person waits for the seat. */
  waitedMs: 10 * MINUTE_MS,
  /** From the last turn's end while nobody does. */
  unwaitedMs: 6 * HOUR_MS,
} as const;

/**
 * Whether a worker is told to go without what it cannot save. On since the
 * release after v0.6.20, the first to read `sessions.unsaved_turn_sequence`:
 * one that does not, still running beside this one or gone back to, holds
 * such a session for a decision, and none of those goes on from its last
 * checkpoint.
 */
export const LEAVES_UNSAVED: boolean = true;

/** A stretch of failing saves, which its thread is told of once. */
export type FailingSaves = {
  /** The pointer, which does not move while every save fails; null for none. */
  pointerRevision: number | null;
  /**
   * The last turn left unsaved before; null for none. A worker that failed
   * to save again after that is another stretch.
   */
  unsavedTurn: number | null;
};
