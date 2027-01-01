/**
 * The one way Werft looks for secrets in a text. The rules and the search are
 * `@94soon/secret-filter`'s, with Werft's own rules beside them; every place
 * that hides or refuses a secret asks here and says what the answer is for.
 *
 * Imports only files beside it and the package, so the egress proxy, whose
 * image holds no other package of the repository, copies them in.
 */
import {
  Filter,
  type FindOptions,
  type Found,
  SecretFilterError,
} from "@94soon/secret-filter";
import { WERFT_RULES } from "./secret-rules.ts";
import {
  valuesAfterLongerNames,
  valuesAfterNames,
} from "./values-after-names.ts";

export { type Found, SecretFilterError };
export type SecretFilterErrorCode = SecretFilterError["code"];

/**
 * What the search is for, and so how sure a finding has to be:
 *
 * - `shapes`: a value that its shape alone gives away. For what an agent
 *   reads, where `password: ...` in a document is prose.
 * - `answer`: also the value of a setting with a telling name, and the random
 *   ones that follow it. For what a person reads: the rest of the text stays
 *   as it was written.
 * - `log`: also what may be the login of an address or follow `Bearer`.
 * - `code`: every shape, and whatever a rule of gitleaks finds. For what goes
 *   to a repository or comes from one and is refused whole: a push, a pull
 *   request, a skill. The value of a setting alone is no reason there:
 *   `token: input.token` is code.
 * - `file`: the same and the value of a setting. For a file an agent sends.
 */
export type SecretUse = "shapes" | "answer" | "log" | "file" | "code";

export type FindSecretsOptions = {
  /**
   * Only for a file, and never the name its author gave it: the package skips
   * some names as a whole, such as those of lock files.
   */
  readonly path?: string;
  /** In place of `INLINE_LIMIT_MS`, where nothing else waits on the thread. */
  readonly timeLimitMs?: number;
};

/**
 * The most work one search, or all that `inOneLimit` holds, does on the thread
 * it runs on. An ordinary text of 40 KB takes some 2 ms. Time the thread stood
 * still, waiting for a CPU, is not counted: it says nothing of the text.
 */
export const INLINE_LIMIT_MS = 30;
/** For a whole file or known values, on a thread that serves no requests. */
export const FILE_LIMIT_MS = 5_000;
/**
 * No text this short takes long whatever it holds, nor do several that are
 * this short all together. What does take long was held up by something else,
 * and is waited for.
 */
const SHORT_TEXT = 4 * 1024;
const SHORT_TEXT_LIMIT_MS = 1_000;
/** How often a search that was held up by the machine is made in all. */
const TRIES = 4;
/** What the package takes at most; to hand it more only costs the copy. */
const MOST_LENGTH = 16 * 1024 * 1024;

const USES: Record<SecretUse, (item: Found) => boolean> = {
  shapes: (item) => item.class === "key",
  // No class says "for people and logs": in a file it would refuse plain code.
  answer: (item) =>
    item.class !== "guess" || item.rule === "generic-described-value",
  log: (item) => item.class !== "guess" || item.origin === "config",
  file: (item) => item.origin === "gitleaks" || item.class !== "guess",
  // `bearer-value` takes any characters, those of a pattern that reads the
  // header included; the package's own `bearer-token` is there beside it.
  code: (item) =>
    item.origin === "gitleaks" ||
    (item.class === "key" && item.rule !== "bearer-value"),
};

/**
 * `item` under the name gitleaks finds it by. Parts of its `generic-api-key`
 * are rules of their own here, and an ignore file knows the one name alone.
 */
const asOfGitleaks = (item: Found): Found =>
  /^generic-(?:joined-|id-value$)/.test(item.rule)
    ? { ...item, rule: "generic-api-key", origin: "gitleaks" }
    : item;

/** The most different digits of a UUID that a person made up as an example. */
const PLACEHOLDER_DIGITS = 7;

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const WHOLE_UUID = new RegExp(`^${UUID}$`, "i");
const EACH_UUID = new RegExp(UUID, "gi");
const UUID_LENGTH = 36;

/**
 * Whether what was found is an example's UUID. It refuses no push and no file;
 * a text for people and a log hide it all the same.
 */
const isPlaceholder = (found: string): boolean =>
  WHOLE_UUID.test(found) &&
  new Set(found.toLowerCase().replaceAll("-", "")).size <= PLACEHOLDER_DIGITS;

