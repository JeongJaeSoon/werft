/**
 * The other values a secret name stands over: a rule finds the one right
 * behind its name, and a pattern cannot say "and each one after it". No limit
 * of time holds here, so each part of the text is read a fixed number of times.
 */
import { ADDRESS, MODEL_TOKENS, SECRET_NAME } from "./secret-rules.ts";

type Place = { readonly start: number; readonly end: number };

const CLOSES = "[\"'`*_)\\]]{0,4}[ \\t]*";
// Also of several (`API keys:`), and of what is said to be whose
// (`Password (staging):`, `Token for staging:`).
const NAME = new RegExp(
  `(?:(?:api|access|auth)[ _-]tokens|authorization|cookies?|(?:secret|password|credential|(?:api|access|private)[ _-]?key)s|${SECRET_NAME})(?:[ \\t]*\\([^()\\n]{1,40}\\)|(?:[ \\t]+[^\\s:=]{1,20}){1,3})?${CLOSES}[:=]`,
  "gi",
);
// What an id is of, when it is of no secret: `session_id`, `Request`, `key id`.
const OBJECT =
  "(?:(?<![A-Za-z])ids?|(?:key|token|secret|credential)[ _-]?ids?|(?:agent|commit|conversation|event|job|message|request|run|session|task|trace|turn|user|workspace)(?:[ _-]?ids?)?)";
// A name with anything else behind it, up to its colon or the end of the
// sentence: `API_KEY_STAGING`, `Password 2, for the new server`. And `tokens`,
// but for those of a model: `input_tokens`, `cacheCreationInputTokens`.
const LONGER_NAME = new RegExp(
  `(?<!${MODEL_TOKENS}[ _-]?(?=tokens?))(?:authorization|cookie|${SECRET_NAME})(?:\\([^()\\n]{1,60}\\)|[.!?](?=\\S)|[^().!?。:：=\\n{}<>|;]){0,60}(?=[:：=])(?<!${OBJECT}${CLOSES})[:：=]`,
  "gi",
);
const OF_AN_OBJECT = new RegExp(
  `${OBJECT}${CLOSES}[:：= \\t][ \\t]*["'\`*([{|]{0,4}$`,
  "i",
);
// Tokens are also what a model counts: `Tokens: 1,234 in`, `~12k`. The number
// of an item in a list counts nothing.
const COUNT =
  /(?<![\w.,-])(?![0-9]{1,2}[.)][ \t])[0-9][0-9.,_]*[km%]?(?![\w-])/i;
const RUN_MIN = 10;
const RUN = /[!#-&(-;=?-[\]-_a-~]{10,}/g;
const LINK = new RegExp(ADDRESS);
const UUID =
  /(?<![0-9A-Za-z])[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?![0-9A-Za-z])/i;
// A word, a name in code (`updatedAt`, `toISOString`, `sha256Of`), a number.
const PLAIN =
  /^(?:[a-z]{0,20}[0-9]{0,4}(?:(?:[A-Z][a-z]{1,15}|[A-Z]{2,6}[a-z]{2,15})[0-9]{0,4}){0,7}(?:[A-Z]{1,6}[0-9]{0,4})?|[A-Z]{1,20}[0-9]{0,4}|[0-9]{1,8})$/;
/** Enough of a run to say what it is. */
const READ_MAX = 200;
/** How far behind its name a value is still taken for one of it. */
const REACH = 1_000;
/** The same behind a longer name, and behind each value of it. */
const LONGER_NAME_REACH = 100;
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
  if (LINK.test(read)) return false;
  if (UUID.test(read)) return true;
  if (turnsIn(read) < TURNS_MIN) return false;
  return !(read.match(/[0-9A-Za-z]+/g) ?? []).every(isPlain);
}

/** More than an object's name takes with the marks around it. */
const OBJECT_MAX = 100;

/** Whether the value at `start` has a name of its own, which is no secret's. */
const isOfAnObject = (text: string, { start, end }: Place): boolean => {
  const read = text.slice(start, end);
  const own =
    start + Math.max(...[":", "：", "="].map((at) => read.lastIndexOf(at))) + 1;
  return OF_AN_OBJECT.test(
    text.slice(Math.max(0, start - 40, own - OBJECT_MAX), own),
  );
};

// What a text puts around a value; the rest of its marks may be part of it.
const BEFORE = "*([{|";
const BEHIND = "*)]}|.,;:!?";

/**
 * Gives the random values between two places of one run. What `found` holds is
 * judged already; the rest of the run is not. Asked from the start of the text
 * to its end.
 */
function valuesBeside(text: string, found: readonly Place[]) {
  let next = 0;
  return function* (from: number, runEnd: number): Generator<Place> {
    let at = from;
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
  };
}

/** The values behind a secret name alone. `found` is by their start. */
export function* valuesAfterNames(
  text: string,
  found: readonly Place[],
): Generator<Place> {
  const names = text.matchAll(NAME);
  let name = names.next().value;
  let reach = 0;
  if (name === undefined) return;
  const valuesIn = valuesBeside(text, found);
  for (const { index, 0: run } of text.matchAll(RUN)) {
    const runEnd = index + run.length;
    let at = index < reach ? index : runEnd;
    while (name !== undefined && name.index + name[0].length < runEnd) {
      const behind = name.index + name[0].length;
      reach = behind + REACH;
      if (index < reach) at = Math.min(at, Math.max(index, behind));
      name = names.next().value;
    }
    yield* valuesIn(at, runEnd);
  }
}

/**
 * Those behind a secret name with more words to it, which may be the name of
 * something else by its end: a count or an object's value there is left.
 */
export function* valuesAfterLongerNames(
  text: string,
  found: readonly Place[],
): Generator<Place> {
  const names = text.matchAll(LONGER_NAME);
  let name = names.next().value;
  // Of the last name: where its values may stand, and what it counts.
  let last = { from: 0, reach: 0, counts: false };
  if (name === undefined) return;
  const valuesIn = valuesBeside(text, found);
  for (const { index, 0: run } of text.matchAll(RUN)) {
    const runEnd = index + run.length;
    let at = index < last.reach ? index : runEnd;
    while (name !== undefined && name.index + name[0].length < runEnd) {
      const from = name.index + name[0].length;
      last = {
        from,
        reach: from + LONGER_NAME_REACH,
        counts: /^token/i.test(name[0]),
      };
      if (index < last.reach) at = Math.min(at, Math.max(index, from));
      name = names.next().value;
    }
    for (const value of valuesIn(at, runEnd)) {
      if (value.start >= last.reach) break;
      if (last.counts && COUNT.test(text.slice(last.from, value.start))) {
        last.reach = 0;
        break;
      }
      if (isOfAnObject(text, value)) continue;
      last = {
        ...last,
        from: value.end,
        reach: value.end + LONGER_NAME_REACH,
      };
      yield value;
    }
  }
}
