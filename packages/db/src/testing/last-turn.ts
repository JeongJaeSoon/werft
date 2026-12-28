import { LAST_TURN_LINE } from "../sessions/last-turn-error.ts";

/** An input without the line on why the turn before failed, for a test of the
 * other lines: last-turn-error.test.ts has that one. */
export const withoutLastTurn = (message: string): string => {
  const [before = "", after] = message.split(`${LAST_TURN_LINE}\n`);
  return after === undefined
    ? message
    : before + after.slice(after.indexOf("\n\n") + 2);
};
