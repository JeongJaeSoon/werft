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

export { type Found, SecretFilterError };

/**
 * What the search is for, and so how sure a finding has to be:
 *
 * - `shapes`: a value that its shape alone gives away. For what an agent
 *   reads, where `password: ...` in a document is prose.
 * - `answer`: also the value of a setting with a telling name. For what a
 *   person reads: the rest of the text stays as it was written.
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
  readonly timeLimitMs?: number;
};

const TIME_LIMIT_MS = 5_000;

const USES: Record<SecretUse, (item: Found) => boolean> = {
  shapes: (item) => item.class === "key",
  answer: (item) => item.class !== "guess",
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

let filter: Filter | undefined;
let literalFilter: Filter | undefined;

/**
 * The secrets in `text`, by their place. A text that could not be checked
 * throws `SecretFilterError`: it may hold secrets, so nobody may take that for
 * an empty answer.
 */
export function findSecrets(
  text: string,
  use: SecretUse,
  { path, timeLimitMs = TIME_LIMIT_MS }: FindSecretsOptions = {},
): Found[] {
  // A rule may go by the path alone, whatever the file holds.
  if (text === "" && path === undefined) return [];
  filter ??= new Filter(WERFT_RULES);
  const found = search(filter, text, {
    timeLimitMs,
    ...(path === undefined ? {} : { path }),
  }).map(asOfGitleaks);
  return found.filter((item) => USES[use](item) && !echoes(item, found));
}

/**
 * Whether `item` is only the wider place of a token of Werft that `found` also
 * has by itself. The package reads an encoded address a second time, decoded,
 * and then names all of the address; the token reads the same in both. An npm
 * token with `_` and a word behind it reads as one of Werft's to its end.
 */
function echoes(item: Found, found: readonly Found[]): boolean {
  const narrower =
    item.rule === "werft-token"
      ? ["werft-token", "vendor-length"]
      : item.rule === "werft-mcp-grant"
        ? ["werft-mcp-grant"]
        : [];
  return found.some(
    (other) =>
      narrower.includes(other.rule) &&
      other.start >= item.start &&
      other.end <= item.end &&
      other.end - other.start < item.end - item.start,
  );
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
    timeLimitMs: TIME_LIMIT_MS,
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

/** `text` with `found`, its findings, replaced. */
export function replaceSecrets(
  text: string,
  found: Found[],
  replacement: (item: Found) => string,
): string {
  if (found.length === 0) return text;
  filter ??= new Filter(WERFT_RULES);
  return filter.mask(text, found, replacement);
}
