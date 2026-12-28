import type { AdmissionState } from "./session.ts";

// No runtime import, zod included: the web console takes these as values
// through @werft-ai/core's root entry, which ships no schema library.
//
// One list per question asked of a session's admission. A new question gets
// its own name here, not a copy of a list that happens to hold the same states.

/** Is it ended, or on its way there, whatever its status says? */
export const ENDED_ADMISSION_STATES: readonly AdmissionState[] = [
  "stopping",
  "stopped",
  "closing",
  "closed",
];

/**
 * Is its work closed? Any other is work still open, an idle, paused or stopped
 * session included: a reply to its thread is the work's to take.
 */
export const CLOSING_ADMISSION_STATES: readonly AdmissionState[] = [
  "closing",
  "closed",
];

/** Does it never come back? Everything else is resumed into the same session. */
export const FINAL_ADMISSION_STATES: readonly AdmissionState[] = ["closed"];

/** Does its work stand still until somebody resumes it? */
export const HALTED_ADMISSION_STATES = [
  "stopping",
  "stopped",
  "pausing",
  "paused",
] as const satisfies readonly AdmissionState[];

/** Is it on the way to a state that takes different commands? */
export const MOVING_ADMISSION_STATES: readonly AdmissionState[] = [
  "pausing",
  "resuming",
  "stopping",
];

/** Is it under a session list's "ended" tab? */
export const LISTED_ENDED_ADMISSION_STATES: readonly AdmissionState[] = [
  "closed",
  "stopped",
];

/** Every other state: at rest there, a session waits for the next message. */
export const LISTED_OPEN_ADMISSION_STATES: readonly AdmissionState[] = [
  "active",
  "pausing",
  "paused",
  "resuming",
  "recovery_required",
  "stopping",
  "closing",
];

/** Does it say nothing beyond the session's status? */
export const QUIET_ADMISSION_STATES: readonly AdmissionState[] = [
  "active",
  "closed",
];
