import { isDeepStrictEqual } from "node:util";
import { API_ERROR_DEFINITIONS } from "@werft-ai/contracts/errors";
import { SessionServiceError } from "../access-control/service-errors.ts";

/** A store-outcome table row: the write, what its store answered, and what the write gives back. */
export type OutcomeRow<M extends string> = [
  M,
  Record<string, unknown>,
  unknown,
];

/**
 * What a write gave back, as a store-outcome table compares it: a refusal's
 * code, words, status, retry and details, any other throw's class, or the
 * answer itself.
 */
export async function answerOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return await run();
  } catch (thrown) {
    if (thrown instanceof SessionServiceError) {
      return {
        code: thrown.code,
        message: thrown.message,
        status: API_ERROR_DEFINITIONS[thrown.code].status,
        retry: thrown.retry,
        details: thrown.details,
      };
    }
    return { thrown: (thrown as object).constructor.name };
  }
}

/**
 * Rows for refusal kinds outside a write's result type, which a refusal table
 * shared across writes still refuses: each takes the answer the other writes'
 * rows give for that kind. Throws when no other write has the kind, or when
 * they disagree (an override), so the row is written out instead.
 */
export function outsideTypeRows<M extends string>(
  rows: readonly OutcomeRow<M>[],
  cells: Readonly<Partial<Record<M, readonly string[]>>>,
): OutcomeRow<M>[] {
  return (Object.entries(cells) as [M, readonly string[]][]).flatMap(
    ([method, kinds]) =>
      kinds.map((kind): OutcomeRow<M> => {
        const answers = rows
          .filter(([m, result]) => m !== method && result.outcome === kind)
          .map(([, , answer]) => answer);
        if (answers.length === 0) {
          throw new Error(`${method} → ${kind}: no other write has this kind`);
        }
        if (answers.some((answer) => !isDeepStrictEqual(answer, answers[0]))) {
          throw new Error(
            `${method} → ${kind}: the other writes differ; write the row out`,
          );
        }
        return [method, { outcome: kind }, answers[0]];
      }),
  );
}
