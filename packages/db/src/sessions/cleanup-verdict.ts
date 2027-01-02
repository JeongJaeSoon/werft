import type { SESSION_CLEANUP_STATES } from "./schema-cleanups.ts";

/** Where a session stands in the cleanup of sessions long unused; "none" has no row. */
export type CleanupState = "none" | (typeof SESSION_CLEANUP_STATES)[number];

/**
 * What keeps a session that is due: an owner hid it, a person's answer it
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
 * What the cleanup reads of a session, under its lock. The days are judged in
 * SQL against its last use, raised to when it was let go of if it was.
 */
export type CleanupFacts = {
  /** The installation's period is set (not 0). */
  on: boolean;
  state: CleanupState;
  /** Unused for the whole period. */
  due: boolean;
  keep: CleanupKeep;
};

/**
 * What the cleanup does with a session: book its deletion, wait on what keeps
 * it (counted), or nothing. One that an earlier release told it would be
 * hidden is in use as any other.
 */
export type CleanupVerdict = "book" | "wait" | "none";

export function cleanupVerdict(facts: CleanupFacts): CleanupVerdict {
  const booked =
    facts.state === "deleted" ||
    facts.state === "purging" ||
    facts.state === "purged";
  if (booked || !facts.on || !facts.due) return "none";
  return facts.keep === "none" ? "book" : "wait";
}
