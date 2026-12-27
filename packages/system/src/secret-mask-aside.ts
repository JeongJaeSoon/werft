import { type AsideThread, asideThread } from "./aside-thread.ts";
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
export async function checkedAside<T>(
  run: () => T,
  thread?: SearchThread,
): Promise<T> {
  try {
    return inOneLimit(run);
  } catch (error) {
    if (!ranOutOfTime(error)) throw error;
  }
  const found = new FoundElsewhere();
  for (let round = 0; round <= ROUNDS; round++) {
    const answered = answeredFrom(found, run);
    if ("value" in answered) return answered.value;
    if (round === ROUNDS) break;
    const said = await searchedBy(thread, answered.missing);
    if ("failed" in said) {
      throw new SecretFilterError(
        said.failed,
        "the thread could not check a text",
      );
    }
    answered.missing.forEach((query, at) => {
      const of = said.found[at];
      if (of !== undefined) found.add(query, of);
    });
  }
  throw new SecretFilterError("TIME_LIMIT", "the texts kept changing");
}

/** `texts` through `maskSecretShapes`, for texts that may be large. */
export const maskSecretShapesAside = (
  texts: readonly string[],
): Promise<string[]> => checkedAside(() => texts.map(maskSecretShapes));
