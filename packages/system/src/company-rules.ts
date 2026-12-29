/**
 * What a company's own masking rules add to the search of `secret-filter.ts`.
 * They only add: what Werft's rules find stays found, and is found in the text
 * as it was, before anything of the company's is replaced in it.
 *
 * Searching by them takes a thread of its own, so `checkedWith` in
 * `secret-mask-aside.ts` asks for all of it beforehand and answers from here.
 */
import type { Found, Place } from "./secret-filter.ts";
import type { TextLanguage } from "./text-language.ts";

/** One match of a company's rule in a text. */
export type CompanyFound = Place & {
  /** What the rule is called, by `companyRuleName`. */
  readonly name: string;
  /** Off for what may leave in a file or code, such as a customer's number. */
  readonly blocksPush: boolean;
};

export type CompanyRules = {
  /** All that `find` may name. */
  readonly names: ReadonlySet<string>;
  /** Set where none of them blocks a push: there is no file to hold then. */
  readonly blocksNoPush?: boolean;
  /**
   * The matches in each text, in its order. Throws when it could not tell of
   * one, which is never the same as no match.
   */
  find(texts: readonly string[]): Promise<readonly (readonly CompanyFound[])[]>;
};

/** The company's rules as one place uses them. */
export type CompanyCheck = {
  readonly rules: CompanyRules;
  /** Leaves out the rules that do not block a push. */
  readonly pushBlockingOnly?: boolean;
};

/** The `rule` of a finding whose `name` is that of the company's rule. */
export const COMPANY_RULE = "company-rule";

const NAME_LENGTH_MAX = 80;

/**
 * A rule's name as a marker holds it: on one line, with nothing that ends the
 * marker or that Slack reads as a mention.
 */
export const companyRuleName = (name: string): string =>
  name
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}[\]<>@＠#]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, NAME_LENGTH_MAX)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();

/** What stands for a value that a rule of that name found. */
export const COMPANY_MARKERS: Readonly<
  Record<TextLanguage, (name: string) => string>
> = {
  ko: (name) => `[가린 값: ${name}]`,
  en: (name) => `[Hidden value: ${name}]`,
  ja: (name) => `[伏せた値: ${name}]`,
};

const ANY_COMPANY_MARKER = /\[(?:가린 값|Hidden value|伏せた値): ([^\]\n]+)\]/g;

/**
 * The markers of these rules in `text`, so that masking twice changes nothing.
 * One with any other name is a text like the rest: whoever wrote it may have
 * put a value there.
 */
function markersIn(text: string, names: ReadonlySet<string>): Place[] {
  return [...text.matchAll(ANY_COMPANY_MARKER)].flatMap((marker) =>
    names.has(marker[1] ?? "")
      ? [{ start: marker.index, end: marker.index + marker[0].length }]
      : [],
  );
}

export type CompanyAnswers = CompanyCheck & {
  readonly found: ReadonlyMap<string, readonly CompanyFound[]>;
  /** The texts asked about that `found` lacks. */
  readonly missing: Set<string>;
};

let answers: CompanyAnswers | undefined;

/** Runs `run` with what the company's rules found added to every search. */
export function withCompanyAnswers<T>(given: CompanyAnswers, run: () => T): T {
  const outer = answers;
  answers = given;
  try {
    return run();
  } finally {
    answers = outer;
  }
}

/** `found` and what the company's rules match in `text`, where one was given. */
export function withCompanyFound(text: string, found: Found[]): Found[] {
  if (answers === undefined || text === "") return found;
  const { rules, pushBlockingOnly = false } = answers;
  const matches = answers.found.get(text);
  if (matches === undefined) {
    answers.missing.add(text);
    return found;
  }
  const markers = markersIn(text, rules.names);
  const outside = ({ start, end }: Place) =>
    !markers.some((marker) => marker.start <= start && end <= marker.end);
  const added = matches
    .filter((match) => match.blocksPush || !pushBlockingOnly)
    .filter(outside);
  if (added.length === 0 && markers.length === 0) return found;
  return [
    ...found.filter(outside),
    ...added.map(
      ({ start, end, name, blocksPush }): Found => ({
        start,
        end,
        name,
        rule: COMPANY_RULE,
        class: blocksPush ? "key" : "assigned",
        origin: "config",
        line: lineAt(text, start),
      }),
    ),
  ];
}

function lineAt(text: string, end: number): number {
  let line = 1;
  for (
    let at = text.indexOf("\n");
    at !== -1 && at < end;
    at = text.indexOf("\n", at + 1)
  ) {
    line += 1;
  }
  return line;
}
