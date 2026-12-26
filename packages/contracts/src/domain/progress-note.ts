/** The longest one part of a progress note may be, in characters. */
export const PROGRESS_TEXT_MAX = 600;
/** The longest name of what the work is blocked on: it shares one line. */
export const PROGRESS_BLOCKED_ON_MAX = 40;

/** A session's progress note, each part in the agent's own words. */
export type ProgressNoteText = {
  /** What it understood and will do, before it has a `now`. */
  plan: string | null;
  now: string | null;
  changed: string | null;
  learned: string | null;
  /** The thing, not the person, that keeps the work from going on. */
  blockedOn: string | null;
};
