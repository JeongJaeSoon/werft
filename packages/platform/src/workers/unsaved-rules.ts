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
  /** From the last turn's end while a person waits for the seat. */
  waitedMs: 10 * MINUTE_MS,
  /** From the last turn's end while nobody does. */
  unwaitedMs: 6 * HOUR_MS,
} as const;
