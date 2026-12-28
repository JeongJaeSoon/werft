import { type AsideThread, asideThread } from "./aside-thread.ts";
import {
  type CompanyCheck,
  type CompanyFound,
  type CompanyRules,
  withCompanyAnswers,
} from "./company-rules.ts";
import { maskSecretShapes } from "./redaction.ts";
import {
  answeredFrom,
  FoundElsewhere,
  inOneLimit,
  ranOutOfTime,
  SecretFilterError,
  type SecretQuery,
} from "./secret-filter.ts";
import type { SearchAnswer, SearchRequest } from "./secret-mask-thread.ts";

const LIMIT_MS = 4_000;
/** How long a list waits for those before it. Past it, it is not checked. */
export const TURN_LIMIT_MS = 30_000;
/**
 * A text masked, cut and masked again asks for a second search that only the
 * first one's answer tells. No caller goes deeper than this.
 */
const ROUNDS = 4;

export type SearchThread = Pick<
  AsideThread<SearchRequest, SearchAnswer>,
  "run"
>;

let own: SearchThread | undefined;
let turn: Promise<unknown> = Promise.resolve();

async function searchedBy(
  thread: SearchThread | undefined,
  queries: readonly SecretQuery[],
): Promise<SearchAnswer> {
  const asked = performance.now();
  const run = turn.then(() => {
    if (performance.now() - asked > TURN_LIMIT_MS) {
      return { unanswered: "timeout" } as const;
    }
    own ??= asideThread<SearchRequest, SearchAnswer>(
      new URL("./secret-mask-thread.ts", import.meta.url),
    );
    return (thread ?? own).run({ queries, limitMs: LIMIT_MS }, LIMIT_MS);
  });
  turn = run.catch(() => undefined);
  const said = await run;
  if ("answer" in said) return said.answer;
  return { failed: said.unanswered === "timeout" ? "TIME_LIMIT" : "CRASH" };
}

/**
 * What `run` gives, where the searches it makes may take longer than a request
 * may hold its thread: those go to a thread of their own then, so a text is
 * not lost for the time its check takes. `run` is called again with their
 * answers, so it does nothing but work out its value.
 *
 * Throws `SecretFilterError` when a text could not be checked there either:
 * the caller sends nothing of it.
 */
export const checkedAside = <T>(
  run: () => T,
  thread?: SearchThread,
): Promise<T> => checkedWith(null, run, thread);

/**
 * `checkedAside` where the company's rules search the texts too, beside
 * Werft's. Throws as well when they could not tell of one: a text is never
 * given with Werft's rules alone where the company has its own.
 */
export async function checkedWith<T>(
  company: CompanyCheck | null,
  run: () => T,
  thread?: SearchThread,
): Promise<T> {
  const byCompany = new Map<string, readonly CompanyFound[]>();
  const missing = new Set<string>();
  const asked =
    company === null
      ? run
      : () =>
          withCompanyAnswers({ ...company, found: byCompany, missing }, run);
  /** Null while every search is still made here. */
  let found: FoundElsewhere | null = null;
  for (let round = 0; round <= (company === null ? 1 : 2) * ROUNDS; round++) {
    let queries: readonly SecretQuery[] = [];
    missing.clear();
    if (found === null) {
      try {
        const value = inOneLimit(asked);
        if (missing.size === 0) return value;
      } catch (error) {
        if (ranOutOfTime(error)) found = new FoundElsewhere();
        else if (missing.size === 0) throw error;
      }
    }
    if (found !== null) {
      missing.clear();
      const answered = answeredFrom(found, asked);
      if ("value" in answered) {
        if (missing.size === 0) return answered.value;
      } else {
        queries = answered.missing;
      }
    }
    if (company !== null && missing.size > 0) {
      const texts = [...missing];
      const matches = await foundByCompany(company.rules, texts);
      texts.forEach((text, at) => {
        byCompany.set(text, matches[at] ?? []);
      });
    }
    if (found === null || queries.length === 0) continue;
    const said = await searchedBy(thread, queries);
    if ("failed" in said) {
      throw new SecretFilterError(
        said.failed,
        "the thread could not check a text",
      );
    }
    for (const [at, query] of queries.entries()) {
      const of = said.found[at];
      if (of !== undefined) found.add(query, of);
    }
  }
  throw new SecretFilterError("TIME_LIMIT", "the texts kept changing");
}

/** Throws for an answer that is not one list of places for each text. */
async function foundByCompany(
  rules: CompanyRules,
  texts: readonly string[],
): Promise<readonly (readonly CompanyFound[])[]> {
  let matches: readonly (readonly CompanyFound[])[];
  try {
    matches = await rules.find(texts);
  } catch (error) {
    // The message may quote a rule.
    throw new SecretFilterError(
      error instanceof SecretFilterError ? error.code : "CRASH",
      "the company's rules could not check a text",
    );
  }
  const whole =
    matches.length === texts.length &&
    texts.every((text, at) =>
      matches[at]?.every(
        ({ start, end }) => 0 <= start && start < end && end <= text.length,
      ),
    );
  if (!whole) {
    throw new SecretFilterError(
      "CRASH",
      "the company's rules did not answer for every text",
    );
  }
  return matches;
}

/** `texts` through `maskSecretShapes`, for texts that may be large. */
export const maskSecretShapesAside = (
  texts: readonly string[],
): Promise<string[]> => checkedAside(() => texts.map(maskSecretShapes));
