import { admissionBy } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { sessions } from "../schema.ts";

/**
 * Whether the session, as its row reads before the update, failed or waits on
 * a recovery decision. Closing overwrites both, so it is kept beside them.
 */
const unfinished = sql<boolean>`(${sessions.status} = 'failed' OR ${sessions.admissionState} = 'recovery_required')`;

/**
 * What every update that makes a session `closed` sets, the one place that
 * writes it (admission-writes.test.ts). `by` says who closed it: a task's own
 * `rule`; `other`, a person or the server for one, which leaves
 * `closed_unfinished` null; or `drain`, the end of a close begun earlier
 * (closingSession), a rule's judged on what the drain's last turn left:
 * unfinished in a `cut_drain`, whose worker went away under that turn.
 */
export function closedSession(by: "rule" | "other" | "drain" | "cut_drain") {
  return {
    ...admissionBy(
      "closed",
      "close",
      "terminate",
      "recovery_close",
      "worker_gone",
      "task_ended",
      "purged",
    ),
    status: "stopped" as const,
    closedUnfinished:
      by === "rule"
        ? unfinished
        : by === "other"
          ? null
          : sql<
              boolean | null
            >`CASE WHEN ${sessions.closedUnfinished} IS NOT NULL THEN ${by === "cut_drain" ? sql`true` : unfinished} END`,
  };
}

/** A close that waits for its worker: a rule's is marked for the drain's end. */
export function closingSession(by: "rule" | "other") {
  return {
    ...admissionBy("closing", "close", "task_ended"),
    closedUnfinished: by === "rule" ? false : null,
  };
}
