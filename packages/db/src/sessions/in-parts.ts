/**
 * How many posts or people one statement is asked of. PostgreSQL compiles a
 * statement it guesses costly, which takes it about a second each time; it
 * counts an array given to it, and judging a person is guessed at some 200.
 */
const AT_ONCE = 200;
/** The same of turns whose writers are read, each guessed at some 15. */
export const TURNS_AT_ONCE = 5_000;

export function* inParts<T>(rows: readonly T[], size = AT_ONCE) {
  for (let at = 0; at < rows.length; at += size) {
    yield rows.slice(at, at + size);
  }
}
