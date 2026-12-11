import { errorTypeOf } from "./provider-line-hold.ts";

/**
 * What a provider answered an error with, for the report that follows it to
 * the API: its status and its retry-after as sent, and all the input tokens
 * a minute it said it gives, when it said. `askedAgain`: the proxy kept the
 * answer from the engine and asks the call again. `firstHeaderMs`: how long
 * the answer's head took from the request's going, a number and nothing of
 * the request or the answer, and the type its body named when the proxy read
 * it (errorTypeOf), which alone tells a 503's load from a failure. Headers,
 * because the reports' bodies are strict and an API from before ignores a
 * header it does not know. The API decides what counts; the proxy only
 * passes them on.
 */
export function providerStatusHeaders(
  provider: Response | undefined,
  askedAgain = false,
  firstHeaderMs?: number,
): Record<string, string> {
  const timed: Record<string, string> =
    firstHeaderMs === undefined
      ? {}
      : { "x-werft-first-header-ms": String(firstHeaderMs) };
  if (provider === undefined) return timed;
  const retryAfter = provider.headers.get("retry-after");
  const gives = provider.headers.get("anthropic-ratelimit-input-tokens-limit");
  const errorType = errorTypeOf(provider);
  return {
    ...timed,
    "x-werft-provider-status": String(provider.status),
    ...(retryAfter === null
      ? {}
      : { "x-werft-provider-retry-after": retryAfter }),
    ...(gives === null
      ? {}
      : { "x-werft-provider-minute-input-tokens": gives }),
    ...(askedAgain ? { "x-werft-provider-asked-again": "1" } : {}),
    ...(errorType === undefined
      ? {}
      : { "x-werft-provider-error-type": errorType }),
  };
}