/**
 * What refuses a push or a file: `found` but for the placeholders. A rule reads
 * no further than one, so the text is searched again with a plain word in their
 * places.
 */
function refusedIn(
  text: string,
  found: Found[],
  searched: (text: string) => Found[],
): Found[] {
  const refuses = ({ start, end }: Found) =>
    !isPlaceholder(text.slice(start, end));
  const kept = found.filter(refuses);
  // The word is one character, so a place in `read` is one in `text` once the
  // words before it have their length back.
  const words: number[] = [];
  const read = text.replace(EACH_UUID, (uuid, at: number) => {
    if (!isPlaceholder(uuid)) return uuid;
    words.push(at - words.length * (UUID_LENGTH - 1));
    return "x";
  });
  if (words.length === 0) return kept;
  const inText = (at: number): number => {
    let low = 0;
    for (let high = words.length; low < high; ) {
      const middle = (low + high) >> 1;
      if ((words[middle] ?? 0) < at) low = middle + 1;
      else high = middle;
    }
    return at + low * (UUID_LENGTH - 1);
  };
  const placeOf = ({ rule, start, end }: Found) => `${rule} ${start} ${end}`;
  const known = new Set(kept.map(placeOf));
  const more = searched(read)
    .map((item) => ({
      ...item,
      start: inText(item.start),
      end: inText(item.end),
    }))
    .filter((item) => refuses(item) && !known.has(placeOf(item)));
  return byStart([...kept, ...more]);
}

let held: Filter | undefined;
let literalFilter: Filter | undefined;

function filterOfWerft(): Filter {
  held ??= new Filter(WERFT_RULES);
  return held;
}

let allPrepared = false;

/**
 * Prepares every rule, before a clock starts that must not count it. Each is
 * otherwise prepared when a text first holds one of its words. All of them take
 * some 150 ms of CPU.
 */
export function prepareAllRules(): Filter {
  const by = filterOfWerft();
  if (!allPrepared) {
    // The list of the rules holds the words of most.
    by.find(WERFT_RULES);
    allPrepared = true;
  }
  return by;
}

/**
 * The filter with the rules prepared that a search of `text` needs. A short
 * text is searched once for that, which prepares those whose words it holds: a
 * process that so far wrote only log lines, as a worker does until its first
 * turn, goes without the others.
 */
function filterReadyFor(
  text: string,
  long: boolean,
  options: FindOptions,
): Filter {
  const by = filterOfWerft();
  if (allPrepared || (!long && isTimeSpent())) return by;
  if (!long) {
    try {
      search(by, text, { ...options, timeLimitMs: SHORT_TEXT_LIMIT_MS });
      return by;
    } catch (error) {
      // It may have ended before the last of its rules was prepared.
      if (!ranOutOfTime(error)) throw error;
    }
  }
  return prepareAllRules();
}

/**
 * What `inOneLimit` holds: where `threadWorkMs` stands when its limit is
 * reached, and where once its texts, `length` so far, are no longer short.
 */
let shared: { end: number; longEnd: number; length: number } | undefined;

/**
 * Runs `run` with one limit for all the searches it makes that name none of
 * their own, for a value of many texts. Past it they throw as one search does,
 * before they start. What `run` works between them counts as well. Texts that
 * are short all together have the limit of one short text instead.
 */
export function inOneLimit<T>(run: () => T, limitMs = INLINE_LIMIT_MS): T {
  if (shared !== undefined) return run();
  // Nor is loading the filter.
  filterOfWerft();
  const start = threadWorkMs();
  const longEnd = start + limitMs;
  shared = {
    end: Math.max(longEnd, start + SHORT_TEXT_LIMIT_MS),
    longEnd,
    length: 0,
  };
  try {
    return run();
  } finally {
    shared = undefined;
  }
}

/** Whether a search made now would throw before it starts: the limit is spent. */
export const isTimeSpent = (): boolean =>
  shared !== undefined && threadWorkMs() >= shared.end;

