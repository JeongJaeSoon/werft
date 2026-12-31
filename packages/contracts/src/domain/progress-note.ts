/** The longest one part of a progress note may be, in characters. */
export const PROGRESS_TEXT_MAX = 600;
/** The longest name of one step: it shares a line with its number. */
export const PROGRESS_STEP_TITLE_MAX = 120;
/** The most steps a note may have: the list Slack draws holds no more. */
export const PROGRESS_STEPS_MAX = 50;
/** The longest name of what the work is blocked on: it shares one line. */
export const PROGRESS_BLOCKED_ON_MAX = 40;

export const PROGRESS_STEP_STATE_VALUES = ["done", "now", "left"] as const;
export type ProgressStep = {
  title: string;
  state: (typeof PROGRESS_STEP_STATE_VALUES)[number];
};

/** A session's progress note, each part in the agent's own words. */
export type ProgressNoteText = {
  /** The job's steps in order. Absent from a note an earlier release wrote. */
  steps?: ProgressStep[];
  /** Only in an earlier release's note: what it will do, before its `now`. */
  plan: string | null;
  /** With `steps`, the title of the current one, for an earlier release. */
  now: string | null;
  changed: string | null;
  learned: string | null;
  /** The thing, not the person, that keeps the work from going on. */
  blockedOn: string | null;
};

/** The note's steps; an earlier release's note is one step in its words. */
export function progressSteps(note: ProgressNoteText): readonly ProgressStep[] {
  if (note.steps !== undefined) return note.steps;
  const title = note.now ?? note.plan;
  return title === null ? [] : [{ title, state: "now" }];
}

/** The step the work is at: the one under way, else the first one left. */
export const currentProgressStep = (
  steps: readonly ProgressStep[],
): ProgressStep | undefined =>
  steps.find(({ state }) => state === "now") ??
  steps.find(({ state }) => state === "left");
