/**
 * The other values a secret name stands over: a rule finds the one right
 * behind its name, and a pattern cannot say "and each one after it". Reads
 * the text once, whatever it holds.
 */
import { ADDRESS, SECRET_NAME } from "./secret-rules.ts";

type Place = { readonly start: number; readonly end: number };

// Also of several (`API keys:`), and of what is said to be whose
// (`Password (staging):`, `Token for staging:`). Bare `tokens` are what a model
// counts.
const NAMED = new RegExp(
  `(?:(?:api|access|auth)[ _-]tokens|authorization|cookies?|(?:secret|password|credential|(?:api|access|private)[ _-]?key)s|${SECRET_NAME})(?:[ \\t]*\\([^()\\n]{1,40}\\)|(?:[ \\t]+[^\\s:=]{1,20}){1,3})?["'\`*_)\\]]{0,4}[ \\t]*[:=]`,
  "gi",
);
const RUN_MIN = 10;
const RUN = /[!#-&(-;=?-[\]-_a-~]{10,}/g;
const LINK = new RegExp(ADDRESS);
// A word, a name in code (`updatedAt`, `toISOString`, `sha256Of`), a number.
const PLAIN =
  /^(?:[a-z]{0,20}[0-9]{0,4}(?:(?:[A-Z][a-z]{1,15}|[A-Z]{2,6}[a-z]{2,15})[0-9]{0,4}){0,7}(?:[A-Z]{1,6}[0-9]{0,4})?|[A-Z]{1,20}[0-9]{0,4}|[0-9]{1,8})$/;
/** Enough of a run to say what it is. */
const READ_MAX = 200;
/** How far behind its name a value is still taken for one of it. */
const REACH = 1_000;
const TURNS_MIN = 4;

/** How often small letters, capitals and digits take turns. */
function turnsIn(run: string): number {
  let turns = 0;
  let last = "";
  for (const [part] of run.matchAll(/[a-z]+|[A-Z]+|[0-9]+/g)) {
    if (last !== "") turns += 1;
    last = part;
  }
  return turns;
}

// The words of a name in code are longer than a letter or two, so it takes fewer
// turns than random characters of its length, and fewer still with a digit in it.
const isPlain = (part: string): boolean =>
  PLAIN.test(part) &&
  turnsIn(part) <=
    Math.max(TURNS_MIN, part.length * (/[0-9]/.test(part) ? 0.45 : 0.57));

function isRandom(run: string): boolean {
  const read = run.slice(0, READ_MAX);
  if (turnsIn(read) < TURNS_MIN || LINK.test(read)) return false;
  return !(read.match(/[0-9A-Za-z]+/g) ?? []).every(isPlain);
}

// What a text puts around a value; the rest of its marks may be part of it.
const BEFORE = "*([{|";
const BEHIND = "*)]}|.,;:!?";

export function* valuesAfterNames(
  text: string,
  /** By their start. */
  found: readonly Place[],
): Generator<Place> {
  const names = text.matchAll(NAMED);
  let name = names.next().value;
  let reach = 0;
  let next = 0;
  if (name === undefined) return;
  for (const { index, 0: run } of text.matchAll(RUN)) {
    const runEnd = index + run.length;
    let at = index < reach ? index : runEnd;
    while (name !== undefined && name.index + name[0].length < runEnd) {
      const behind = name.index + name[0].length;
      reach = behind + REACH;
      if (index < reach) at = Math.min(at, Math.max(index, behind));
      name = names.next().value;
    }
    // What a rule found is judged already; the rest of the run is not.
    while (at < runEnd) {
      while ((found[next]?.end ?? text.length) <= at) next += 1;
      const over = found[next];
      let start = at;
      let end = Math.max(at, Math.min(runEnd, over?.start ?? runEnd));
      at = end === runEnd ? runEnd : (over?.end ?? runEnd);
      while (start < end && BEFORE.includes(text.charAt(start))) start += 1;
      while (start < end && BEHIND.includes(text.charAt(end - 1))) end -= 1;
      if (end - start >= RUN_MIN && isRandom(text.slice(start, end))) {
        yield { start, end };
      }
    }
  }
}
