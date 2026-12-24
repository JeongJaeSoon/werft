import { errorTypeOf } from "./provider-line-hold.ts";

/**
 * What a provider answered an error with, for the report that follows it to
 * the API: its status and its retry-after as sent, and all the input tokens
 * a minute it said it gives, when it said. `askedAgain`: the proxy kept the
 * answer from the engine and asks the call again, as the call's so many
 * busy answers in a row (0: handed on). `firstHeaderMs`: how long the
 * answer's head took from the request's going, a number and nothing of the
 * request or the answer. The type its body named, when the proxy read it
 * (errorTypeOf), which alone tells a 503's load from a failure. Headers,
 * because the reports' bodies are strict and an API from before ignores a
 * header it does not know. The API decides what counts; the proxy only
 * passes them on. `"unsent"`: nothing of the call went to the provider, so
 * the API ends it and takes nothing for a word on its key or its line.
 */
export function providerStatusHeaders(
  provider: Response | "unsent" | undefined,
  askedAgain = 0,
  firstHeaderMs?: number,
): Record<string, string> {
  const timed: Record<string, string> =
    firstHeaderMs === undefined
      ? {}
      : { "x-werft-first-header-ms": String(firstHeaderMs) };
  if (provider === undefined) return timed;
  if (provider === "unsent") return { "x-werft-provider-status": provider };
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
    ...(askedAgain > 0
      ? { "x-werft-provider-asked-again": String(askedAgain) }
      : {}),
    ...(errorType === undefined
      ? {}
      : { "x-werft-provider-error-type": errorType }),
  };
}
