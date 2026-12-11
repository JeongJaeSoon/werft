import { askAgainAfter } from "@werft-ai/platform";
import type { EgressAuthorizerDeps } from "./deps.ts";
import {
  countOf,
  EGRESS_PROVIDER_ASKED_AGAIN_HEADER,
  EGRESS_PROVIDER_ERROR_TYPE_HEADER,
  EGRESS_PROVIDER_MINUTE_INPUT_TOKENS_HEADER,
  EGRESS_PROVIDER_RETRY_AFTER_HEADER,
  EGRESS_PROVIDER_STATUS_HEADER,
} from "./headers.ts";

/** The error types a provider's 503 names when it turns calls away for load. */
const BUSY_ERROR_TYPES: ReadonlySet<string> = new Set([
  "overloaded_error",
  "rate_limit_error",
]);

/**
 * The seconds the line waits after a provider's busy answer, from the
 * headers the proxy passed on: a 429, a 529 (overloaded), or a 503 that said
 * when to come back or whose body named the overload or a rate limit. As
 * askAgainAfter waits a judgment's: the wait in seconds it asked for, from
 * the second in a row no less than a mention turn's; else that wait, doubled
 * with each answer in a row. Null for any other answer, which is a failure.
 */
export function throttleSecondsOf(headers: Headers): number | null {
  const status = headers.get(EGRESS_PROVIDER_STATUS_HEADER);
  const retryAfter = headers.get(EGRESS_PROVIDER_RETRY_AFTER_HEADER);
  const errorType = headers.get(EGRESS_PROVIDER_ERROR_TYPE_HEADER) ?? "";
  const busy =
    status === "429" ||
    status === "529" ||
    (status === "503" &&
      (retryAfter !== null || BUSY_ERROR_TYPES.has(errorType)));
  if (!busy) return null;
  const askedMs =
    retryAfter !== null && /^\d{1,6}$/.test(retryAfter)
      ? Number(retryAfter) * 1_000
      : 0;
  const inARow = countOf(headers.get(EGRESS_PROVIDER_ASKED_AGAIN_HEADER)) ?? 1;
  return Math.ceil(askAgainAfter(Math.max(inARow, 1), askedMs) / 1_000);
}

// Beside the report, never in its way: a 429 that cannot be kept is
// logged, and the report is answered the same either way.
export function noteThrottle(
  deps: Pick<EgressAuthorizerDeps, "logger" | "recordThrottle">,
  headers: Headers,
  call: { sessionId: string } | { conversationCallId: string },
  model: string,
  exchangeId: string,
): Promise<void> | undefined {
  const retryAfterSeconds = throttleSecondsOf(headers);
  if (retryAfterSeconds === null || deps.recordThrottle === undefined) {
    return;
  }
  const askedAgain = headers.get(EGRESS_PROVIDER_ASKED_AGAIN_HEADER) !== null;
  return deps
    .recordThrottle({
      call,
      model,
      retryAfterSeconds,
      exchangeId,
      askedAgain,
      minuteInputTokens: countOf(
        headers.get(EGRESS_PROVIDER_MINUTE_INPUT_TOKENS_HEADER),
      ),
    })
    .then(() => undefined)
    .catch((error: unknown) =>
      deps.logger.warn("Provider 429 not kept", {
        model,
        error: error instanceof Error ? error.name : "error",
      }),
    );
}
