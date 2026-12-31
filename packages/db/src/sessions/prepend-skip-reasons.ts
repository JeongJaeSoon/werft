/**
 * Why a cut-off turn's input was left out of the turn after it: the turn is
 * its continuation ([Continue]), whose input it already is; Slack or an owner
 * deleted its message; the web input it came from can no longer be read
 * where it is kept. `retry`: the turn is the platform's own run of the cut-off
 * turn's input again, which it already is. `emergency_stopped`: an emergency
 * stop of its channel cut it off; kept on turns of earlier releases alone.
 * `left_trace`: the cut-off turn left a trace of having reached outside, so
 * its input is not run again unasked; only a person's [Continue] goes on.
 * `edited_source`: its message was edited in Slack after the turn took it.
 */
export const PREPEND_SKIP_REASONS = [
  "continuation",
  "deleted_source",
  "unreadable_web_input",
  "emergency_stopped",
  "retry",
  "left_trace",
  "edited_source",
] as const;
export type PrependSkipReason = (typeof PREPEND_SKIP_REASONS)[number];
