import { integer, text, timestamp } from "drizzle-orm/pg-core";

/** The `sessions` columns that count how its workers start. */
export const sessionRestoreColumns = {
  // Startups that failed before their worker was ready for input: a restore
  // not reported ready, or any claim that never asked for input. The attempt
  // is the one claimed and not yet ready; the count is consecutive, cleared by
  // a ready worker, and at its limit the session waits in recovery_required.
  // Until then no launch is made before retry_at. The reason is the last
  // failed attempt's. Named for the restores they first counted.
  restoreAttemptId: text("restore_attempt_id"),
  restoreFailureCount: integer("restore_failure_count").notNull().default(0),
  restoreRetryAt: timestamp("restore_retry_at", { withTimezone: true }),
  restoreFailureReason: text("restore_failure_reason"),
  restoreSuccessCount: integer("restore_success_count").notNull().default(0),
  // Since when every worker that asked for the session was one that cannot
  // carry what it holds. Null once one takes it.
  workerWaitSince: timestamp("worker_wait_since", { withTimezone: true }),
};
