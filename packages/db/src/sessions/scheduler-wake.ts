import { notifyAfterCommit } from "../commit-notices.ts";
import type { Database } from "../queries.ts";

/**
 * The channel the scheduler's pass loop listens on, so a pass starts when
 * there is work rather than at its next interval. A notice only hurries a
 * pass along: the tables stay the source of truth, and the interval still
 * runs passes for any notice that is lost.
 */
export const SCHEDULER_WAKE_CHANNEL = "scheduler_wake";

/**
 * Why the scheduler was woken. `queued`: a session joined the line for a
 * worker, or the repository config its launch waited on was read.
 * `released`: a worker gave its binding up, so its execution is about to end
 * and its slot can go back. No ids: the pass reads its tables.
 */
export type SchedulerWake = "queued" | "released";

/** Told of the caller's transaction: it goes out once that has committed. */
export async function wakeScheduler(
  tx: Database,
  why: SchedulerWake,
): Promise<void> {
  await notifyAfterCommit(tx, SCHEDULER_WAKE_CHANNEL, why);
}
