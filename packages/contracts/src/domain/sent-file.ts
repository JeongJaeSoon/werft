// A file the agent picked to go under its answer in Slack.

/** The files one turn may pick, which is also what one post of them holds. */
export const SENT_FILES_MAX = 10;

/**
 * `picked`: named by the agent, its worker has not looked at it. `clear`: the
 * worker found nothing that holds it back. `uploaded`: Slack holds its bytes
 * and nobody sees them until the post that names it. `posted` and `kept` are
 * the ends; `kept` stays in the session alone and has a reason.
 */
export const SENT_FILE_STATE_VALUES = [
  "picked",
  "clear",
  "uploaded",
  "posted",
  "kept",
] as const;
export type SentFileState = (typeof SENT_FILE_STATE_VALUES)[number];

/** What a worker finds of a file it holds back; the server takes no other. */
export const SENT_FILE_CHECK_VALUES = [
  // Its name or contents have a value the session was given as a secret.
  "secret",
  // Locked, broken, of a form that cannot be opened, or the check did not end.
  "unchecked",
] as const;

/**
 * What kept an `unchecked` file from being checked: a password on it, its size,
 * or a form that is broken or not known.
 */
export const UNCHECKED_WHY_VALUES = ["locked", "too_large", "form"] as const;
export type UncheckedWhy = (typeof UNCHECKED_WHY_VALUES)[number];

/** Why a file the agent picked was not put in Slack. */
export const SENT_FILE_KEPT_VALUES = [
  ...SENT_FILE_CHECK_VALUES,
  // Past what the session keeps of its `out/`.
  "too_large",
  // Not in the turn's `out/` when it ended.
  "missing",
  // Its thread's channel is shared with another organization, or may be.
  "shared",
  // The answer it goes under did not go out, or its thread takes no more.
  "no_answer",
  // Someone who reads the thread now may not read what the session read.
  "withheld",
  // The app may not post files.
  "no_permission",
  // Slack did not take it.
  "refused",
  // Slack may have it: the call that posts it had no answer.
  "unsure",
  // An emergency stop came before it was in Slack.
  "stopped",
] as const;
export type SentFileKept = (typeof SENT_FILE_KEPT_VALUES)[number];
