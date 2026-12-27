/** The thread `secret-mask-aside.ts` hands its searches to, a list at a time. */
import { parentPort } from "node:worker_threads";
import {
  type Found,
  findSecrets,
  inOneLimit,
  SecretFilterError,
  type SecretFilterErrorCode,
  type SecretQuery,
} from "./secret-filter.ts";

export type SearchRequest = {
  readonly queries: readonly SecretQuery[];
  readonly limitMs: number;
};
export type SearchAnswer =
  /** One list for each query, in their order. */
  { readonly found: Found[][] } | { readonly failed: SecretFilterErrorCode };

function answerTo({ queries, limitMs }: SearchRequest): SearchAnswer {
  try {
    return {
      found: inOneLimit(
        () =>
          queries.map(({ text, use, ...where }) =>
            findSecrets(text, use, where),
          ),
        limitMs,
      ),
    };
  } catch (error) {
    if (!(error instanceof SecretFilterError)) throw error;
    return { failed: error.code };
  }
}

parentPort?.on("message", (request: SearchRequest) => {
  parentPort?.postMessage(answerTo(request));
});
