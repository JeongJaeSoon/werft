/**
 * How many times one shape in a row (turn on turn, or every other turn)
 * makes work that repeats stop for a person: bot talk, woken waits, and what
 * two agents say to each other over a handoff.
 */
export const REPEAT_RUN_STOP_TIMES = 3;

/** How long talk with no person and no progress goes on before one is waited for. */
export const REPEAT_RUN_QUIET_MS = 30 * 60_000;

/** Text as compared: no mentions, links or runs of white space. */
export function plain(text: string): string {
  return text
    .replace(/<[@#!][^>]*>/g, " ")
    .replace(/<https?:[^>]*>/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/@\S+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * How many times the last shape came in the run that ends with it: from the
 * run's third shape on, each is the shape before it or the one before that
 * (A A A, or A B A B A), so work that swings between two failures counts as
 * repeating too.
 */
export function repeatRunTimes(shapes: readonly string[]): number {
  let start = 0;
  for (let i = 2; i < shapes.length; i += 1) {
    if (shapes[i] !== shapes[i - 1] && shapes[i] !== shapes[i - 2]) {
      start = i - 1;
    }
  }
  const last = shapes.at(-1);
  return shapes.slice(start).filter((shape) => shape === last).length;
}
