import type { SESSION_CLEANUP_STATES } from "./schema-cleanups.ts";

/** Where a session stands in the cleanup of sessions long unused; "none" has no row. */
export type CleanupState = "none" | (typeof SESSION_CLEANUP_STATES)[number];

/**
 * What keeps a session that is due: an admin hid it, a person's answer it
 * waits on, work running for it, a recovery decision, an input of its thread
 * kept unanswered, or a wait it has open.
 */
export type CleanupKeep =
  | "none"
  | "hidden"
  | "person"
  | "running"
  | "recovery"
  | "unanswered_input"
  | "open_wait";

/**
 * What the cleanup reads of a session, under its lock. The times are judged
 * in SQL against its last use, raised to when it was restored if it was.
 */
export type CleanupFacts = {
  /** The installation's period is set (not 0). */
  on: boolean;
  state: CleanupState;
  /** Unused for the period less the notice days. */
  noticeDue: boolean;
  /** Unused for the whole period. */
  deleteDue: boolean;
  /** Used after its notice was given. */
  usedSinceNotice: boolean;
  /** Its notice is known sent, known not to go, or had no thread to go to. */
  noticeSettled: boolean;
  /** Its notice days ran out from when the notice settled. */
  deleteAfterPassed: boolean;
  keep: CleanupKeep;
};

/**
 * What the cleanup does with a session: tell it, let a notice go, hide it
 * (deleted: kept whole, restorable, and nothing is closed), wait on what
 * keeps it (counted), or nothing.
 */
export type CleanupVerdict = "notify" | "release" | "delete" | "wait" | "none";

export function cleanupVerdict(facts: CleanupFacts): CleanupVerdict {
  switch (facts.state) {
    case "none":
    case "restored":
      if (!facts.on || !facts.noticeDue) return "none";
      return facts.keep === "none" ? "notify" : "wait";
    case "notified":
      // Turned off, used again or no longer due on a longer period: the
      // notice goes quietly, and a later one is a new notice.
      if (!facts.on || facts.usedSinceNotice || !facts.noticeDue) {
        return "release";
      }
      if (facts.keep !== "none") return "wait";
      return facts.noticeSettled && facts.deleteAfterPassed && facts.deleteDue
        ? "delete"
        : "none";
    default:
      // Deleted on: the purge job and a restore move it, not this pass.
      return "none";
  }
}