function searchInline(text: string, options: FindOptions): Found[] {
  if (text.length > MOST_LENGTH) {
    throw new SecretFilterError("INPUT_TOO_LARGE", "the text is too long");
  }
  if (shared !== undefined) shared.length += text.length;
  const long = (shared?.length ?? text.length) > SHORT_TEXT;
  const asked = threadWorkMs();
  const by = filterReadyFor(text, long, options);
  if (shared !== undefined) {
    // Preparing the rules is no work of the texts.
    const preparing = threadWorkMs() - asked;
    shared.longEnd += preparing;
    shared.end = long ? shared.longEnd : shared.end + preparing;
  }
  const end = shared?.end ?? threadWorkMs() + INLINE_LIMIT_MS;
  const ownLimit =
    text.length <= SHORT_TEXT && !(shared && shared.length <= SHORT_TEXT);
  for (let tries = 1; ; tries++) {
    const before = threadWorkMs();
    const left = end - before;
    if (left <= 0) {
      throw new SecretFilterError("TIME_LIMIT", "no time is left for the text");
    }
    // The package goes by the clock on the wall, so a stop of the machine runs
    // it out too. What the thread worked meanwhile tells the two apart.
    const limit = ownLimit ? Math.max(SHORT_TEXT_LIMIT_MS, left) : left;
    try {
      return search(by, text, { ...options, timeLimitMs: limit });
    } catch (error) {
      const heldUp = ranOutOfTime(error) && threadWorkMs() - before < limit / 2;
      if (!heldUp || tries === TRIES) throw error;
    }
  }
}

function threadWorkMs(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1_000;
}

export const ranOutOfTime = (error: unknown): boolean =>
  error instanceof SecretFilterError && error.code === "TIME_LIMIT";

/** One call of `findSecrets`, for another thread to make. */
export type SecretQuery = {
  readonly text: string;
  readonly use: SecretUse;
  readonly path?: string;
};

/** What another thread found, for `findSecrets` to answer from. */
export class FoundElsewhere {
  readonly #found = new Map<string, Found[]>();

  #keyOf = ({ text, use, path = "" }: SecretQuery) =>
    `${use}\n${path}\n${text}`;

  add(query: SecretQuery, found: Found[]): void {
    this.#found.set(this.#keyOf(query), found);
  }

  of(query: SecretQuery): Found[] | undefined {
    return this.#found.get(this.#keyOf(query));
  }
}

let elsewhere: { found: FoundElsewhere; missing: SecretQuery[] } | undefined;

/**
 * Runs `run` with every search it makes answered from `found`, and none made
 * here. Gives its value only when `found` had them all; else what it lacks,
 * and whatever `run` made of the gaps is dropped, an error included.
 */
export function answeredFrom<T>(
  found: FoundElsewhere,
  run: () => T,
): { readonly value: T } | { readonly missing: readonly SecretQuery[] } {
  const missing: SecretQuery[] = [];
  const outer = elsewhere;
  elsewhere = { found, missing };
  try {
    const value = run();
    return missing.length === 0 ? { value } : { missing };
  } catch (error) {
    if (missing.length === 0) throw error;
    return { missing };
  } finally {
    elsewhere = outer;
  }
}

/**
 * The secrets in `text`, by their place. A text that could not be checked
 * throws `SecretFilterError`: it may hold secrets, so nobody may take that for
 * an empty answer.
 */
export function findSecrets(
  text: string,
  use: SecretUse,
  { path, timeLimitMs }: FindSecretsOptions = {},
): Found[] {
  // A rule may go by the path alone, whatever the file holds.
  if (text === "" && path === undefined) return [];
  const where: { path?: string } = path === undefined ? {} : { path };
  if (elsewhere !== undefined && timeLimitMs === undefined) {
    const query = { text, use, ...where };
    const known = elsewhere.found.of(query);
    if (known === undefined) elsewhere.missing.push(query);
    return known ?? [];
  }
  const searched = (read: string): Found[] => {
    const found = (
      timeLimitMs === undefined
        ? searchInline(read, where)
        : search(prepareAllRules(), read, { ...where, timeLimitMs })
    ).map(asOfGitleaks);
    const tokens = byStart(found.filter(({ rule }) => NARROWER[rule]));
    return found.filter((item) => USES[use](item) && !echoes(item, tokens));
  };
  const taken = searched(text);
  if (use === "code" || use === "file") return refusedIn(text, taken, searched);
  if (use === "shapes") return taken;
  const sorted = byStart(taken);
  // A run of characters is judged as a whole, so what the rule for longer names
  // found in one is not taken out of it here.
  const behindNames = foundBehind(
    text,
    valuesAfterNames(
      text,
      sorted.filter(({ rule }) => rule !== "generic-described-value"),
    ),
  );
  const known = byStart([...sorted, ...behindNames]);
  const behindLonger = foundBehind(text, valuesAfterLongerNames(text, known));
  return byStart([...known, ...behindLonger]);
}

