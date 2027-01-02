/**
 * How many calls one API process takes from one attempt's token in a window,
 * its heartbeats apart; past it a call is answered 429 until the window ends.
 * docs/architecture/worker-calls.md says why these values.
 */
export const WORKER_CALLS_PER_WINDOW = 3_000;
export const WORKER_CALL_WINDOW_MS = 10_000;
