// Why a wait is held. Apart from waits.ts so the session attention schema
// that names them does not carry the rest of the wait words into every
// bundle of the core's schemas.

/**
 * Why a wait stopped without ending: its woken turns failed the same way
 * three times (`same_failure`), the agent's budget no longer takes its own
 * work (`budget`), or the work it would wake is stopped (`work_stopped`).
 */
export const WAIT_HELD_REASON_VALUES = [
  "same_failure",
  "budget",
  "work_stopped",
] as const;
export type WaitHeldReason = (typeof WAIT_HELD_REASON_VALUES)[number];