/** `places`, which come by their start, as findings. */
function foundBehind(text: string, places: Iterable<Place>): Found[] {
  const found: Found[] = [];
  let line = 1;
  let lineEnd = text.indexOf("\n");
  for (const place of places) {
    while (lineEnd !== -1 && lineEnd < place.start) {
      line += 1;
      lineEnd = text.indexOf("\n", lineEnd + 1);
    }
    found.push({
      ...place,
      rule: "value-after-name",
      name: "Random characters behind a secret name",
      class: "assigned",
      origin: "config",
      line,
    });
  }
  return found;
}

export const byStart = (found: readonly Found[]): Found[] =>
  [...found].sort((a, b) => a.start - b.start);

/** Those of `sorted` that start in `[start, end)`, without reading the rest. */
export function* startingIn(
  sorted: readonly Found[],
  { start, end }: Place,
): Generator<Found> {
  let low = 0;
  for (let high = sorted.length; low < high; ) {
    const middle = (low + high) >> 1;
    if ((sorted[middle]?.start ?? 0) < start) low = middle + 1;
    else high = middle;
  }
  for (let at = low; at < sorted.length; at++) {
    const item = sorted[at];
    if (item === undefined || item.start >= end) return;
    yield item;
  }
}

/** For the tokens of Werft, the rules that may name a place inside theirs. */
const NARROWER: Readonly<Record<string, readonly string[]>> = {
  "werft-token": ["werft-token", "vendor-length"],
  "werft-mcp-grant": ["werft-mcp-grant"],
  "vendor-length": [],
};

/**
 * Whether `item` is only the wider place of a token of Werft that `tokens` also
 * has by itself. The package reads an encoded address a second time, decoded,
 * and then names all of the address; the token reads the same in both. An npm
 * token with `_` and a word behind it reads as one of Werft's to its end.
 */
function echoes(item: Found, tokens: readonly Found[]): boolean {
  const narrower = NARROWER[item.rule] ?? [];
  if (narrower.length === 0) return false;
  for (const other of startingIn(tokens, item)) {
    if (
      narrower.includes(other.rule) &&
      other.end <= item.end &&
      other.end - other.start < item.end - item.start
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Where `text` holds one of `literals`, as given or encoded, and nothing by a
 * rule. Throws as `findSecrets` does.
 */
export function findLiterals(
  text: string,
  literals: readonly string[],
): Found[] {
  if (text === "" || literals.length === 0) return [];
  literalFilter ??= new Filter(["title = 'no rules'"]);
  return search(literalFilter, text, {
    literals: [...literals],
    timeLimitMs: FILE_LIMIT_MS,
  });
}

function search(by: Filter, text: string, options: FindOptions): Found[] {
  try {
    return by.find(text, options);
  } catch (error) {
    // The next call gets a new instance of the filter, so one more try is
    // worth it. Any other error says the same again.
    if (error instanceof SecretFilterError && error.code === "CRASH") {
      return by.find(text, options);
    }
    throw error;
  }
}

// The endings that a rule for certain files looks for.
const RULE_ENDINGS = /(?:\.php|\.tf|\.hcl|\.ya?ml|\.p12|\.pfx|nuget\.config)$/i;

/**
 * The `path` to search a file by: a name of ours with the ending a rule may go
 * by, and none for any other file. Its own name would let whoever wrote it
 * choose one that the filter skips.
 */
export function rulePathOf(path: string): { path?: string } {
  const ending = RULE_ENDINGS.exec(path)?.[0];
  if (ending === undefined) return {};
  return { path: ending.startsWith(".") ? `f${ending}` : ending };
}

export type Place = Pick<Found, "start" | "end">;

/**
 * `text` with each found secret replaced, those that overlap as one place. In
 * place of the package's own `mask`, which is slower when there are many.
 */
export function replaceSecrets(
  text: string,
  found: readonly Found[],
  replacement: (place: Place) => string,
): string {
  const places: { start: number; end: number }[] = [];
  for (const { start, end } of byStart(found)) {
    const last = places.at(-1);
    if (last !== undefined && start < last.end) {
      last.end = Math.max(last.end, end);
    } else {
      places.push({ start, end });
    }
  }
  let shown = "";
  let from = 0;
  for (const place of places) {
    shown += text.slice(from, place.start) + replacement(place);
    from = place.end;
  }
  return shown + text.slice(from);
}
