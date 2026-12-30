import { type SQL, sql } from "drizzle-orm";
import type { ClosedWorkParticipation } from "./handed-participation.ts";

/**
 * Which of a session's threads its activity is read through: its open ones,
 * for a task's time rules, or any it had, for the cleanup of sessions long
 * unused, where a person's post to a closed session's thread keeps it.
 */
export type ThreadScope = "open" | "any";

/**
 * The part a surface has in closing tasks: the activity of a task's threads,
 * and when the task was handed to its first one. Each is SQL over the
 * sessions row the close names `s`, so it reads in the close's own
 * statement.
 */
export type SessionCloseParticipation = ClosedWorkParticipation & {
  /**
   * When something came into the session's threads of `threads` that keeps
   * it alive, one value per kind (null when none came); none for a surface
   * with no threads.
   */
  threadActivityAt(session: "s", threads: ThreadScope): readonly SQL[];
  /**
   * Whether any thread the session had still keeps the input of a message
   * never answered (boolean), which the cleanup leaves the session for.
   */
  keepsUnansweredInput(session: "s"): SQL;
  /**
   * Whether the session waits for something outside to carry on (boolean),
   * which its pull requests then do not close it before. One no person asked
   * for counts only while it is at work, or `unaskedToo`.
   */
  hasOpenWait(session: "s", unaskedToo?: boolean): SQL;
  /**
   * Whether the agent is still to look at the session's thread again
   * (boolean), which the cleanup leaves the session for.
   */
  isLookedBackAt(session: "s"): SQL;
  /** Whether the session was handed to no thread of its own (boolean). */
  notHandedOff(session: "s"): SQL;
  /** When it was handed to its first thread of its own (null for never). */
  handedOffAt(session: "s"): SQL;
};

/** For an installation no surface takes part in: no thread, no hand-off. */
export const closeWithoutSurface: SessionCloseParticipation = {
  async workClosed() {},
  threadActivityAt() {
    return [];
  },
  keepsUnansweredInput() {
    return sql`FALSE`;
  },
  hasOpenWait() {
    return sql`FALSE`;
  },
  isLookedBackAt() {
    return sql`FALSE`;
  },
  notHandedOff() {
    return sql`TRUE`;
  },
  handedOffAt() {
    return sql`NULL`;
  },
};

/** Refuses a close without its surface's part, before any statement. */
export function refuseCloseWithoutSurface(
  close: SessionCloseParticipation,
): void {
  if (
    typeof close?.workClosed !== "function" ||
    typeof close.threadActivityAt !== "function" ||
    typeof close.keepsUnansweredInput !== "function" ||
    typeof close.hasOpenWait !== "function" ||
    typeof close.isLookedBackAt !== "function" ||
    typeof close.notHandedOff !== "function" ||
    typeof close.handedOffAt !== "function"
  ) {
    throw new Error("a task close needs its surface's part");
  }
}
